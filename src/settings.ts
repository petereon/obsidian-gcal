import { type App, Notice, PluginSettingTab, Setting } from "obsidian";
import { detectGcloud, LOGIN_CMD } from "./gcal";
import { fetchError, noticeText } from "./humanize";
import { validYamlPath } from "./sync";
import type GcalEventsPlugin from "./main";

export interface Settings {
  gcloudPath: string;
  quotaProject: string;
  calendarIds: string[];
  yamlPath: string;
  syncOnStartup: boolean;
  autoSignIn: boolean;
  syncIntervalMinutes: number;
  settingsVersion: number;
}

export const defaultSettings = (): Settings => ({
  gcloudPath: detectGcloud() ?? "",
  quotaProject: "",
  calendarIds: ["primary"],
  yamlPath: "Calendar/events.yaml",
  syncOnStartup: true,
  autoSignIn: false,
  syncIntervalMinutes: 5,
  settingsVersion: 2, // fresh installs need no migration (see migrateSettings)
});

const SETUP = [
  LOGIN_CMD,
  "gcloud auth application-default set-quota-project <PROJECT>",
];

export class GcalSettingTab extends PluginSettingTab {
  private calendars: { id: string; summary: string; primary?: boolean }[] = [];
  private gcalCommitPath?: () => Promise<void>; // applies a typed events-file path; also run when settings close

  constructor(app: App, private plugin: GcalEventsPlugin) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl } = this;
    const s = this.plugin.settings;
    const save = () => this.plugin.saveSettings();
    // connection settings: also (debounced) refresh the sync status and load open calendars once the config is complete
    const saveConn = async () => { await save(); this.plugin.gcalSettingsChanged(); };
    containerEl.empty();

    containerEl.createEl("h3", { text: "Setup" });
    containerEl.createEl("p", { text: "Run once in a terminal, then set the same project as the quota project below:" });
    for (const cmd of SETUP) containerEl.createEl("pre").createEl("code", { text: cmd });

    let pathInput: { setValue(v: string): unknown };
    new Setting(containerEl)
      .setName("gcloud path")
      .setDesc("Absolute path; Obsidian started from the Dock has a thin PATH.")
      .addText((t) => { pathInput = t; t.setValue(s.gcloudPath).onChange(async (v) => { s.gcloudPath = v.trim(); await saveConn(); }); })
      .addButton((b) => b.setButtonText("Detect").onClick(async () => {
        const p = detectGcloud();
        if (!p) return void new Notice("gcloud not found in the usual locations.");
        s.gcloudPath = p; pathInput.setValue(p); await saveConn();
      }));

    new Setting(containerEl).setName("Quota project").setDesc("Sent as X-Goog-User-Project.")
      .addText((t) => t.setValue(s.quotaProject).onChange(async (v) => { s.quotaProject = v.trim(); await saveConn(); }));

    new Setting(containerEl).setName("Events file")
      .setDesc("Vault-relative path ending in .yaml or .yml (no leading /, no .. or empty segments). Invalid paths are never written.")
      .addText((t) => {
        // Applied on commit (blur, Enter, settings closed), never per keystroke: an intermediate value such as "J/events.yaml"
        // is a valid path, and a sync to it would create that folder and file.
        t.setValue(s.yamlPath);
        const commit = (this.gcalCommitPath = async () => {
          const v = t.getValue().trim();
          if (v === s.yamlPath) return;
          s.yamlPath = v; this.plugin.clearLoaded(); await saveConn();
          if (validYamlPath(v)) void this.plugin.loadStore();
        });
        t.inputEl.addEventListener("change", () => void commit());
      });

    new Setting(containerEl).setName("Sync interval (minutes)").setDesc("Re-fetches every range loaded this session. 0 = off.")
      .addText((t) => {
        t.inputEl.type = "number";
        t.setValue(String(s.syncIntervalMinutes)).onChange(async (v) => {
          const n = Number(v);
          if (Number.isInteger(n) && n >= 0) { s.syncIntervalMinutes = n; await save(); this.plugin.scheduleSync(); }
        });
      });

    new Setting(containerEl).setName("Sync on startup")
      .addToggle((t) => t.setValue(s.syncOnStartup).onChange(async (v) => { s.syncOnStartup = v; await save(); }));

    new Setting(containerEl).setName("Sign in automatically")
      .setDesc("When a sync finds you signed out, open Google sign-in in your browser. Tried once until a sync succeeds again.")
      .addToggle((t) => t.setValue(s.autoSignIn).onChange(async (v) => { s.autoSignIn = v; await save(); }));

    new Setting(containerEl).setName("Calendars").setDesc("Comma-separated calendar IDs; \"primary\" is your main calendar.")
      .addText((t) => t.setValue(s.calendarIds.join(", ")).onChange(async (v) => {
        s.calendarIds = v.split(",").map((x) => x.trim()).filter(Boolean); this.plugin.clearLoaded(); await saveConn();
      }))
      .addButton((b) => b.setButtonText("Load my calendars").onClick(async () => {
        try {
          this.calendars = await this.plugin.loadCalendars();
        } catch (e) {
          return void new Notice(`Could not load the calendar list. ${noticeText(fetchError(e))}`);
        }
        this.display();
      }));

    for (const c of this.calendars) {
      const on = () => s.calendarIds.includes(c.id) || (!!c.primary && s.calendarIds.includes("primary"));
      new Setting(containerEl).setName(c.summary || c.id).setDesc(c.id + (c.primary ? " (primary)" : ""))
        .addToggle((t) => t.setValue(on()).onChange(async (v) => {
          s.calendarIds = s.calendarIds.filter((id) => id !== c.id && !(c.primary && id === "primary"));
          if (v) s.calendarIds.push(c.id);
          this.plugin.clearLoaded();
          await saveConn();
          this.display();
        }));
    }
  }

  hide(): void {
    void this.gcalCommitPath?.(); // closing settings while the path field still has focus
    this.gcalCommitPath = undefined;
    super.hide();
  }
}
