import { type App, Modal, Setting, SuggestModal } from "obsidian";
import { viewHourCycle, viewLocale } from "./locale";
import { buildLocalEvent, displayTitle, type EventRecord, type GTime, type LocalEventInput } from "./schema";
import { rankEvents } from "./search";

function when(start: unknown): string {
  const t = start as GTime | undefined;
  if (t?.dateTime) {
    const d = new Date(t.dateTime);
    return Number.isNaN(d.getTime()) ? "" : d.toLocaleString(viewLocale, { dateStyle: "short", timeStyle: "short", hourCycle: viewHourCycle });
  }
  if (t?.date) return `${t.date} (all day)`;
  return "";
}

export class EventSuggestModal extends SuggestModal<EventRecord> {
  constructor(app: App, private events: () => EventRecord[], private onChoose: (r: EventRecord) => void) {
    super(app);
    this.setPlaceholder("Search calendar events");
  }

  getSuggestions(query: string): EventRecord[] {
    return rankEvents(this.events(), query, new Date()).slice(0, 50);
  }

  renderSuggestion(r: EventRecord, el: HTMLElement) {
    el.createDiv({ text: displayTitle(r) });
    const state = r.remote?.state;
    const meta = [when(r.start), state === "cancelled" || state === "missing" ? state : ""].filter(Boolean).join(" · ");
    if (meta) el.createEl("small", { text: meta });
  }

  onChooseSuggestion(r: EventRecord) {
    this.onChoose(r);
  }
}

// Validation errors from buildLocalEvent are shown inline; the modal stays open until the write succeeds.
export class LocalEventModal extends Modal {
  private input: LocalEventInput = { summary: "", start: "", end: "", allDay: false, location: "", description: "" };

  constructor(app: App, private taken: () => Set<string>, private onSubmit: (r: EventRecord) => Promise<boolean>) {
    super(app);
  }

  onOpen() {
    this.titleEl.setText("New local event");
    this.draw();
  }

  private draw() {
    const i = this.input, el = this.contentEl;
    el.empty();
    new Setting(el).setName("Title").addText((t) => t.setValue(i.summary).onChange((v) => (i.summary = v)));
    new Setting(el).setName("All day").addToggle((t) => t.setValue(i.allDay).onChange((v) => {
      i.allDay = v;
      i.start = v ? i.start.slice(0, 10) : "";
      i.end = v ? (i.end ?? "").slice(0, 10) : "";
      this.draw();
    }));
    const type = i.allDay ? "date" : "datetime-local";
    new Setting(el).setName("Start").addText((t) => { t.inputEl.type = type; t.setValue(i.start).onChange((v) => (i.start = v)); });
    new Setting(el).setName("End")
      .setDesc(i.allDay ? "Last day, optional (defaults to the start day)" : "Optional (defaults to 30 minutes after start)")
      .addText((t) => { t.inputEl.type = type; t.setValue(i.end ?? "").onChange((v) => (i.end = v)); });
    new Setting(el).setName("Location").addText((t) => t.setValue(i.location ?? "").onChange((v) => (i.location = v)));
    new Setting(el).setName("Description").addTextArea((t) => t.setValue(i.description ?? "").onChange((v) => (i.description = v)));
    const error = el.createDiv({ cls: "gcal-form-error" });
    new Setting(el).addButton((b) => b.setButtonText("Create").setCta().onClick(async () => {
      let r: EventRecord;
      try {
        r = buildLocalEvent({ ...i, end: i.end || undefined }, this.taken());
      } catch (e) {
        return void error.setText((e as Error).message);
      }
      error.setText("");
      b.setDisabled(true);
      if (await this.onSubmit(r)) this.close();
      else b.setDisabled(false);
    }));
  }
}
