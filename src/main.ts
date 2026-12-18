import { type Editor, MarkdownView, normalizePath, Notice, Plugin, requestUrl, TFile } from "obsidian";
import { authHeaders, type FetchJson, GcalError, getToken, listCalendars } from "./gcal";
import { EventSuggestModal } from "./modals";
import { frontmatterRefs, parseInlineRefs, RefIndex } from "./refs";
import type { Report } from "./reconcile";
import type { EventRecord, Store } from "./schema";
import { defaultSettings, GcalSettingTab, type Settings } from "./settings";
import { parseStore, StoreError } from "./store";
import { fetchAll, formatReport, syncText, titleIndex, windowFor } from "./sync";

// requestUrl with throw:false; a non-JSON body becomes json: undefined. Headers never reach an error message.
const fetchJson: FetchJson = async (url, headers) => {
  const res = await requestUrl({ url, headers, throw: false });
  let json: any;
  try { json = res.json; } catch { json = undefined; }
  return { status: res.status, json };
};

const errText = (e: unknown, fallback: string) => (e instanceof GcalError ? e.message : fallback);

export default class GcalEventsPlugin extends Plugin {
  settings: Settings = defaultSettings();
  store: Store = { version: 1, events: [] };
  private titles = new Map<string, string>();
  private canonical = new Map<string, string>(); // any record id or alias -> canonical id
  refs = new RefIndex((id) => this.canonical.get(id));
  private syncing = false;

  async onload() {
    this.settings = { ...defaultSettings(), ...(await this.loadData()) };
    this.addSettingTab(new GcalSettingTab(this.app, this));
    this.addCommand({ id: "sync-now", name: "Sync now", callback: () => this.sync() });
    this.addCommand({
      id: "insert-ref",
      name: "Insert event reference",
      editorCallback: (editor: Editor) =>
        new EventSuggestModal(this.app, () => this.events(), (r) => editor.replaceSelection(`[event:: ${r.id}]`)).open(),
    });
    this.addCommand({
      id: "add-to-properties",
      name: "Add event to note properties",
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!file || file.extension !== "md") return false;
        if (!checking) {
          new EventSuggestModal(this.app, () => this.events(), (r) =>
            void this.app.fileManager.processFrontMatter(file, (fm) => {
              const cur = Array.isArray(fm.events) ? fm.events : fm.events ? [fm.events] : [];
              if (!cur.includes(r.id)) fm.events = [...cur, r.id];
            })).open();
        }
        return true;
      },
    });
    this.registerEvent(this.app.metadataCache.on("changed", (file, data, cache) => {
      if (file.extension === "md") this.refs.setNote(file.path, [...new Set([...frontmatterRefs(cache.frontmatter), ...parseInlineRefs(data)])]);
    }));
    this.registerEvent(this.app.vault.on("rename", (f, oldPath) => {
      if (f instanceof TFile && f.extension === "md") this.refs.renameNote(oldPath, f.path);
    }));
    this.registerEvent(this.app.vault.on("delete", (f) => {
      if (f instanceof TFile && f.extension === "md") this.refs.removeNote(f.path);
    }));
    this.app.workspace.onLayoutReady(() => {
      void this.indexNotes();
      void this.loadStore();
      this.registerEvent(this.app.vault.on("modify", (f) => { if (f.path === this.yamlPath()) void this.loadStore(); }));
    });
  }

  async saveSettings() {
    await this.saveData(this.settings);
  }

  title(id: string): string | undefined {
    return this.titles.get(id);
  }

  events(): EventRecord[] {
    return this.store.events;
  }

  private yamlPath() {
    return normalizePath(this.settings.yamlPath);
  }

  // Keeps the last good store if the file is unreadable.
  async loadStore() {
    const f = this.app.vault.getAbstractFileByPath(this.yamlPath());
    if (!(f instanceof TFile)) return;
    try {
      this.store = parseStore(await this.app.vault.cachedRead(f));
      this.titles = titleIndex(this.store);
      this.canonical = new Map(this.store.events.flatMap((r) => [r.id, ...(Array.isArray(r.ids) ? r.ids : [])].map((id): [string, string] => [id, r.id])));
      this.refs.refresh();
      this.refreshChips();
    } catch (e) {
      if (!(e instanceof StoreError)) throw e;
      new Notice(`Could not read ${f.path}: ${e.message}`);
    }
  }

  // Initial backlink pass; metadataCache "changed" keeps it current afterwards.
  private async indexNotes() {
    await Promise.all(this.app.vault.getMarkdownFiles().map(async (f) => {
      const body = await this.app.vault.cachedRead(f);
      // read the cache after the await so a "changed" event that fired meanwhile is not overwritten with stale frontmatter
      this.refs.setNote(f.path, [...new Set([...frontmatterRefs(this.app.metadataCache.getFileCache(f)?.frontmatter), ...parseInlineRefs(body)])]);
    }));
  }

  // Chips are computed from title(id) when rendered, so open notes must re-render after the store changes.
  // ponytail: mechanism unverified until the manual check in Obsidian (spec "Chip rendering" known limits);
  // updateOptions() re-creates editor extensions (Live Preview), rerender(true) redraws Reading mode.
  private refreshChips() {
    try {
      this.app.workspace.updateOptions();
      for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
        if (leaf.view instanceof MarkdownView && leaf.view.getMode() === "preview") leaf.view.previewMode.rerender(true);
      }
    } catch (e) {
      console.error("gcal-events: chip refresh failed", e);
    }
  }

  async loadCalendars() {
    const s = this.settings;
    return listCalendars(fetchJson, authHeaders(await getToken(s.gcloudPath), s.quotaProject));
  }

  async sync() {
    if (this.syncing) return void new Notice("Calendar sync already running.");
    const s = this.settings;
    if (!s.gcloudPath || !s.quotaProject) return void new Notice("Set the gcloud path and quota project in the plugin settings.");
    this.syncing = true;
    try {
      const now = new Date();
      const win = windowFor(now, s.pastDays, s.futureDays);
      let fetched;
      try {
        const headers = authHeaders(await getToken(s.gcloudPath), s.quotaProject); // token lives only here
        fetched = await fetchAll(fetchJson, headers, s.calendarIds, win, (m) => new Notice(m));
      } catch (e) {
        return void new Notice(errText(e, "Calendar sync failed: could not reach Google Calendar."));
      }

      const path = this.yamlPath();
      let report: Report | undefined;
      try {
        await this.app.vault.process(await this.ensureFile(path), (text) => {
          const r = syncText(text, fetched, { now: now.toISOString(), windowStart: win.timeMin, windowEnd: win.timeMax });
          report = r.report;
          return r.text;
        });
      } catch (e) {
        if (e instanceof StoreError) return void new Notice(`Calendar sync aborted; ${path} left unchanged: ${e.message}`);
        console.error(e); // vault error; the token is not in scope here
        return void new Notice(`Calendar sync could not write ${path}.`);
      }
      await this.loadStore();
      if (report) new Notice(formatReport(report, (id) => this.title(id) ?? id));
    } finally {
      this.syncing = false;
    }
  }

  private async ensureFile(path: string): Promise<TFile> {
    const f = this.app.vault.getAbstractFileByPath(path);
    if (f instanceof TFile) return f;
    const dir = path.split("/").slice(0, -1).join("/");
    if (dir && !this.app.vault.getAbstractFileByPath(dir)) await this.app.vault.createFolder(dir);
    return this.app.vault.create(path, "");
  }
}
