import { type App, SuggestModal } from "obsidian";
import { displayTitle, type EventRecord, type GTime } from "./schema";
import { rankEvents } from "./search";

function when(start: unknown): string {
  const t = start as GTime | undefined;
  if (t?.dateTime) {
    const d = new Date(t.dateTime);
    return Number.isNaN(d.getTime()) ? "" : d.toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" });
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
