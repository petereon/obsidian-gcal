import { type App, ItemView, Notice, sanitizeHTMLToDom, setIcon, TFile, type WorkspaceLeaf } from "obsidian";
import { autoOpen, clock, dayDots, dayTitle, duration, isPast, keepAttr, lookBackRange, monthTitle, shiftMonth, STRIP_TAGS, taskState } from "./calview";
import { liveText, SETUP_NEEDED, splitCommand, statusAction, statusText } from "./humanize";
import { viewLocale } from "./locale";
import { declined, descriptionKind, eventLabel, joinLinks, person, textToLines, whenText } from "./format";
import { byDayOrder, calendarColor, monthCells, type Occurrence, occurrences } from "./layout";
import type GcalEventsPlugin from "./main";
import { addDays, missingParts, monthGrid, parseYmd, weekRange, ymd } from "./range";
import { earlierOccurrences } from "./meeting";
import { refPreview, type TaskRef } from "./refs";
import { displayTitle, type EventRecord, type GTime } from "./schema";

export const CALENDAR_VIEW = "gcal-events-calendar";

const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? v : []);
const title = (r: EventRecord) => String(displayTitle(r));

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

type Task = { path: string; task: TaskRef };
type NoteRef = { path: string; line?: number };
const nowMinute = (now: Date) => now.getHours() * 60 + now.getMinutes();

export class CalendarView extends ItemView {
  private anchor = ymd(new Date()); // the day on the page; the month map shows its month
  private selected?: string | null; // the opened meeting's id; undefined: pick one for the day, null: the user closed it
  private gcalAutoPicked = false; // the open meeting was chosen by the view, so it may move on as time passes
  private navigated = true; // another day since the last render: the page starts at the top
  private today = "";
  private gcalNowDrawn = ""; // which of the day's meetings are over or running, as last drawn
  private gcalBodyEl?: HTMLElement;
  private gcalPageEl!: HTMLElement;
  private gcalMonthEl!: HTMLElement;
  private gcalDayEl!: HTMLElement;
  private gcalOwedEl!: HTMLElement;
  private gcalMonthTitleEl!: HTMLElement; // gcal-prefixed DOM fields: a plain titleEl/scrollEl/... would overwrite the base View's own member with undefined
  private gcalTitleEl!: HTMLElement;
  private gcalSyncBtn?: HTMLButtonElement;
  private gcalStatusEl?: HTMLElement;
  private gcalLiveEl?: HTMLElement; // visually hidden live region, the view's only one: see liveText
  private gcalLiveKey = "ok";
  private gcalAnnounceNext = false; // set by Sync/Retry: announce that sync's result once
  private gcalStatusKey = ""; // text|action|tooltip last drawn: the status is rebuilt only when it changes (keeps focus)
  private gcalMessageDrawn = ""; // empty state or banner last drawn ("" = none); a status change redraws only when it differs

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
    const body = (this.gcalBodyEl = root.createDiv("gcal-cal-body")); // month map and "still to prepare" left, day page right
    const side = body.createDiv("gcal-side");
    this.gcalBuildMonthHead(side.createDiv("gcal-cal-toolbar gcal-side-head"));
    this.gcalMonthEl = side.createDiv("gcal-month");
    this.gcalPageEl = body.createDiv("gcal-page");
    this.gcalBuildPageHead(this.gcalPageEl.createDiv("gcal-cal-toolbar gcal-page-head"));
    this.gcalDayEl = this.gcalPageEl.createDiv("gcal-day");
    this.gcalOwedEl = body.createDiv("gcal-owed");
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

  private gcalRange() { return monthGrid(this.anchor); }

  private gcalBuildMonthHead(bar: HTMLElement) {
    this.gcalMonthTitleEl = bar.createEl("h2", { cls: "gcal-cal-title" });
    const step = (dir: 1 | -1, icon: string, label: string) => {
      const b = bar.createEl("button", { cls: "clickable-icon gcal-cal-step", attr: { "aria-label": label } });
      setIcon(b, icon);
      b.onclick = () => this.gcalPick(shiftMonth(this.anchor, dir));
    };
    step(-1, "chevron-left", "Previous month");
    bar.createEl("button", { cls: "gcal-cal-today", text: "Today" }).onclick = () => this.gcalPick(ymd(new Date()));
    step(1, "chevron-right", "Next month");
  }

  private gcalBuildPageHead(bar: HTMLElement) {
    this.gcalTitleEl = bar.createEl("h2", { cls: "gcal-cal-title", attr: { "aria-live": "polite" } });
    this.gcalStatusEl = bar.createDiv("gcal-cal-status");
    this.gcalLiveEl = bar.createSpan({ cls: "gcal-sr-only", attr: { "aria-live": "polite" } });
    this.gcalSyncBtn = bar.createEl("button", { cls: "clickable-icon gcal-cal-sync", attr: { "aria-label": "Sync now" } });
    setIcon(this.gcalSyncBtn, "refresh-cw");
    this.gcalSyncBtn.onclick = () => this.gcalRun("retry");
  }

  private gcalPick(day: string, id?: string) {
    this.anchor = day;
    this.selected = id;
    this.gcalAutoPicked = false;
    this.navigate();
  }

  private navigate() {
    this.navigated = true;
    this.gcalRequest();
    this.render();
  }

  private tick() {
    const today = ymd(new Date());
    if (today !== this.today) {
      if (this.anchor === this.today) this.gcalPick(today); // midnight: the page follows the day it was showing
      else this.render();
    } else if (this.gcalNowKey() !== this.gcalNowDrawn) { // a meeting started or ended
      if (this.gcalAutoPicked && !this.gcalDayEl.contains(this.gcalDayEl.ownerDocument.activeElement)) this.selected = undefined;
      this.render();
    } else this.gcalDayEl?.querySelectorAll<HTMLElement>(".gcal-now-label").forEach((e) => e.setText(this.gcalLeft(Number(e.dataset.gcalEnd))));
    this.gcalShowStatus(); // "Synced 5 min ago" ages with the same minute tick
  }

  /** Plugin settings changed to a complete config: fetch what this view shows (only the parts not loaded yet). */
  gcalReload() {
    this.gcalRequest();
  }

  private gcalRun(action: "settings" | "retry" | "login" | undefined) {
    if (action === "settings") this.plugin.gcalOpenSettings();
    else if (action === "login") void this.plugin.gcalSignIn();
    else if (action === "retry") {
      this.gcalAnnounceNext = true;
      this.plugin.gcalSyncVisible(this.gcalRange());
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
    const text = statusText(s, Date.now()), action = statusAction(s), tip = action === "login" ? (s.phase === "signin" ? "Open the sign-in page again" : "Click to sign in with Google")
      : s.phase === "setup" || s.phase === "error" ? s.error?.detail ?? "" : "";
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
    if (this.gcalMessageKey() !== this.gcalMessageDrawn) this.render();
  }

  // Which message the day page needs, "" when none. With no events in the month it is an empty state: setup needed, a failed
  // sync, nothing synced yet, or a first sync of these days running. With events on screen only setup and failure show,
  // as a banner above them, so the fix can be read without hovering.
  private gcalMessageKey(): string {
    const s = this.plugin.gcalSyncStatus;
    const visible = this.gcalRange();
    const problem = s.phase === "setup" || s.phase === "error" || s.phase === "signin";
    const kind = problem ? s.phase
      : s.phase === "idle" && s.lastOkAt === undefined ? "never"
      : s.phase === "syncing" && missingParts(this.plugin.loaded, visible).length ? "syncing" : "";
    if (!kind) return "";
    const shown = occurrences(this.plugin.events(), visible).length > 0;
    if (shown && !problem) return "";
    return `${shown ? "banner" : "empty"}|${kind}|${s.error?.title ?? ""}|${s.error?.detail ?? ""}`;
  }

  private gcalButton(parent: HTMLElement, text: string, cls: string, run: () => void) {
    parent.createEl("button", { cls, text }).onclick = run;
  }

  // What went wrong and the way out, for the empty state and the banner. Text only via createEl({text}).
  private gcalProblem(box: HTMLElement) {
    const s = this.plugin.gcalSyncStatus;
    if (s.phase === "signin") {
      box.addClass("is-waiting");
      box.createEl("p", { text: "Finish signing in to Google in your browser." });
      return this.gcalButton(box.createDiv("gcal-cal-problem-actions"), "Open sign-in again", "", () => this.gcalRun("login"));
    }
    const err = s.error ?? SETUP_NEEDED;
    const { text, command } = splitCommand(err.detail ?? "");
    if (s.phase === "setup" && err === SETUP_NEEDED) box.createEl("p", { text: "Connect Google Calendar in the plugin settings to see your events." });
    else {
      box.createEl("p", { cls: "gcal-cal-empty-title", text: s.phase === "error" ? `Sync failed: ${err.title}` : err.title });
      if (text) box.createEl("p", { cls: "gcal-cal-empty-detail", text });
      if (command) box.createEl("code", { cls: "gcal-cal-command", text: command });
    }
    const row = box.createDiv("gcal-cal-problem-actions");
    const action = statusAction(s);
    if (action) {
      const label = { settings: "Open settings", retry: "Retry", login: "Sign in with Google" }[action];
      this.gcalButton(row, label, "mod-cta", () => this.gcalRun(action));
    }
    if (command) this.gcalButton(row, "Copy command", "", async () => {
      await navigator.clipboard.writeText(command);
      new Notice("Command copied. Run it in a terminal, then Retry.");
    });
    if (action === "login") this.gcalButton(row, "Retry", "", () => this.gcalRun("retry")); // signed in elsewhere
  }

  // Stands in for the day page while the month has no events.
  private gcalRenderEmpty(main: HTMLElement) {
    const s = this.plugin.gcalSyncStatus;
    const box = main.createDiv("gcal-cal-empty").createDiv("gcal-cal-empty-box"); // not a live region: the toolbar announcer is the only one
    if (s.phase === "syncing") return void box.createEl("p", { cls: "gcal-cal-empty-loading", text: "Loading events from Google Calendar…" });
    if (s.phase === "idle") {
      box.createEl("p", { text: "Not synced yet. Press Sync to load your events." });
      return this.gcalButton(box, "Sync now", "mod-cta", () => this.gcalRun("retry"));
    }
    this.gcalProblem(box);
  }

  /** Full redraw of month, day page and prep list from the store; on navigation and whenever the store or note refs change. */
  render() {
    const body = this.gcalBodyEl;
    if (!body) return;
    const fresh = this.navigated;
    this.navigated = false;
    const scroll = [body.scrollTop, this.gcalPageEl.scrollTop]; // the body scrolls when stacked, the page when side by side
    const active = body.ownerDocument.activeElement;
    const focusKey = active instanceof HTMLElement && body.contains(active) ? active.dataset.gcalKey : undefined;

    this.gcalMonthEl.empty();
    this.gcalDayEl.empty();
    this.gcalOwedEl.empty();
    this.today = ymd(new Date());
    this.gcalMonthTitleEl.setText(monthTitle(this.anchor));
    this.gcalTitleEl.setText(dayTitle(this.anchor));

    this.renderMonth();
    this.gcalRenderDay();
    this.gcalRenderOwed();

    body.scrollTop = scroll[0];
    this.gcalPageEl.scrollTop = fresh ? 0 : scroll[1];
    if (focusKey) this.gcalFocus(focusKey);
  }

  private gcalFocus(key: string) {
    Array.from(this.gcalBodyEl?.querySelectorAll<HTMLElement>("[data-gcal-key]") ?? []).find((e) => e.dataset.gcalKey === key)?.focus();
  }

  // Open tasks a meeting still asks for: its own, plus (until it is over) those left from last time.
  private gcalOwed(o: Occurrence, now: Date): { own: number; carried: number } {
    const refs = this.plugin.refs, r = o.rec;
    const tasks = refs.hasTasks(r.id) ? refs.tasksFor(r.id) : [];
    const carried = isPast(o, now) || declined(r) ? 0 : this.gcalLast(r, tasks, [], 8)?.open.length ?? 0;
    return { own: tasks.filter((t) => !t.task.done).length, carried };
  }

  // The month map: one dot per meeting, accent when it still has open tasks, grey otherwise.
  private renderMonth() {
    const range = this.gcalRange(), month = this.anchor.slice(0, 7), now = new Date(), week = weekRange(this.today);
    const dow = new Intl.DateTimeFormat(viewLocale, { weekday: "short" });
    const name = new Intl.DateTimeFormat(viewLocale, { weekday: "short", month: "short", day: "numeric" });
    const head = this.gcalMonthEl.createDiv({ cls: "gcal-month-head", attr: { "aria-hidden": "true" } });
    for (let i = 0; i < 7; i++) head.createSpan({ text: dow.format(parseYmd(addDays(range.from, i))) });

    const grid = this.gcalMonthEl.createDiv("gcal-month-grid");
    for (const c of monthCells(occurrences(this.plugin.events(), range), range)) {
      const marks = c.items
        .map((o) => { const n = this.gcalOwed(o, now); return { allDay: o.allDay, open: !declined(o.rec) && n.own + n.carried > 0 }; })
        .filter((m) => !m.allDay || m.open); // holidays and on-call bars are not meetings to prepare
      const open = marks.filter((m) => m.open).length, picked = c.day === this.anchor, date = parseYmd(c.day);
      const cell = grid.createEl("button", { cls: "gcal-cell", attr: {
        "data-gcal-key": `day|${c.day}`, tabindex: picked ? "0" : "-1", "aria-pressed": String(picked),
        "aria-label": `${name.format(date)}, ${marks.length} ${marks.length === 1 ? "meeting" : "meetings"}, ${open} with open tasks`,
      } });
      if (c.day === this.today) cell.addClass("is-today");
      if (c.day >= week.from && c.day < week.to) cell.addClass("is-week");
      if (c.day.slice(0, 7) !== month) cell.addClass("is-outside");
      cell.createSpan({ cls: "gcal-cell-num", text: String(date.getDate()) });
      const ticks = cell.createSpan({ cls: "gcal-ticks" });
      const { dots, more } = dayDots(marks.map((m) => m.open));
      for (const isOpen of dots) ticks.createSpan(isOpen ? "gcal-tick is-open" : "gcal-tick");
      if (more) ticks.createSpan({ cls: "gcal-tick-more", text: "+" });
      cell.onclick = () => this.gcalPick(c.day);
      cell.onkeydown = (e) => {
        const by = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
        if (!by) return;
        e.preventDefault();
        const to = addDays(c.day, by);
        this.gcalPick(to);
        this.gcalFocus(`day|${to}`);
      };
    }

    const legend = this.gcalMonthEl.createDiv({ cls: "gcal-legend", attr: { "aria-hidden": "true" } });
    for (const [cls, text] of [["gcal-tick is-open", "open tasks"], ["gcal-tick", "nothing owed"]]) {
      const item = legend.createSpan();
      item.createSpan({ cls });
      item.appendText(text);
    }
  }

  private gcalDayItems(): Occurrence[] {
    return occurrences(this.plugin.events(), { from: this.anchor, to: addDays(this.anchor, 1) }).sort(byDayOrder);
  }

  private gcalNowKey(): string {
    const now = new Date(), m = nowMinute(now);
    return this.gcalDayItems().map((o) => `${isPast(o, now) ? 1 : 0}${o.day === ymd(now) && o.startMin <= m ? 1 : 0}`).join("");
  }

  private gcalLeft(endMin: number) { return `Now, ${duration(Math.max(1, endMin - nowMinute(new Date())))} left`; }

  private gcalRenderDay() {
    const el = this.gcalDayEl, now = new Date(), occs = this.gcalDayItems();
    const message = (this.gcalMessageDrawn = this.gcalMessageKey());
    this.gcalNowDrawn = this.gcalNowKey();
    if (message.startsWith("banner")) this.gcalProblem(el.createDiv("gcal-cal-banner"));
    if (message.startsWith("empty")) return this.gcalRenderEmpty(el);
    if (!occs.length) return void el.createEl("p", { cls: "gcal-day-summary", text: "No events." });

    const owed = occs.filter((o) => !declined(o.rec)).map((o) => {
      const n = this.gcalOwed(o, now);
      return { o, owed: n.own + n.carried };
    });
    if (this.selected === undefined) {
      this.selected = autoOpen(owed, now);
      this.gcalAutoPicked = true;
      if (this.gcalRecurringDay()) queueMicrotask(() => this.gcalRequest()); // its "Last time"; not from inside this render
    }
    const open = owed.reduce((sum, x) => sum + x.owed, 0);
    el.createEl("p", { cls: "gcal-day-summary", text: open ? `${open} open ${open === 1 ? "task" : "tasks"}.` : "Nothing to prepare." });

    let busyUntil: number | undefined;
    for (const o of occs) {
      if (!o.allDay && !declined(o.rec)) {
        if (busyUntil !== undefined && o.startMin - busyUntil >= 30) el.createDiv({ cls: "gcal-gap", text: `${duration(o.startMin - busyUntil)} free` });
        busyUntil = Math.max(busyUntil ?? 0, o.endMin);
      }
      this.gcalMeeting(el, o, now);
    }
  }

  // One meeting on the day page: the opened one shows everything, the others their name and how many tasks are done.
  private gcalMeeting(parent: HTMLElement, o: Occurrence, now: Date) {
    const r = o.rec, open = this.isSelected(r), past = isPast(o, now), said = declined(r), m = nowMinute(now);
    const running = !o.allDay && o.day === ymd(now) && o.startMin <= m && m < o.endMin;
    const tasks = this.plugin.refs.hasTasks(r.id) ? this.plugin.refs.tasksFor(r.id) : [];
    const el = parent.createEl("section", { cls: "gcal-mtg" });
    el.style.setProperty("--gcal-c", `var(${calendarColor(r)})`);
    el.toggleClass("is-open", open);
    el.toggleClass("is-past", past);
    el.toggleClass("is-now", running);
    el.toggleClass("is-declined", said);
    el.toggleClass("is-missing", r.remote?.state === "missing");
    el.toggleClass("is-local", !r.remote);

    const time = el.createDiv("gcal-mtg-time");
    if (o.allDay) time.createDiv({ text: "All day" });
    else {
      time.createDiv({ text: clock(o.startMin) });
      time.createDiv({ cls: "gcal-mtg-end", text: clock(o.endMin) });
    }
    const body = el.createDiv("gcal-mtg-body");
    const head = body.createDiv("gcal-mtg-head");
    const button = head.createEl("h3").createEl("button", { cls: "gcal-mtg-title", attr: {
      "aria-expanded": String(open), "data-gcal-key": `mtg|${r.id}`, "aria-label": eventLabel(r, title(r), tasks.length ? taskState(tasks) : "none"),
    } });
    button.createSpan({ cls: "gcal-dot", attr: { "aria-hidden": "true" } });
    button.createSpan({ cls: "gcal-mtg-name", text: title(r) });
    button.onclick = () => this.select(open ? null : r.id);

    const pending = tasks.filter((t) => !t.task.done);
    // Done out of all, read at a glance: on every meeting that has tasks, past or declined too.
    if (tasks.length) {
      const done = tasks.length - pending.length;
      const count = head.createSpan({ cls: "gcal-mtg-count", attr: { role: "img", "aria-label": `${done} of ${tasks.length} tasks done` } });
      count.toggleClass("is-done", !pending.length);
      count.createSpan({ text: `${done}/${tasks.length}` });
      setIcon(count.createSpan("gcal-mtg-count-icon"), "check-circle-2");
    }
    if (!open) {
      const { carried } = this.gcalOwed(o, now);
      const note = [
        said && "declined",
        !r.remote && "local event",
        r.remote?.state === "missing" && "removed from Google Calendar",
        carried && `${carried} open from last time`,
      ].filter(Boolean).join(", ");
      if (note) head.createSpan({ cls: "gcal-mtg-note", text: note });
    }
    if (running) body.createEl("p", { cls: "gcal-now-label", text: this.gcalLeft(o.endMin), attr: { "data-gcal-end": String(o.endMin) } });
    if (open) return this.gcalDetail(body, o);
    if (running) this.gcalJoin(body.createDiv("gcal-detail-actions"), r);
  }

  private gcalRenderOwed() {
    const now = new Date(), week = weekRange(this.today), el = this.gcalOwedEl;
    if (this.gcalMessageDrawn.startsWith("empty")) return; // nothing to say until there are events
    el.createEl("h4", { text: "Still to prepare this week" });
    const seen = new Set<string>();
    const rows = occurrences(this.plugin.events(), { from: this.today, to: week.to })
      .sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : byDayOrder(a, b)))
      .filter((o) => !isPast(o, now) && !declined(o.rec) && !seen.has(o.rec.id) && !!seen.add(o.rec.id))
      .map((o) => { const n = this.gcalOwed(o, now); return { o, count: n.own + n.carried }; })
      .filter((x) => x.count);
    if (!rows.length) return void el.createDiv({ cls: "gcal-detail-empty", text: "Nothing left to prepare this week." });
    const dow = new Intl.DateTimeFormat(viewLocale, { weekday: "short" });
    for (const { o, count } of rows) {
      const row = el.createEl("button", { cls: "gcal-owed-row", attr: { "data-gcal-key": `owed|${o.rec.id}` } });
      row.createSpan({ cls: "gcal-owed-when", text: `${dow.format(parseYmd(o.day))} ${o.allDay ? "" : clock(o.startMin)}`.trim() });
      row.createSpan({ cls: "gcal-owed-name", text: title(o.rec) });
      row.createSpan({ cls: "gcal-owed-count", text: String(count), attr: { "aria-label": `${count} open` } });
      row.onclick = () => {
        this.gcalPick(o.day, o.rec.id);
        this.gcalFocus(`mtg|${o.rec.id}`); // stacked layout: the page is above this list
      };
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

  private select(id: string | null) {
    this.selected = id;
    this.gcalAutoPicked = false;
    if (this.gcalRecurringDay()) this.gcalRequest();
    this.render();
  }

  // Start day of the selected record, when it is a recurring meeting.
  private gcalRecurringDay(): string | undefined {
    const rec = this.selectedRecord();
    if (!rec?.remote?.recurring_event_id) return;
    const s = rec.start as GTime | undefined;
    const start = new Date(s?.dateTime ?? `${s?.date}T00:00`);
    return Number.isNaN(start.getTime()) ? undefined : ymd(start);
  }

  // Asks for what the view shows, plus the selected meeting's look-back (see lookBackRange).
  private gcalRequest() {
    this.plugin.ensureLoaded(lookBackRange(this.gcalRange(), this.gcalRecurringDay()));
  }

  private gcalJoin(bar: HTMLElement, r: EventRecord) {
    for (const { url, label } of joinLinks(r))
      bar.createEl("button", { cls: "mod-cta", text: label, attr: { title: url } }).onclick = () => window.open(url, "_blank", "noopener,noreferrer");
  }

  private gcalDetail(el: HTMLElement, o: Occurrence) {
    const r = o.rec, said = declined(r);
    const fields = el.createEl("dl", { cls: "gcal-detail-fields" });
    const row = (k: string, v: string) => {
      if (!v) return;
      fields.createEl("dt", { text: k });
      fields.createEl("dd", { text: v });
    };
    const place = typeof r.location === "string" ? r.location.trim() : "";
    row("When", o.allDay || o.continuesBefore || o.continuesAfter ? whenText(r) : ""); // otherwise the times beside the title say it
    row("Location", joinLinks(r).some((j) => j.url === place) ? "" : place); // a bare meeting link is already a Join button
    row("Response", said ? "Declined" : ""); // on a shared calendar `self` is its owner, so not "Your"
    row("Status", !r.remote ? "Local event" : r.remote.state === "missing" ? "Removed from Google Calendar" : "");

    const bar = el.createDiv("gcal-detail-actions");
    this.gcalJoin(bar, r);
    const note = bar.createEl("button", { text: this.plugin.gcalMeetingNotePath(r.id) ? "Open meeting note" : "Create meeting note", attr: { "data-gcal-key": "meeting-note" } });
    note.onclick = async () => {
      note.disabled = true; // a second click would create a second note
      await this.plugin.gcalOpenMeetingNote(r);
      note.disabled = false;
    };

    el.createEl("h4", { text: "Tasks" });
    const tasks = this.plugin.refs.tasksFor(r.id);
    if (tasks.length) this.gcalTaskList(el, tasks);
    else el.createDiv({ cls: "gcal-detail-empty", text: "No tasks reference this event." });

    el.createEl("h4", { text: "Notes" });
    const refs = this.gcalNoteRefs(r.id, tasks);
    if (refs.length) this.gcalNoteList(el, refs);
    else el.createDiv({ cls: "gcal-detail-empty", text: "No notes reference this event." });

    const last = this.gcalLast(r, tasks, refs);
    if (last) {
      el.createEl("h4", { text: "Last time" });
      el.createDiv({ cls: "gcal-detail-empty", text: whenText(last.prev) });
      if (last.open.length) this.gcalTaskList(el, last.open);
      if (last.notes.length) this.gcalNoteList(el, last.notes);
    }

    const desc = r.description;
    if (typeof desc === "string" && desc.trim()) {
      const d = el.createDiv("gcal-detail-desc");
      if (descriptionKind(desc) === "html") d.appendChild(descriptionDom(desc));
      else for (const line of textToLines(desc)) line ? d.createDiv({ text: line }) : d.createEl("br");
    }

    const meta = el.createEl("dl", { cls: "gcal-detail-fields" });
    for (const [k, v] of [["Creator", person(r.creator)], ["Organizer", person(r.organizer)]]) {
      if (!v) continue;
      meta.createEl("dt", { text: k });
      meta.createEl("dd", { text: v });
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
  }

  // an inline reference on a line already listed as a task of this event is not repeated; property-only rows stay
  private gcalNoteRefs(id: string, tasks: { path: string; task: TaskRef }[]): { path: string; line?: number }[] {
    const taskLines = new Set(tasks.map(({ path, task }) => `${task.line}|${path}`));
    return this.plugin.refs.refsFor(id).filter((x) => x.line === undefined || !taskLines.has(`${x.line}|${x.path}`));
  }

  // Recurring meetings: the latest earlier occurrence that left something behind, with its open tasks and notes.
  // Rows already listed for this occurrence are not repeated.
  private gcalLast(rec: EventRecord, tasks: Task[], refs: NoteRef[], depth = Infinity): { prev: EventRecord; open: Task[]; notes: NoteRef[] } | undefined {
    if (!rec.remote?.recurring_event_id) return;
    const lines = new Set(tasks.map(({ path, task }) => `${task.line}|${path}`));
    const noted = new Set(refs.map((x) => `${x.line ?? ""}|${x.path}`));
    // ponytail: the month map looks only `depth` occurrences back (it asks for every meeting in the month)
    for (const prev of earlierOccurrences(this.plugin.events(), rec).slice(0, depth)) {
      const all = this.plugin.refs.tasksFor(prev.id);
      const open = all.filter(({ path, task }) => !task.done && !lines.has(`${task.line}|${path}`));
      const notes = this.gcalNoteRefs(prev.id, all).filter((x) => !noted.has(`${x.line ?? ""}|${x.path}`));
      if (open.length || notes.length) return { prev, open, notes };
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
