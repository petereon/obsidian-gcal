import { debounce, type Editor, MarkdownView, normalizePath, Notice, Plugin, requestUrl, TFile } from "obsidian";
import { authHeaders, type FetchJson, GcalError, getToken, listCalendars, login } from "./gcal";
import { BAD_PATH, fetchError, type HumanError, humanError, NOT_READY, noticeText, partialError, SETUP_NEEDED, type StatusEvent, nextStatus, type SyncStatus } from "./humanize";
import { CALENDAR_VIEW, CalendarView } from "./calendar";
import { detectViewLocale } from "./locale";
import { currentMeetings, meetingNote } from "./meeting";
import { EventSuggestModal, LocalEventModal } from "./modals";
import { frontmatterRefs, parseInlineRefLines, parseInlineRefs, parseTaskRefs, RefIndex, type TaskRef, toggleTaskLine } from "./refs";
import type { Report } from "./reconcile";
import { displayTitle, type EventRecord, newId, type Store } from "./schema";
import { defaultSettings, GcalSettingTab, type Settings } from "./settings";
import { parseStore, serializeStore, StoreError } from "./store";
import { fetchAll, formatReport, hasChanges, intervalMs, syncText, titleIndex, migrateSettings, validYamlPath, windowForRange } from "./sync";
import { drain, type LoadState, type SyncResult } from "./loader";
import { addDays, mergeRanges, type Range, weekRange, withMargin, ymd } from "./range";

// requestUrl with throw:false; a non-JSON body becomes json: undefined. Headers never reach an error message.
const fetchJson: FetchJson = async (url, headers) => {
  const res = await requestUrl({ url, headers, throw: false });
  let json: any;
  try { json = res.json; } catch { json = undefined; }
  return { status: res.status, json };
};

// Every record id and merged id; `ids` may be non-array in hand-edited YAML.
const takenIds = (events: EventRecord[]) => new Set(events.flatMap((r) => [r.id, ...(Array.isArray(r.ids) ? r.ids : [])]));

export default class GcalEventsPlugin extends Plugin {
  settings: Settings = defaultSettings();
  store: Store = { version: 1, events: [] };
  private titles = new Map<string, string>();
  private canonical = new Map<string, string>(); // any record id or alias -> canonical id
  refs = new RefIndex((id) => this.canonical.get(id));
  private syncing = false;
  loaded: Range[] = []; // session only: merged ranges fetched successfully since load (or since clearLoaded)
  private loadedGen = 0; // bumped by clearLoaded; a sync started under an older generation does not merge its range
  onLoadedChange?: () => void; // set by the calendar view
  private loadState: LoadState = { draining: false, stopped: false, ready: false }; // stopped = unloaded; ready: see onLayoutReady
  private intervalId?: number;
  private startupTimer?: number;
  private gcalSigningIn?: AbortController; // set while gcloud waits for the browser sign-in
  private gcalAutoSignInUsed = false; // one automatic sign-in until a sync succeeds again, so a closed tab is not reopened
  // gcal-prefixed: a plain name could overwrite a member of Obsidian's Plugin/Component (see CalendarView's DOM fields)
  gcalSyncStatus: SyncStatus = { phase: "loading" }; // shown in every calendar view's toolbar; set only via gcalStatus

  async onload() {
    detectViewLocale();
    const { data, changed } = migrateSettings(await this.loadData());
    this.settings = { ...defaultSettings(), ...data };
    if (changed) await this.saveSettings();
    this.addSettingTab(new GcalSettingTab(this.app, this));
    this.addCommand({ id: "sync-now", name: "Sync now", callback: () => void this.sync() });
    this.scheduleSync();
    this.registerView(CALENDAR_VIEW, (leaf) => new CalendarView(leaf, this));
    this.addRibbonIcon("calendar", "Open calendar", () => void this.openCalendar());
    // id kept from the agenda view so existing hotkeys still work
    this.addCommand({ id: "open-agenda", name: "Open calendar", callback: () => void this.openCalendar() });
    this.addCommand({
      id: "new-local-event",
      name: "New local event",
      callback: () => new LocalEventModal(this.app, () => takenIds(this.store.events), (r) => this.addLocalEvent(r)).open(),
    });
    this.addCommand({
      id: "insert-ref",
      name: "Insert event reference",
      editorCallback: (editor: Editor) =>
        new EventSuggestModal(this.app, () => this.events(), (r) => editor.replaceSelection(`[event:: ${r.id}]`)).open(),
    });
    this.addCommand({
      id: "link-current-meeting",
      name: "Link current meeting",
      editorCallback: (editor: Editor) => {
        const now = currentMeetings(this.events(), new Date());
        const insert = (r: EventRecord) => editor.replaceSelection(`[event:: ${r.id}]`);
        if (!now.length) return void new Notice("No meeting is running or about to start.");
        if (now.length === 1) return insert(now[0]);
        new EventSuggestModal(this.app, () => now, insert).open();
      },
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
      if (file.extension !== "md") return;
      this.gcalSetNote(file.path, data, frontmatterRefs(cache.frontmatter));
      this.renderCalendarsSoon(); // task icons change with the ref index; a bulk external change redraws once
    }));
    this.registerEvent(this.app.vault.on("rename", (f, oldPath) => {
      // Follow the events file (or a parent folder) when it is moved, so the next sync does not create a fresh, forked store.
      const y = this.yamlPath();
      if (y && (y === oldPath || y.startsWith(`${oldPath}/`))) {
        this.settings.yamlPath = f.path + y.slice(oldPath.length);
        void this.saveSettings();
        void this.loadStore();
      }
      if (f instanceof TFile && f.extension === "md") this.refs.renameNote(oldPath, f.path);
      this.renderCalendars(); // task icons in the grid change with the ref index
    }));
    this.registerEvent(this.app.vault.on("delete", (f) => {
      if (f instanceof TFile && f.extension === "md") this.refs.removeNote(f.path);
      this.renderCalendars(); // task icons in the grid change with the ref index
    }));
    // A calendar tab restored at startup asks for its range during layout restore, before the vault index is complete
    // and before the events file is read: ensureFile could then create a fresh file over the real one. So no sync runs
    // until the layout is ready and loadStore has run once; requests made before that only set loadState.pending.
    this.app.workspace.onLayoutReady(async () => {
      // a calendar restored at startup has no task icons until the first index pass is done
      void this.indexNotes().then(this.renderCalendars, (e) => console.error("gcal-events: note indexing failed", e));
      this.registerEvent(this.app.vault.on("modify", (f) => { if (f.path === this.yamlPath()) void this.loadStore(); }));
      await this.loadStore().catch((e) => console.error("gcal-events: could not read the events file", e));
      if (this.loadState.stopped) return;
      this.loadState.ready = true;
      const problem = this.gcalConfigProblem();
      this.gcalStatus({ type: "ready", problem });
      const s = this.settings;
      // Sync on startup off (or not configured): a held view request is dropped too; the next navigation or poll fetches.
      if (!(s.syncOnStartup && s.gcloudPath && s.quotaProject)) return void (this.loadState.pending = undefined);
      void this.drainPending(); // a restored calendar's visible range ± 14 days, if one asked
      this.startupTimer = window.setTimeout(() => this.ensureLoaded(weekRange(ymd(new Date()))), 5000);
    });
  }

  onunload() {
    this.loadState.stopped = true; // no further gap or poll syncs
    window.clearTimeout(this.startupTimer); // registerInterval clears the interval itself
    this.gcalSigningIn?.abort();
    this.gcalSettingsChanged.cancel();
  }

  // (Re)arms the interval from settings; called on load and when syncIntervalMinutes changes. 0 / invalid = off.
  scheduleSync() {
    window.clearInterval(this.intervalId);
    this.intervalId = undefined;
    const ms = intervalMs(this.settings.syncIntervalMinutes);
    if (ms) this.registerInterval((this.intervalId = window.setInterval(() => void this.syncLoaded(), ms)));
  }

  // Poll: re-sync every loaded range, one after another; one default-window sync if nothing is loaded yet.
  // Stops at the first run that is not "ok" (busy, partial, missing config, error) so a broken login is not repeated.
  private async syncLoaded() {
    const ranges: (Range | undefined)[] = this.loaded.length ? [...this.loaded] : [undefined];
    for (const range of ranges) if (this.loadState.stopped || (await this.sync({ silent: true, range })) !== "ok") return;
  }

  // Fetches the parts of visible ± 14 days not loaded yet (see loader.ts). Fire-and-forget. While a sync runs only
  // `pending` is replaced; the running sync's finally drains it.
  ensureLoaded(visible: Range) {
    this.loadState.pending = withMargin(visible);
    if (!this.syncing) void this.drainPending();
  }

  private drainPending() {
    return drain(this.loadState, () => this.loaded, (gap) => this.sync({ silent: true, range: gap }));
  }

  // Sync button / Retry: a non-silent sync of visible ± 14 days, fetched again even if loaded. Running sync: nothing to do.
  gcalSyncVisible(visible: Range) {
    if (!this.syncing) void this.sync({ silent: false, range: withMargin(visible) });
  }

  // Runs gcloud's browser sign-in, then syncs. Calling it again while it waits (tab closed by mistake) reopens the page.
  async gcalSignIn() {
    if (!this.settings.gcloudPath) return this.gcalOpenSettings();
    this.gcalSigningIn?.abort();
    const run = (this.gcalSigningIn = new AbortController());
    this.gcalStatus({ type: "signin" });
    new Notice("Opening Google sign-in in your browser…");
    try {
      await login(this.settings.gcloudPath, run.signal);
    } catch (e) {
      if (run.signal.aborted) return; // replaced, ended by Sync, or the plugin unloaded
      this.gcalSigningIn = undefined;
      const h = humanError(e);
      this.gcalStatus({ type: "fail", error: h });
      return this.gcalNotify(h);
    }
    if (this.gcalSigningIn !== run) return;
    this.gcalSigningIn = undefined;
    new Notice("Signed in to Google.");
    await this.syncLoaded();
    this.calendars().forEach((v) => v.gcalReload()); // days on screen that were never fetched
  }

  // A notice for a failure; when signing in would fix it, clicking the notice does that.
  private gcalNotify(h: HumanError, text = noticeText(h)) {
    if (h.action !== "login") return void new Notice(text);
    new Notice(`${text}\nClick to sign in.`, 15_000).noticeEl.addEventListener("click", () => void this.gcalSignIn());
  }

  // Every status change goes through nextStatus (humanize.ts, unit-tested).
  gcalStatus(ev: StatusEvent) {
    this.gcalSyncStatus = nextStatus(this.gcalSyncStatus, ev);
    this.calendars().forEach((v) => v.gcalShowStatus());
  }

  // Missing gcloud path / quota project, or an invalid events-file path: nothing can sync until settings are fixed.
  gcalConfigProblem(): HumanError | undefined {
    if (!this.settings.gcloudPath || !this.settings.quotaProject) return SETUP_NEEDED;
    if (!this.yamlPath()) return BAD_PATH;
    return undefined;
  }

  // Settings tab: gcloud path, quota project or calendars changed (debounced, so typing does not sync per keystroke), or the
  // events-file path was committed (blur, Enter or closing settings; never per keystroke, so no intermediate path gets a
  // file). Complete config: everything fetched under the old settings is forgotten and every open calendar re-fetches its
  // visible range silently through the guarded sync, so a stale error is replaced and no restart is needed.
  gcalSettingsChanged = debounce(() => {
    if (!this.loadState.ready || this.loadState.stopped) return;
    const problem = this.gcalConfigProblem();
    if (problem) return this.gcalStatus({ type: "setup", problem });
    this.gcalStatus({ type: "configOk" });
    this.clearLoaded(); // a sync still running under the old settings then does not mark its range loaded
    // ponytail: with several calendar views open, ensureLoaded keeps only the newest request; the others load on navigation
    this.calendars().forEach((v) => v.gcalReload());
  }, 1000, true);

  gcalOpenSettings() {
    const setting = (this.app as any).setting;
    if (typeof setting?.open === "function" && typeof setting?.openTabById === "function") {
      setting.open();
      setting.openTabById(this.manifest.id);
    } else new Notice("Open Settings → Google Calendar Events to finish setup.");
  }

  // Called when yamlPath or calendarIds change; the next navigation or poll fetches again.
  clearLoaded() {
    this.loaded = [];
    this.loadedGen++;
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

  // undefined = invalid setting; callers write nothing. normalizePath only after validation, so it cannot hide a bad path.
  private yamlPath(): string | undefined {
    const p = validYamlPath(this.settings.yamlPath.trim());
    return p && normalizePath(p);
  }

  // Keeps the last good store if the file is unreadable.
  async loadStore() {
    const path = this.yamlPath();
    if (!path) return void new Notice(noticeText(BAD_PATH));
    const f = this.app.vault.getAbstractFileByPath(path);
    if (!(f instanceof TFile)) return;
    try {
      this.store = parseStore(await this.app.vault.cachedRead(f));
      this.titles = titleIndex(this.store);
      this.canonical = new Map(this.store.events.flatMap((r) => [r.id, ...(Array.isArray(r.ids) ? r.ids : [])].map((id): [string, string] => [id, r.id])));
      this.refs.refresh();
      this.refreshChips();
      this.renderCalendars();
    } catch (e) {
      if (!(e instanceof StoreError)) throw e;
      new Notice(`Could not read ${f.path}. ${noticeText(humanError(e))}`);
    }
  }

  calendars(): CalendarView[] {
    return this.app.workspace.getLeavesOfType(CALENDAR_VIEW).map((l) => l.view).filter((v): v is CalendarView => v instanceof CalendarView);
  }

  // Grid and detail read the store and ref index fresh, so every change to either redraws open calendar views.
  renderCalendars = () => this.calendars().forEach((v) => v.render());
  private renderCalendarsSoon = debounce(this.renderCalendars, 200, true);

  async openCalendar() {
    const ws = this.app.workspace;
    let leaf = ws.getLeavesOfType(CALENDAR_VIEW)[0];
    if (!leaf) {
      leaf = ws.getLeaf("tab");
      await leaf.setViewState({ type: CALENDAR_VIEW, active: true });
    }
    await ws.revealLeaf(leaf);
  }

  async addLocalEvent(r: EventRecord): Promise<boolean> {
    const ok = await this.editStore("New local event", (s) => {
      const taken = takenIds(s.events); // fresh from disk, not the in-memory copy the modal saw
      if (taken.has(r.id)) r.id = newId(taken);
      s.events.push(r);
    });
    if (ok) new Notice(`Created local event ${displayTitle(r)} (${r.id})`);
    return ok;
  }

  // Read-modify-write of the YAML inside vault.process: re-parses the current text so a manual edit made
  // meanwhile is kept. On StoreError, or an unparsable date in any record, nothing is written.
  private async editStore(what: string, mutate: (s: Store) => void): Promise<boolean> {
    const path = this.yamlPath();
    if (!path) {
      new Notice(noticeText(BAD_PATH));
      return false;
    }
    try {
      const file = await this.ensureFile(path);
      if (!(file instanceof TFile)) {
        new Notice(`${what}: ${noticeText(file)}`);
        return false;
      }
      await this.app.vault.process(file, (text) => {
        const store = parseStore(text);
        mutate(store);
        try {
          return serializeStore(store, text);
        } catch (e) {
          if (e instanceof RangeError) throw new StoreError("date", "An event has an invalid date/time (start or end)");
          throw e;
        }
      });
    } catch (e) {
      if (!(e instanceof StoreError)) console.error(e);
      new Notice(`${what}: ${noticeText(humanError(e))}`);
      return false;
    }
    await this.loadStore();
    return true;
  }

  // Detail-panel checkbox: flips only the checkbox character in the note (done stamps, recurrence: the user's tasks
  // plugin). Verified against the current text inside vault.process; on any mismatch the text is returned unchanged.
  // true = written (the metadataCache "changed" handler re-indexes and redraws); false = the caller reverts its checkbox.
  async gcalToggleTask(path: string, task: TaskRef, wantDone: boolean): Promise<boolean> {
    if (!this.loadState.ready) {
      new Notice("Still loading, try again in a moment.");
      return false;
    }
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) {
      new Notice(`Couldn't find ${path}; it may have been moved or deleted.`);
      return false;
    }
    let moved = false;
    try {
      await this.app.vault.process(file, (text) => {
        const r = toggleTaskLine(text, task, wantDone);
        moved = !r.ok;
        return r.ok ? r.text : text;
      });
    } catch (e) {
      console.error("gcal-events: could not update a task", e);
      new Notice(`Couldn't update the task in ${file.basename}. Nothing was changed; try again.`);
      return false;
    }
    if (!moved) return true;
    new Notice("That task has changed in the note; the list is refreshed.");
    await this.gcalIndexFile(file).catch(() => {});
    this.renderCalendars();
    return false;
  }

  private gcalIsNoteOf(path: string, id: string): boolean {
    const f = this.app.vault.getAbstractFileByPath(path);
    if (!(f instanceof TFile)) return false;
    const event = this.app.metadataCache.getFileCache(f)?.frontmatter?.event;
    return frontmatterRefs({ event }).some((x) => (this.canonical.get(x) ?? x) === id);
  }

  // A note whose `event` property (singular, as the meeting-note template writes it) is this event; survives renames.
  gcalMeetingNotePath(id: string): string | undefined {
    return this.refs.notesFor(id).find((p) => this.gcalIsNoteOf(p, id));
  }

  // Opens the event's meeting note, creating it where Obsidian puts new notes if there is none.
  async gcalOpenMeetingNote(rec: EventRecord) {
    try {
      let path = this.gcalMeetingNotePath(rec.id);
      if (!path) {
        const { names, content } = meetingNote(rec);
        const folder = this.app.fileManager.getNewFileParent(this.app.workspace.getActiveFile()?.path ?? "").path;
        for (const name of names) {
          const p = normalizePath(`${folder}/${name}.md`);
          const taken = this.app.vault.getAbstractFileByPath(p);
          if (taken && !this.gcalIsNoteOf(p, rec.id)) continue; // same title, another event
          if (!taken) {
            try {
              await this.app.vault.create(p, content);
            } catch (e) {
              console.warn("gcal-events: could not create", p, e); // e.g. the same name in other letter case
              continue;
            }
          }
          path = p;
          break;
        }
      }
      const file = path ? this.app.vault.getAbstractFileByPath(path) : null;
      if (!(file instanceof TFile)) return void new Notice("Couldn't create the meeting note: those file names are taken or can't be written.");
      await this.app.workspace.getLeaf(false).openFile(file);
    } catch (e) {
      console.error("gcal-events: meeting note failed", e);
      new Notice("Couldn't create or open the meeting note.");
    }
  }

  // Note ids, tasks and inline-reference lines of one note, all from the same text.
  private gcalSetNote(path: string, text: string, fm: string[]) {
    this.refs.setNote(path, [...new Set([...fm, ...parseInlineRefs(text)])], parseTaskRefs(text, fm), parseInlineRefLines(text));
  }

  private async gcalIndexFile(f: TFile) {
    const body = await this.app.vault.cachedRead(f);
    // read the cache after the await so a "changed" event that fired meanwhile is not overwritten with stale frontmatter
    this.gcalSetNote(f.path, body, frontmatterRefs(this.app.metadataCache.getFileCache(f)?.frontmatter));
  }

  // Initial backlink pass; metadataCache "changed" keeps it current afterwards.
  private async indexNotes() {
    await Promise.all(this.app.vault.getMarkdownFiles().map((f) => this.gcalIndexFile(f)));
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

  // silent (startup, view, settings, interval): no Notice at all except a change report when something changed; failures
  // only set gcalSyncStatus (shown in the calendar toolbar). Not silent (command, Sync button): exactly one Notice — the
  // report, the failure, or for a partial failure both in one.
  // range: local dates to fetch and reconcile (default today-14d..today+15d). "ok" = written with every calendar fetched;
  // only then is the range added to `loaded`. "partial" = written but a calendar failed. Never rejects.
  async sync({ silent = false, range }: { silent?: boolean; range?: Range } = {}): Promise<SyncResult> {
    if (!this.loadState.ready) return silent ? undefined : void new Notice(noticeText(NOT_READY)); // see onLayoutReady
    if (this.syncing) return silent ? "busy" : void new Notice("Calendar sync already running.");
    const problem = this.gcalConfigProblem();
    if (problem) {
      this.gcalStatus({ type: "setup", problem });
      return silent ? undefined : void new Notice(noticeText(problem));
    }
    if (this.gcalSigningIn) {
      if (silent) return "busy";
      this.gcalSigningIn.abort(); // Sync pressed: stop waiting (the user may have signed in from a terminal)
      this.gcalSigningIn = undefined;
    }
    const s = this.settings;
    const path = this.yamlPath()!; // checked by gcalConfigProblem
    const fail = (h: HumanError) => {
      this.gcalStatus({ type: "fail", error: h });
      if (!silent) this.gcalNotify(h);
      // offline, gcloud cannot refresh a token either: opening a sign-in page then would not help
      if (h.action === "login" && s.autoSignIn && !this.gcalAutoSignInUsed && navigator.onLine) {
        this.gcalAutoSignInUsed = true;
        void this.gcalSignIn();
      }
    };
    try {
      this.syncing = true; // inside the try: finally resets it even if a status redraw throws
      this.gcalStatus({ type: "start" });
      const gen = this.loadedGen;
      const now = new Date();
      const today = ymd(now);
      const r = range ?? { from: addDays(today, -14), to: addDays(today, 15) };
      const win = windowForRange(r);
      const failed: { calendarId: string; err: unknown }[] = [];
      let fetched;
      try {
        const headers = authHeaders(await getToken(s.gcloudPath), s.quotaProject); // token lives only here
        fetched = await fetchAll(fetchJson, headers, s.calendarIds, win, (_m, err, calendarId) => failed.push({ calendarId, err }));
      } catch (e) {
        return void fail(fetchError(e));
      }

      let report: Report | undefined;
      try {
        const file = await this.ensureFile(path);
        if (!(file instanceof TFile)) return void fail(file);
        await this.app.vault.process(file, (text) => {
          const r = syncText(text, fetched, { now: now.toISOString(), windowStart: win.timeMin, windowEnd: win.timeMax });
          report = r.report;
          return r.text;
        });
      } catch (e) {
        if (!(e instanceof StoreError) && !(e instanceof GcalError)) console.error(e); // internal/vault error; the token is not in scope here
        return void fail(humanError(e));
      }
      const complete = fetched.every((f) => f.ok);
      if (complete && gen === this.loadedGen) this.loaded = mergeRanges([...this.loaded, r]);
      await this.loadStore();
      if (complete) this.onLoadedChange?.();
      const text = report && !(silent && !hasChanges(report)) ? formatReport(report, (id) => this.title(id) ?? id) : "";
      const partial = complete ? undefined : partialError(failed);
      if (partial && !silent) this.gcalNotify(partial, text ? `${noticeText(partial)}\n${text}` : noticeText(partial));
      else if (text) new Notice(text);
      if (complete) this.gcalAutoSignInUsed = false;
      this.gcalStatus(partial ? { type: "fail", error: partial } : { type: "ok", at: Date.now() });
      return complete ? "ok" : "partial";
    } catch (e) {
      console.error(e); // unexpected (e.g. reading the store back); the token is not in scope here
      fail(humanError(e));
      return undefined;
    } finally {
      this.syncing = false;
      if (this.loadState.pending && !this.loadState.draining) void this.drainPending(); // ensureLoaded calls made while this sync ran
    }
  }

  // Creates the file on first use. If it is gone while remote records are in memory (moved or deleted outside a
  // rename we saw), creating a fresh one would fork the store and orphan every note reference: refuse instead.
  // The caller shows the returned HumanError (Notice and/or sync status).
  private async ensureFile(path: string): Promise<TFile | HumanError> {
    if (!this.loadState.ready) return NOT_READY; // store not read yet: an absent file proves nothing
    const f = this.app.vault.getAbstractFileByPath(path);
    if (f instanceof TFile) return f;
    if (this.store.events.some((r) => r.remote)) {
      return { title: "Events file not found", detail: `Nothing at ${path} (moved or deleted?). Fix the path in settings; nothing was written.`, action: "settings" };
    }
    const dir = path.split("/").slice(0, -1).join("/");
    if (dir && !this.app.vault.getAbstractFileByPath(dir)) await this.app.vault.createFolder(dir);
    return this.app.vault.create(path, "");
  }
}
