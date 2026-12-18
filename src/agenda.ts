import { ItemView, Notice, TFile, type WorkspaceLeaf } from "obsidian";
import type GcalEventsPlugin from "./main";
import { possibleDuplicates } from "./reconcile";
import { displayTitle, type EventRecord, type GTime, groupByDay } from "./schema";

export const AGENDA_VIEW = "gcal-events-agenda";
const ENVELOPE = new Set(["id", "ids", "tags", "notes", "reschedules", "remote", "summary", "start", "end"]);
const DAY = 86_400_000;

type Filters = { calendar: string; origin: "all" | "local" | "remote"; rescheduled: boolean; duplicates: boolean };

const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? v : []);
const calendarsOf = (r: EventRecord): string[] =>
  r.remote ? [r.remote.calendar_id, ...arr<{ calendar_id: string }>(r.remote.also_in).map((a) => a.calendar_id)] : [];

// Timed → in `tz` (falls back to the system zone if absent or unknown); all-day → the date; junk → raw text.
function fmt(t: unknown, tz?: string): string {
  const g = t as GTime | undefined;
  if (g?.date) return g.date;
  if (!g?.dateTime) return "";
  const d = new Date(g.dateTime);
  if (Number.isNaN(d.getTime())) return g.dateTime;
  const opts: Intl.DateTimeFormatOptions = { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", timeZoneName: "short" };
  try {
    return d.toLocaleString(undefined, { ...opts, timeZone: tz });
  } catch {
    return d.toLocaleString(undefined, opts);
  }
}

function when(r: EventRecord): string {
  const s = r.start as GTime | undefined, e = r.end as GTime | undefined;
  if (s?.date) {
    // stored end is exclusive; show the last day
    const last = e?.date ? new Date(Date.parse(`${e.date}T00:00:00Z`) - DAY) : undefined;
    const lastDay = last && !Number.isNaN(last.getTime()) ? last.toISOString().slice(0, 10) : undefined;
    return `All day ${s.date}${lastDay && lastDay > s.date ? ` – ${lastDay}` : ""}`;
  }
  // Missing start.timeZone → the calendar's zone → system zone.
  const tz = s?.timeZone ?? r.remote?.calendar_time_zone;
  return [fmt(s, tz), fmt(e, tz)].filter(Boolean).join(" – ") || "(no time)";
}

function markers(el: HTMLElement, r: EventRecord) {
  const state = r.remote?.state;
  const tags = [!r.remote ? "local" : "", state === "cancelled" || state === "missing" ? state : "", arr(r.reschedules).length ? "rescheduled" : ""];
  for (const t of tags.filter(Boolean)) el.createSpan({ cls: `gcal-marker gcal-marker-${t}`, text: t });
}

export class AgendaView extends ItemView {
  private filters: Filters = { calendar: "", origin: "all", rescheduled: false, duplicates: false };
  private selected?: string;
  private listEl!: HTMLElement;
  private detailEl!: HTMLElement;

  constructor(leaf: WorkspaceLeaf, private plugin: GcalEventsPlugin) {
    super(leaf);
  }

  getViewType() { return AGENDA_VIEW; }
  getDisplayText() { return "Calendar agenda"; }
  getIcon() { return "calendar"; }

  async onOpen() {
    this.render();
  }

  /** Full redraw; called when the store changes. Filters and selection are kept. */
  render() {
    const root = this.contentEl;
    root.empty();
    root.addClass("gcal-agenda");
    this.renderFilters(root.createDiv("gcal-agenda-filters"));
    this.listEl = root.createDiv("gcal-agenda-list");
    this.detailEl = root.createDiv("gcal-agenda-detail");
    this.renderList();
    this.renderDetail();
  }

  /** Detail-pane-only redraw; called when note references change. */
  refreshDetail() {
    if (this.detailEl) this.renderDetail();
  }

  private renderFilters(el: HTMLElement) {
    const f = this.filters;
    const cals = [...new Set(this.plugin.events().flatMap(calendarsOf))].sort();
    const select = <T extends string>(options: [T, string][], value: T, set: (v: T) => void) => {
      const s = el.createEl("select", { cls: "dropdown" });
      for (const [v, label] of options) s.createEl("option", { value: v, text: label });
      s.value = value;
      s.onchange = () => { set(s.value as T); this.renderList(); };
    };
    select([["", "All calendars"], ...cals.map((c): [string, string] => [c, c])], f.calendar, (v) => (f.calendar = v));
    select([["all", "Local and remote"], ["local", "Local only"], ["remote", "Remote only"]], f.origin, (v) => (f.origin = v));
    const check = (label: string, value: boolean, set: (v: boolean) => void) => {
      const l = el.createEl("label");
      const c = l.createEl("input", { type: "checkbox" });
      c.checked = value;
      c.onchange = () => { set(c.checked); this.renderList(); };
      l.appendText(` ${label}`);
    };
    check("Rescheduled", f.rescheduled, (v) => (f.rescheduled = v));
    check("Possible duplicates", f.duplicates, (v) => (f.duplicates = v));
  }

  private renderList() {
    const f = this.filters;
    let dups = new Set<string>();
    if (f.duplicates) {
      try {
        dups = new Set(possibleDuplicates(this.plugin.events()).flat());
      } catch {
        new Notice("Possible duplicates unavailable: an event has an invalid date/time.");
      }
    }
    const shown = this.plugin.events().filter((r) =>
      (!f.calendar || calendarsOf(r).includes(f.calendar)) &&
      (f.origin === "all" || (f.origin === "local") === !r.remote) &&
      (!f.rescheduled || arr(r.reschedules).length > 0) &&
      (!f.duplicates || dups.has(r.id)));

    const el = this.listEl;
    el.empty();
    if (!shown.length) el.createDiv({ cls: "gcal-agenda-empty", text: "No events." });
    for (const { day, events } of groupByDay(shown)) {
      const label = day ? new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, { timeZone: "UTC", weekday: "short", year: "numeric", month: "short", day: "numeric" }) : "No date";
      el.createDiv({ cls: "gcal-agenda-day", text: label });
      for (const r of events) {
        const row = el.createDiv({ cls: "gcal-agenda-item" });
        if (r.id === this.selected) row.addClass("is-selected");
        const s = r.start as GTime | undefined;
        const t = s?.dateTime ? new Date(s.dateTime) : undefined;
        row.createSpan({ cls: "gcal-agenda-time", text: s?.date ? "All day" : t && !Number.isNaN(t.getTime()) ? t.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }) : "" });
        row.createSpan({ cls: "gcal-agenda-title", text: displayTitle(r) });
        markers(row, r);
        row.onclick = () => {
          this.selected = r.id;
          el.querySelectorAll(".is-selected").forEach((x) => x.removeClass("is-selected"));
          row.addClass("is-selected");
          this.renderDetail();
        };
      }
    }
  }

  private renderDetail() {
    const el = this.detailEl;
    el.empty();
    const sel = this.selected;
    // a selected id may have been merged into another record since
    const r = sel ? this.plugin.events().find((e) => e.id === sel || arr(e.ids).includes(sel)) : undefined;
    if (!r) return void el.createDiv({ cls: "gcal-agenda-empty", text: "Select an event." });

    const head = el.createDiv({ cls: "gcal-detail-head" });
    head.createEl("h4", { text: displayTitle(r) });
    markers(head, r);

    const fields = el.createEl("dl", { cls: "gcal-detail-fields" });
    const row = (k: string, v: string) => { fields.createEl("dt", { text: k }); fields.createEl("dd", { text: v }); };
    row("When", when(r));
    for (const [k, v] of Object.entries(r)) {
      if (!ENVELOPE.has(k) && v !== undefined && v !== null && v !== "") row(k, typeof v === "string" ? v : JSON.stringify(v));
    }
    if (arr(r.tags).length) row("tags", arr<string>(r.tags).join(", "));
    if (typeof r.notes === "string" && r.notes) row("notes", r.notes);

    const history = arr<{ at?: string; from?: { start?: GTime }; to?: { start?: GTime } }>(r.reschedules).filter((x) => x && typeof x === "object");
    if (history.length) {
      el.createEl("h5", { text: "Reschedule history" });
      const ul = el.createEl("ul");
      const tz = (r.start as GTime | undefined)?.timeZone ?? r.remote?.calendar_time_zone;
      for (const h of history) ul.createEl("li", { text: `${fmt({ dateTime: h.at }) || "?"}: ${fmt(h.from?.start, tz) || "?"} → ${fmt(h.to?.start, tz) || "?"}` });
    }

    const actions = el.createDiv({ cls: "gcal-detail-actions" });
    const link = r.remote?.html_link;
    if (typeof link === "string" && link.startsWith("https://")) {
      actions.createEl("button", { text: "Open in Google Calendar" }).onclick = () => window.open(link);
    }
    actions.createEl("button", { text: "Copy ID" }).onclick = async () => {
      await navigator.clipboard.writeText(r.id);
      new Notice(`Copied ${r.id}`);
    };

    el.createEl("h5", { text: "Notes" });
    const paths = this.plugin.refs.notesFor(r.id);
    if (!paths.length) return void el.createDiv({ cls: "gcal-agenda-empty", text: "No notes reference this event." });
    const lastMove = Math.max(...history.map((h) => Date.parse(h.at ?? "")).filter((n) => !Number.isNaN(n)), -Infinity);
    const ul = el.createEl("ul", { cls: "gcal-detail-notes" });
    for (const path of paths) {
      const li = ul.createEl("li");
      const a = li.createEl("a", { text: path, href: "#" });
      a.onclick = (ev) => { ev.preventDefault(); void this.app.workspace.openLinkText(path, "", false); };
      const f = this.app.vault.getAbstractFileByPath(path);
      if (f instanceof TFile && lastMove > f.stat.mtime) li.createSpan({ cls: "gcal-marker gcal-marker-rescheduled", text: "rescheduled after this note was modified" });
    }
  }
}
