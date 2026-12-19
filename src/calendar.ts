import { type App, ItemView, Notice, sanitizeHTMLToDom, setIcon, TFile, type WorkspaceLeaf } from "obsidian";
import { hm, isPast, keepAttr, type Mode, nowLine, scrollMinute, shiftAnchor, STRIP_TAGS, taskState, type TaskState, toolbarTitle, visibleRange } from "./calview";
import { liveText, SETUP_NEEDED, statusAction, statusText } from "./humanize";
import { declined, descriptionKind, joinLinks, person, textToLines, whenText } from "./format";
import { calendarColor, monthCells, occurrences, packDay, weekAllDay } from "./layout";
import type GcalEventsPlugin from "./main";
import { addDays, missingParts, monthGrid, parseYmd, weekRange, ymd } from "./range";
import { earlierOccurrences } from "./meeting";
import { refPreview, type TaskRef } from "./refs";
import { displayTitle, type EventRecord, type GTime } from "./schema";

export const CALENDAR_VIEW = "gcal-events-calendar";

const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? v : []);
const pct = (x: number) => `${x * 100}%`;
const title = (r: EventRecord) => String(displayTitle(r));
const TIME = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }); // system locale, made once

// Start and end of a timed record as wall-clock times (an overnight event shows its real times on both day segments).
function timeRange(rec: EventRecord): string {
  const t = TIME;
  const s = new Date((rec.start as GTime | undefined)?.dateTime ?? NaN), e = new Date((rec.end as GTime | undefined)?.dateTime ?? NaN);
  if (Number.isNaN(s.getTime())) return "";
  return Number.isNaN(e.getTime()) ? t.format(s) : `${t.format(s)} – ${t.format(e)}`;
}

// Opens a note through the vault API, at a line when given (same call as the obsidian-tasks plugin uses).
function openNote(app: App, path: string, line?: number) {
  const file = app.vault.getAbstractFileByPath(path);
  if (!(file instanceof TFile)) return void new Notice(`${path} no longer exists.`);
  app.workspace.getLeaf(false).openFile(file, line === undefined ? undefined : { eState: { line: Math.max(0, line) } }).catch((e) => {
    console.error("gcal-events: could not open a note", e);
    new Notice("Could not open that note.");
  });
}

// Enter/Space on a role=button element runs its action, like a click.
function activate(el: HTMLElement, run: () => void) {
  el.onclick = run;
  el.onkeydown = (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    run();
  };
}

// Google descriptions are untrusted: sanitizeHTMLToDom, then strip anything it left that could load, run or navigate.
function descriptionDom(html: string): DocumentFragment {
  const frag = sanitizeHTMLToDom(html);
  frag.querySelectorAll(STRIP_TAGS.join(",")).forEach((e) => e.remove());
  frag.querySelectorAll("*").forEach((e) => {
    for (const a of Array.from(e.attributes)) if (!keepAttr(e.tagName, a.name, a.value)) e.removeAttribute(a.name);
  });
  frag.querySelectorAll("a").forEach((a) => {
    a.setAttribute("target", "_blank");
    a.setAttribute("rel", "noopener noreferrer");
  });
  return frag;
}

export class CalendarView extends ItemView {
  private mode: Mode = "week";
  private anchor = ymd(new Date());
  private selected?: string;
  private scrollPending = true; // scroll the week grid to its first event (07:00 if none) once the week's events are in
  private autoTop = 0; // scrollTop applyScroll last set; any other scroll position of the grid is the user's
  private navigated = true; // mode/anchor changed since the last render: grid scrollers start fresh
  private today = "";
  private icons = new Map<string, TaskState>(); // per render: task-icon state by record id
  private gcalBodyEl?: HTMLElement;
  private gcalDetailEl?: HTMLElement;
  private gcalScrollEl?: HTMLElement;
  private gcalGridEl?: HTMLElement;
  private cols: HTMLElement[] = [];
  private gcalTitleEl!: HTMLElement; // gcal-prefixed DOM fields: a plain titleEl/scrollEl/... would overwrite the base View's own member with undefined
  private prevBtn!: HTMLElement;
  private nextBtn!: HTMLElement;
  private modeSel!: HTMLSelectElement;
  private gcalSyncBtn?: HTMLButtonElement;
  private gcalStatusEl?: HTMLElement;
  private gcalLiveEl?: HTMLElement; // visually hidden live region, the view's only one: see liveText
  private gcalLiveKey = "ok";
  private gcalAnnounceNext = false; // set by Sync/Retry: announce that sync's result once
  private gcalStatusKey = ""; // text|action|tooltip last drawn: the status is rebuilt only when it changes (keeps focus)
  private gcalEmptyKey = ""; // empty-state message last drawn ("" = none); a status change redraws only when it differs

  constructor(leaf: WorkspaceLeaf, private plugin: GcalEventsPlugin) {
    super(leaf);
  }

  getViewType() { return CALENDAR_VIEW; }
  getDisplayText() { return "Calendar"; }
  getIcon() { return "calendar"; }

  async onOpen() {
    const root = this.contentEl;
    root.empty();
    root.addClass("gcal-cal");
    this.buildToolbar(root.createDiv("gcal-cal-toolbar"));
    this.gcalBodyEl = root.createDiv("gcal-cal-body");
    // one shared hook that redraws every open calendar view; cleared when the last one closes
    this.plugin.onLoadedChange = this.plugin.renderCalendars;
    this.registerInterval(window.setInterval(() => this.tick(), 60_000));
    this.navigate();
    this.gcalShowStatus();
  }

  async onClose() {
    if (!this.plugin.calendars().some((v) => v !== this)) this.plugin.onLoadedChange = undefined;
    this.gcalBodyEl = undefined;
    this.contentEl.empty();
  }

  onResize() {
    if (this.scrollPending) this.applyScroll();
  }

  private buildToolbar(bar: HTMLElement) {
    bar.createEl("button", { cls: "gcal-cal-today", text: "Today" }).onclick = () => {
      this.anchor = ymd(new Date());
      this.navigate();
    };
    const step = (dir: 1 | -1, icon: string) => {
      const b = bar.createEl("button", { cls: "clickable-icon gcal-cal-step" });
      setIcon(b, icon);
      b.onclick = () => {
        this.anchor = shiftAnchor(this.mode, this.anchor, dir);
        this.navigate();
      };
      return b;
    };
    this.prevBtn = step(-1, "chevron-left");
    this.nextBtn = step(1, "chevron-right");
    this.gcalTitleEl = bar.createDiv({ cls: "gcal-cal-title", attr: { "aria-live": "polite" } });
    this.gcalStatusEl = bar.createDiv("gcal-cal-status");
    this.gcalLiveEl = bar.createSpan({ cls: "gcal-sr-only", attr: { "aria-live": "polite" } });
    this.gcalSyncBtn = bar.createEl("button", { cls: "clickable-icon gcal-cal-sync", attr: { "aria-label": "Sync now" } });
    setIcon(this.gcalSyncBtn, "refresh-cw");
    this.gcalSyncBtn.onclick = () => this.gcalRun("retry");
    this.modeSel = bar.createEl("select", { cls: "dropdown gcal-cal-mode", attr: { "aria-label": "View" } });
    this.modeSel.createEl("option", { value: "week", text: "Week" });
    this.modeSel.createEl("option", { value: "month", text: "Month" });
    this.modeSel.onchange = () => {
      this.mode = this.modeSel.value === "month" ? "month" : "week";
      this.navigate();
    };
  }

  private navigate() {
    this.scrollPending = true;
    this.navigated = true;
    this.plugin.ensureLoaded(visibleRange(this.mode, this.anchor));
    this.render();
  }

  private tick() {
    if (ymd(new Date()) !== this.today) this.render(); // midnight: today circle, past fading, now-line column
    else this.placeNow();
    this.gcalShowStatus(); // "Synced 5 min ago" ages with the same minute tick
  }

  /** Plugin settings changed to a complete config: fetch what this view shows (only the parts not loaded yet). */
  gcalReload() {
    this.plugin.ensureLoaded(visibleRange(this.mode, this.anchor));
  }

  private gcalRun(action: "settings" | "retry" | undefined) {
    if (action === "settings") this.plugin.gcalOpenSettings();
    else if (action === "retry") {
      this.gcalAnnounceNext = true;
      this.plugin.gcalSyncVisible(visibleRange(this.mode, this.anchor));
    }
  }

  /** Toolbar sync button and status text from plugin.gcalSyncStatus; called on every status change and each minute. */
  gcalShowStatus() {
    const btn = this.gcalSyncBtn, el = this.gcalStatusEl;
    if (!btn || !el) return;
    const s = this.plugin.gcalSyncStatus;
    const syncing = s.phase === "syncing";
    btn.toggleClass("is-syncing", syncing);
    btn.disabled = syncing || s.phase === "loading";
    btn.setAttribute("aria-busy", String(syncing));
    const text = statusText(s, Date.now()), action = statusAction(s), tip = s.phase === "setup" || s.phase === "error" ? s.error?.detail ?? "" : "";
    const key = `${text}|${action}|${tip}`;
    const say = liveText(this.gcalLiveKey, s, Date.now(), this.gcalAnnounceNext);
    if (say && this.gcalLiveEl) {
      this.gcalLiveKey = say.key;
      this.gcalAnnounceNext = false;
      this.gcalLiveEl.setText(say.text);
    }
    if (key !== this.gcalStatusKey) {
      this.gcalStatusKey = key;
      el.empty();
      el.toggleClass("is-error", s.phase === "error");
      el.toggleClass("is-setup", s.phase === "setup");
      const node = action ? el.createEl("button", { cls: "gcal-cal-status-btn", text }) : el.createSpan({ text });
      if (tip) node.setAttribute("title", tip);
      if (action) node.onclick = () => this.gcalRun(action);
    }
    if (this.gcalEmptyFor() !== this.gcalEmptyKey) this.render();
  }

  // Key of the empty-state message for the visible range, "" when none: no events shown and setup needed, a failed sync,
  // nothing synced yet this session, or a sync running while these days have not been fetched yet ("Loading events…").
  private gcalEmptyFor(): string {
    const s = this.plugin.gcalSyncStatus;
    const visible = visibleRange(this.mode, this.anchor);
    const kind = s.phase === "setup" || s.phase === "error" ? s.phase
      : s.phase === "idle" && s.lastOkAt === undefined ? "never"
      : s.phase === "syncing" && missingParts(this.plugin.loaded, visible).length ? "syncing" : "";
    if (!kind || occurrences(this.plugin.events(), visible).length) return "";
    return `${kind}|${s.error?.title ?? ""}|${s.error?.detail ?? ""}`;
  }

  // Centred over the (empty) grid; the overlay lets clicks through except on the message box. Text only via createEl({text}).
  private gcalRenderEmpty(main: HTMLElement) {
    const s = this.plugin.gcalSyncStatus;
    const box = main.createDiv("gcal-cal-empty").createDiv("gcal-cal-empty-box"); // not a live region: the toolbar announcer is the only one
    const button = (text: string, action: "settings" | "retry") => {
      box.createEl("button", { cls: "mod-cta", text }).onclick = () => this.gcalRun(action);
    };
    if (s.phase === "syncing") return void box.createEl("p", { cls: "gcal-cal-empty-loading", text: "Loading events from Google Calendar…" });
    if (s.phase === "idle") {
      box.createEl("p", { text: "Not synced yet. Press Sync to load your events." });
      return button("Sync now", "retry");
    }
    const err = s.error ?? SETUP_NEEDED;
    if (s.phase === "setup" && err === SETUP_NEEDED) box.createEl("p", { text: "Connect Google Calendar in the plugin settings to see your events." });
    else {
      box.createEl("p", { cls: "gcal-cal-empty-title", text: s.phase === "error" ? `Sync failed: ${err.title}` : err.title });
      if (err.detail) box.createEl("p", { cls: "gcal-cal-empty-detail", text: err.detail });
    }
    const action = statusAction(s);
    if (action) button(action === "settings" ? "Open settings" : "Retry", action);
  }

  /** Full redraw of grid and detail from the store; called on navigation and whenever the store or note refs change. */
  render() {
    const body = this.gcalBodyEl;
    if (!body) return;
    // every scroller the view builds carries data-gcal-scroll=<role>; a data refresh keeps all of them
    const scrolls = new Map(Array.from(body.querySelectorAll<HTMLElement>("[data-gcal-scroll]"), (e) => [e.dataset.gcalScroll!, e.scrollTop]));
    const fresh = this.navigated;
    this.navigated = false;
    const active = body.ownerDocument.activeElement;
    const focusKey = active instanceof HTMLElement && body.contains(active) ? active.dataset.gcalKey : undefined;

    body.empty();
    this.gcalScrollEl = this.gcalGridEl = undefined;
    this.cols = [];
    this.icons.clear();
    this.today = ymd(new Date());

    const kind = this.mode === "week" ? "week" : "month";
    this.gcalTitleEl.setText(toolbarTitle(this.mode, this.anchor));
    this.modeSel.value = this.mode;
    this.prevBtn.setAttribute("aria-label", `Previous ${kind}`);
    this.nextBtn.setAttribute("aria-label", `Next ${kind}`);

    const main = body.createDiv("gcal-cal-main");
    if (this.mode === "week") this.renderWeek(main);
    else this.renderMonth(main);
    this.gcalEmptyKey = this.gcalEmptyFor();
    if (this.gcalEmptyKey) this.gcalRenderEmpty(main);
    this.gcalDetailEl = body.createDiv({ cls: "gcal-cal-detail", attr: { role: "region", "aria-label": "Event details", "data-gcal-scroll": "detail" } });
    this.renderDetail();

    // navigation: grid scrollers start at the top (week grid: initial-scroll rule); the detail keeps its place either way
    for (const e of Array.from(body.querySelectorAll<HTMLElement>("[data-gcal-scroll]"))) {
      const role = e.dataset.gcalScroll!, top = scrolls.get(role);
      if (top !== undefined && (!fresh || role === "detail") && !(role === "week-grid" && this.scrollPending)) e.scrollTop = top;
    }
    if (this.scrollPending) this.applyScroll();
    if (focusKey) Array.from(body.querySelectorAll<HTMLElement>("[data-gcal-key]")).find((e) => e.dataset.gcalKey === focusKey)?.focus();
  }

  private applyScroll() {
    if (this.mode !== "week") return void (this.scrollPending = false);
    const grid = this.gcalGridEl, scroll = this.gcalScrollEl;
    if (!grid || !scroll || !grid.offsetHeight) return; // hidden view: retry on resize / next render
    const week = weekRange(this.anchor);
    const occs = occurrences(this.plugin.events(), week);
    scroll.scrollTop = Math.max(0, (scrollMinute(occs) - 30) / 1440) * grid.offsetHeight;
    this.autoTop = scroll.scrollTop;
    // nothing to show yet and the week not fetched: stay pending, the render after the sync (onLoadedChange) re-targets
    if (occs.length || !missingParts(this.plugin.loaded, week).length) this.scrollPending = false;
  }

  private placeNow() {
    this.gcalBodyEl?.querySelectorAll(".gcal-now").forEach((e) => e.remove());
    if (this.mode !== "week") return;
    const pos = nowLine(weekRange(this.anchor), new Date());
    if (pos && this.cols[pos.col]) this.cols[pos.col].createDiv({ cls: "gcal-now", attr: { "aria-hidden": "true" } }).style.top = pct(pos.frac);
  }

  private taskIcon(parent: HTMLElement, rec: EventRecord) {
    let state = this.icons.get(rec.id);
    if (state === undefined) {
      const refs = this.plugin.refs;
      state = refs.hasTasks(rec.id) ? taskState(refs.tasksFor(rec.id)) : "none";
      this.icons.set(rec.id, state);
    }
    if (state === "none") return;
    const i = parent.createSpan({ cls: "gcal-task-icon", attr: { "aria-label": "Has tasks", role: "img" } });
    if (state === "done") i.addClass("is-done");
    setIcon(i, "check-circle-2");
  }

  private eventEl(parent: HTMLElement, rec: EventRecord, key: string, past: boolean, cls: string): HTMLElement {
    const el = parent.createDiv({ cls: ["gcal-ev", cls], attr: { tabindex: "0", role: "button", "data-gcal-key": key } });
    el.dataset.gcalId = rec.id;
    el.style.setProperty("--gcal-c", `var(${calendarColor(rec)})`);
    if (past) el.addClass("is-past");
    if (rec.remote?.state === "missing") el.addClass("is-missing");
    if (declined(rec)) el.addClass("is-declined");
    if (!rec.remote) el.addClass("is-local");
    if (this.isSelected(rec)) el.addClass("is-selected");
    el.onclick = () => this.select(rec.id);
    el.onkeydown = (e) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      e.preventDefault();
      this.select(rec.id);
    };
    return el;
  }

  private titleLine(el: HTMLElement, rec: EventRecord) {
    const line = el.createDiv("gcal-ev-title");
    line.createSpan({ cls: "gcal-ev-name", text: title(rec) });
    if (declined(rec)) line.createSpan({ cls: "gcal-sr-only", text: " (declined)" });
    this.taskIcon(line, rec);
  }

  private renderWeek(main: HTMLElement) {
    const week = weekRange(this.anchor);
    const occs = occurrences(this.plugin.events(), week);
    const days = Array.from({ length: 7 }, (_, i) => addDays(week.from, i));
    const dow = new Intl.DateTimeFormat(undefined, { weekday: "short" });
    const now = new Date();
    const wrap = main.createDiv("gcal-week");

    const head = wrap.createDiv("gcal-week-head");
    head.createDiv("gcal-gutter");
    for (const d of days) {
      const cell = head.createDiv("gcal-week-day");
      if (d < this.today) cell.addClass("is-past");
      cell.createDiv({ cls: "gcal-week-dow", text: dow.format(parseYmd(d)) });
      const n = cell.createDiv({ cls: "gcal-daynum", text: String(parseYmd(d).getDate()) });
      if (d === this.today) n.addClass("is-today");
    }

    const allDay = wrap.createDiv({ cls: "gcal-week-allday", attr: { "data-gcal-scroll": "week-allday" } });
    const bars = weekAllDay(occs, week);
    const rows = Math.max(1, ...bars.map((b) => b.row + 1));
    allDay.createDiv("gcal-gutter").style.gridRow = `1 / span ${rows}`;
    for (const b of bars) {
      const last = addDays(week.from, b.startCol + b.span - 1);
      const el = this.eventEl(allDay, b.rec, `${b.rec.id}|allday`, !b.continuesAfter && last < this.today, "gcal-bar");
      el.style.gridColumn = `${b.startCol + 2} / span ${b.span}`;
      el.style.gridRow = String(b.row + 1);
      if (b.continuesBefore) el.addClass("continues-before");
      if (b.continuesAfter) el.addClass("continues-after");
      this.titleLine(el, b.rec);
    }

    this.gcalScrollEl = wrap.createDiv({ cls: "gcal-week-scroll", attr: { "data-gcal-scroll": "week-grid" } });
    const sc = this.gcalScrollEl;
    sc.addEventListener("scroll", () => { if (Math.abs(sc.scrollTop - this.autoTop) > 2) this.scrollPending = false; }); // user scrolled: keep their place
    const grid = (this.gcalGridEl = sc.createDiv("gcal-week-grid"));
    const hours = grid.createDiv({ cls: "gcal-gutter gcal-week-hours", attr: { "aria-hidden": "true" } });
    for (let h = 1; h < 24; h++) hours.createDiv({ cls: "gcal-hour", text: hm(h * 60) }).style.top = pct(h / 24);
    for (const d of days) {
      const col = grid.createDiv("gcal-week-col");
      if (d === this.today) col.addClass("is-today");
      this.cols.push(col);
      for (const p of packDay(occs.filter((o) => o.day === d))) {
        const el = this.eventEl(col, p.rec, `${p.rec.id}|${d}`, isPast(p, now), "gcal-block");
        el.setCssStyles({ top: pct(p.startMin / 1440), height: pct((p.endMin - p.startMin) / 1440), left: pct(p.col / p.cols), width: pct(1 / p.cols) });
        this.titleLine(el, p.rec);
        el.createDiv({ cls: "gcal-ev-time", text: timeRange(p.rec) });
      }
    }
    this.placeNow();
  }

  private renderMonth(main: HTMLElement) {
    const range = monthGrid(this.anchor);
    const cells = monthCells(occurrences(this.plugin.events(), range), range, 3);
    const month = this.anchor.slice(0, 7);
    const dow = new Intl.DateTimeFormat(undefined, { weekday: "short" });
    const firstOf = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });
    const now = new Date();
    const wrap = main.createDiv("gcal-month");

    const head = wrap.createDiv("gcal-month-head");
    for (let i = 0; i < 7; i++) head.createDiv({ cls: "gcal-month-dow", text: dow.format(parseYmd(addDays(range.from, i))) });

    const grid = wrap.createDiv({ cls: "gcal-month-grid", attr: { "data-gcal-scroll": "month-grid" } });
    grid.style.setProperty("--gcal-rows", String(cells.length / 7));
    for (const c of cells) {
      const cell = grid.createDiv("gcal-month-cell");
      if (c.day.slice(0, 7) !== month) cell.addClass("is-outside");
      const date = parseYmd(c.day);
      const n = cell.createDiv({ cls: "gcal-daynum", text: c.day.endsWith("-01") ? firstOf.format(date) : String(date.getDate()) });
      if (c.day === this.today) n.addClass("is-today");
      for (const o of c.items) {
        const el = this.eventEl(cell, o.rec, `${o.rec.id}|${c.day}`, isPast(o, now), o.allDay ? "gcal-chip-allday" : "gcal-chip");
        if (!o.allDay) {
          el.createSpan({ cls: "gcal-dot", attr: { "aria-hidden": "true" } });
          el.createSpan({ cls: "gcal-ev-time", text: hm(o.startMin) });
        }
        this.titleLine(el, o.rec);
      }
      if (c.more) {
        cell.createEl("button", { cls: "gcal-more", text: `+${c.more} more` }).onclick = () => {
          this.mode = "week";
          this.anchor = c.day;
          this.navigate();
        };
      }
    }
  }

  private selectedRecord(): EventRecord | undefined {
    const sel = this.selected;
    // a selected id may have been merged into another record since
    return sel ? this.plugin.events().find((e) => e.id === sel || arr(e.ids).includes(sel)) : undefined;
  }

  private isSelected(rec: EventRecord): boolean {
    const sel = this.selected;
    return !!sel && (rec.id === sel || arr(rec.ids).includes(sel));
  }

  private select(id: string | undefined) {
    this.selected = id;
    this.gcalLookBack();
    this.gcalBodyEl?.querySelectorAll<HTMLElement>(".gcal-ev").forEach((e) => e.toggleClass("is-selected", !!id && e.dataset.gcalId === id));
    if (this.gcalDetailEl) {
      this.renderDetail();
      this.gcalDetailEl.scrollTop = 0;
    }
  }

  // A monthly meeting's previous occurrence lies outside the view's ± 14 days: ask for 35 more days before it (only
  // what is missing is fetched). The range reaches to the visible end so it cannot displace the view's own request.
  private gcalLookBack() {
    const rec = this.selectedRecord();
    if (!rec?.remote?.recurring_event_id) return;
    const s = rec.start as GTime | undefined;
    const start = new Date(s?.dateTime ?? `${s?.date}T00:00`);
    if (Number.isNaN(start.getTime())) return;
    const visible = visibleRange(this.mode, this.anchor), back = addDays(ymd(start), -35);
    this.plugin.ensureLoaded({ from: back < visible.from ? back : visible.from, to: visible.to });
  }

  private renderDetail() {
    const el = this.gcalDetailEl!;
    el.empty();
    const r = this.selectedRecord();
    this.gcalBodyEl?.toggleClass("has-detail", !!r);
    if (!r) return;

    const head = el.createDiv("gcal-detail-head");
    const said = declined(r);
    head.createEl("h3", { text: title(r), cls: said ? "is-declined" : "" });
    const close = head.createEl("button", { cls: "clickable-icon gcal-detail-close", attr: { "aria-label": "Close details" } });
    setIcon(close, "x");
    close.onclick = () => this.select(undefined);

    const fields = el.createEl("dl", { cls: "gcal-detail-fields" });
    const row = (k: string, v: string) => {
      if (!v) return;
      fields.createEl("dt", { text: k });
      fields.createEl("dd", { text: v });
    };
    row("When", whenText(r));
    row("Creator", person(r.creator));
    row("Organizer", person(r.organizer));
    row("Response", said ? "Declined" : ""); // on a shared calendar `self` is its owner, so not "Your"

    const bar = el.createDiv("gcal-detail-actions");
    for (const { url, label } of joinLinks(r))
      bar.createEl("button", { cls: "mod-cta", text: label, attr: { title: url } }).onclick = () => window.open(url, "_blank", "noopener,noreferrer");
    const note = bar.createEl("button", { text: this.plugin.gcalMeetingNotePath(r.id) ? "Open meeting note" : "Create meeting note", attr: { "data-gcal-key": "meeting-note" } });
    note.onclick = async () => {
      note.disabled = true; // a second click would create a second note
      await this.plugin.gcalOpenMeetingNote(r);
      note.disabled = false;
    };

    const desc = r.description;
    if (typeof desc === "string" && desc.trim()) {
      const d = el.createDiv("gcal-detail-desc");
      if (descriptionKind(desc) === "html") d.appendChild(descriptionDom(desc));
      else for (const line of textToLines(desc)) line ? d.createDiv({ text: line }) : d.createEl("br");
    }

    const actions = el.createDiv("gcal-detail-actions");
    const link = r.remote?.html_link;
    if (typeof link === "string" && link.startsWith("https://")) {
      actions.createEl("button", { text: "Open in Google Calendar" }).onclick = () => window.open(link, "_blank", "noopener,noreferrer");
    }
    actions.createEl("button", { text: "Copy ID" }).onclick = async () => {
      await navigator.clipboard.writeText(r.id);
      new Notice(`Copied ${r.id}`);
    };

    el.createEl("h4", { text: "Tasks" });
    const tasks = this.plugin.refs.tasksFor(r.id);
    if (tasks.length) this.gcalTaskList(el, tasks);
    else el.createDiv({ cls: "gcal-detail-empty", text: "No tasks reference this event." });

    el.createEl("h4", { text: "Notes" });
    const refs = this.gcalNoteRefs(r.id, tasks);
    if (refs.length) this.gcalNoteList(el, refs);
    else el.createDiv({ cls: "gcal-detail-empty", text: "No notes reference this event." });

    this.gcalLastTime(el, r, tasks, refs);
  }

  // an inline reference on a line already listed as a task of this event is not repeated; property-only rows stay
  private gcalNoteRefs(id: string, tasks: { path: string; task: TaskRef }[]): { path: string; line?: number }[] {
    const taskLines = new Set(tasks.map(({ path, task }) => `${task.line}|${path}`));
    return this.plugin.refs.refsFor(id).filter((x) => x.line === undefined || !taskLines.has(`${x.line}|${x.path}`));
  }

  // Recurring meetings: the latest earlier occurrence that left something behind, with its open tasks and notes.
  // Rows already listed for this occurrence are not repeated.
  private gcalLastTime(el: HTMLElement, rec: EventRecord, tasks: { path: string; task: TaskRef }[], refs: { path: string; line?: number }[]) {
    const lines = new Set(tasks.map(({ path, task }) => `${task.line}|${path}`));
    const noted = new Set(refs.map((x) => `${x.line ?? ""}|${x.path}`));
    for (const prev of earlierOccurrences(this.plugin.events(), rec)) {
      const all = this.plugin.refs.tasksFor(prev.id);
      const open = all.filter(({ path, task }) => !task.done && !lines.has(`${task.line}|${path}`));
      const notes = this.gcalNoteRefs(prev.id, all).filter((x) => !noted.has(`${x.line ?? ""}|${x.path}`));
      if (!open.length && !notes.length) continue;
      el.createEl("h4", { text: "Last time" });
      el.createDiv({ cls: "gcal-detail-empty", text: whenText(prev) });
      if (open.length) this.gcalTaskList(el, open);
      if (notes.length) this.gcalNoteList(el, notes);
      return;
    }
  }

  private gcalTaskList(el: HTMLElement, tasks: { path: string; task: TaskRef }[]) {
    const list = el.createDiv("gcal-tasks");
    for (const { path, task } of tasks) {
      const key = `${task.line}|${path}`;
      const t = list.createDiv("gcal-task");
      if (task.done) t.addClass("is-done");
      // the checkbox writes only its own character to the note; the text next to it opens the note (separate targets)
      const box = t.createEl("input", { type: "checkbox", cls: "task-list-item-checkbox", attr: { "aria-label": `Done: ${task.text}`, "data-gcal-key": `task-box|${key}` } });
      box.checked = task.done;
      let busy = false;
      box.onchange = async () => {
        const want = box.checked;
        if (busy) return void (box.checked = !want); // a write for this task is still running
        busy = true;
        t.toggleClass("is-done", want); // optimistic; the redraw after the note changes shows the indexed state
        if (!(await this.plugin.gcalToggleTask(path, task, want))) {
          box.checked = !want;
          t.toggleClass("is-done", !want);
        }
        busy = false;
      };
      const open = t.createDiv({ cls: "gcal-task-open", attr: { tabindex: "0", role: "button", "aria-label": `Open in note: ${task.text} (${path})`, "data-gcal-key": `task|${key}` } });
      open.createSpan({ cls: "gcal-task-text", text: task.text });
      open.createSpan({ cls: "gcal-task-path", text: path });
      activate(open, () => openNote(this.app, path, task.line));
    }
  }

  private gcalNoteList(el: HTMLElement, refs: { path: string; line?: number }[]) {
    const ul = el.createEl("ul", { cls: "gcal-detail-notes" });
    const previews = new Map<string, { line: number; out: HTMLElement }[]>();
    for (const { path, line } of refs) {
      const li = ul.createEl("li");
      const a = li.createEl("a", { href: "#", attr: { title: path, "data-gcal-key": `note|${line ?? ""}|${path}` } });
      a.createSpan({ text: path.replace(/^.*\//, "").replace(/\.md$/, "") });
      if (line !== undefined) a.createSpan({ cls: "gcal-note-line", text: `:${line + 1}` });
      a.onclick = (ev) => { ev.preventDefault(); openNote(this.app, path, line); };
      if (line !== undefined) previews.set(path, [...(previews.get(path) ?? []), { line, out: li.createDiv("gcal-note-preview") }]);
    }
    // previews read lazily from the vault cache (text only); a note that is gone or unreadable collapses them
    for (const [path, rows] of previews) {
      const f = this.app.vault.getAbstractFileByPath(path);
      const collapse = () => rows.forEach(({ out }) => out.addClass("is-empty"));
      if (!(f instanceof TFile)) { collapse(); continue; }
      void this.app.vault.cachedRead(f).then((text) => {
        const lines = text.split("\n");
        for (const { line, out } of rows) {
          const text = refPreview(lines[line] ?? "");
          out.setText(text);
          out.toggleClass("is-empty", !text); // a line holding only the reference: no blank row
          if (text) out.setAttribute("title", text); // the row is one line; the (80-character) preview on hover
        }
      }, collapse);
    }
  }
}
