import { type App, Notice, PluginSettingTab, Setting } from "obsidian";
import { detectGcloud, GcalError } from "./gcal";
import { validYamlPath } from "./sync";
import type GcalEventsPlugin from "./main";

export interface Settings {
  gcloudPath: string;
  quotaProject: string;
  calendarIds: string[];
  pastDays: number;
  futureDays: number;
  yamlPath: string;
  syncOnStartup: boolean;
  syncIntervalMinutes: number;
}

export const defaultSettings = (): Settings => ({
  gcloudPath: detectGcloud() ?? "",
  quotaProject: "",
  calendarIds: ["primary"],
  pastDays: 90,
  futureDays: 365,
  yamlPath: "Calendar/events.yaml",
  syncOnStartup: true,
  syncIntervalMinutes: 0,
});

const SETUP = [
  "gcloud auth application-default login --scopes=https://www.googleapis.com/auth/calendar.readonly,https://www.googleapis.com/auth/cloud-platform",
  "gcloud auth application-default set-quota-project <PROJECT>",
];

export class GcalSettingTab extends PluginSettingTab {
  private calendars: { id: string; summary: string; primary?: boolean }[] = [];

  constructor(app: App, private plugin: GcalEventsPlugin) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl } = this;
    const s = this.plugin.settings;
    const save = () => this.plugin.saveSettings();
    containerEl.empty();

    containerEl.createEl("h3", { text: "Setup" });
    containerEl.createEl("p", { text: "Run once in a terminal, then set the same project as the quota project below:" });
    for (const cmd of SETUP) containerEl.createEl("pre").createEl("code", { text: cmd });

    let pathInput: { setValue(v: string): unknown };
    new Setting(containerEl)
      .setName("gcloud path")
      .setDesc("Absolute path; Obsidian started from the Dock has a thin PATH.")
      .addText((t) => { pathInput = t; t.setValue(s.gcloudPath).onChange(async (v) => { s.gcloudPath = v.trim(); await save(); }); })
      .addButton((b) => b.setButtonText("Detect").onClick(async () => {
        const p = detectGcloud();
        if (!p) return void new Notice("gcloud not found in the usual locations.");
        s.gcloudPath = p; pathInput.setValue(p); await save();
      }));

    new Setting(containerEl).setName("Quota project").setDesc("Sent as X-Goog-User-Project.")
      .addText((t) => t.setValue(s.quotaProject).onChange(async (v) => { s.quotaProject = v.trim(); await save(); }));

    new Setting(containerEl).setName("Events file")
      .setDesc("Vault-relative path ending in .yaml or .yml (no leading /, no .. or empty segments). Invalid paths are never written.")
      .addText((t) => t.setValue(s.yamlPath).onChange(async (v) => {
        s.yamlPath = v.trim(); await save();
        if (validYamlPath(s.yamlPath)) void this.plugin.loadStore();
      }));

    const num = (name: string, key: "pastDays" | "futureDays" | "syncIntervalMinutes", desc: string) =>
      new Setting(containerEl).setName(name).setDesc(desc).addText((t) => {
        t.inputEl.type = "number";
        t.setValue(String(s[key])).onChange(async (v) => {
          const n = Number(v);
          if (Number.isInteger(n) && n >= 0) {
            s[key] = n; await save();
            if (key === "syncIntervalMinutes") this.plugin.scheduleSync();
          }
        });
      });
    num("Days back", "pastDays", "Start of the sync window.");
    num("Days ahead", "futureDays", "End of the sync window.");
    num("Sync interval (minutes)", "syncIntervalMinutes", "0 = off.");

    new Setting(containerEl).setName("Sync on startup")
      .addToggle((t) => t.setValue(s.syncOnStartup).onChange(async (v) => { s.syncOnStartup = v; await save(); }));

    new Setting(containerEl).setName("Calendars").setDesc("Comma-separated calendar IDs; \"primary\" is your main calendar.")
      .addText((t) => t.setValue(s.calendarIds.join(", ")).onChange(async (v) => {
        s.calendarIds = v.split(",").map((x) => x.trim()).filter(Boolean); await save();
      }))
      .addButton((b) => b.setButtonText("Load my calendars").onClick(async () => {
        try {
          this.calendars = await this.plugin.loadCalendars();
        } catch (e) {
          return void new Notice(e instanceof GcalError ? e.message : "Could not load the calendar list.");
        }
        this.display();
      }));

    for (const c of this.calendars) {
      const on = () => s.calendarIds.includes(c.id) || (!!c.primary && s.calendarIds.includes("primary"));
      new Setting(containerEl).setName(c.summary || c.id).setDesc(c.id + (c.primary ? " (primary)" : ""))
        .addToggle((t) => t.setValue(on()).onChange(async (v) => {
          s.calendarIds = s.calendarIds.filter((id) => id !== c.id && !(c.primary && id === "primary"));
          if (v) s.calendarIds.push(c.id);
          await save();
          this.display();
        }));
    }
  }
}
