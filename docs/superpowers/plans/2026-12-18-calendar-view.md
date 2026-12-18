# Calendar view (week + month) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task.

**Goal:** Replace the agenda list with Google-Calendar-style week and month views, a slim detail panel, lazy range fetching and a 5-minute poll.

**Architecture:** Pure modules (`range.ts`, `layout.ts`, `format.ts`) hold all date, layout and formatting logic and are unit-tested with `bun test`; Obsidian-bound code (`calendar.ts` ItemView, `main.ts` wiring, `styles.css`) is checked by `bunx tsc --noEmit` + `bun run build`. The fetch path reuses the existing guarded `sync()`, `fetchAll`, `syncText` and `reconcile` unchanged apart from taking a window argument.

**Tech Stack:** TypeScript, esbuild, bun test, Obsidian API (`ItemView`, `sanitizeHTMLToDom`), existing deps only.

**Spec:** `docs/superpowers/specs/2026-12-18-calendar-view-design.md` (binding for this plan) and `docs/superpowers/specs/2026-12-18-gcal-events-obsidian-design.md` (unchanged parts stay binding).

## Global Constraints

- Pure modules never import `obsidian`. No new runtime dependencies.
- Colours: ONLY Obsidian CSS variables in `styles.css` (`--background-primary/secondary`, `--background-modifier-*`, `--text-normal/muted/faint/on-accent`, `--interactive-accent`, `--color-red/orange/yellow/green/cyan/blue/purple/pink`, `--divider-color`, `--radius-*`, `--size-*`, `--font-*`). No hex/rgb literals except inside `color-mix()` arguments that use variables. Light and dark themes must both work.
- Untrusted text (titles, names, emails, calendar ids) is inserted with `createEl({text})`/`setText`/`textContent` only. The ONLY HTML insertion is the description, via `sanitizeHTMLToDom`.
- Weeks start Monday. Local dates are `YYYY-MM-DD` strings; ranges are `{from, to}` with `to` exclusive. Times render in the machine's local zone.
- Detail panel shows exactly: title, When, Creator, Organizer, description, Copy ID, Open in Google Calendar (only for `https://` links), a "Tasks" block, and notes that reference the event. No reminders/status/transparency/eventType/raw JSON.
- Remove all Rescheduled / possible-duplicate UI. Do not remove `reschedules` recording or `possibleDuplicates` from reconcile.
- Cancelled events (`remote.state === "cancelled"`) are not drawn. `missing` events are drawn faded. Local events (`remote === null`) use the green palette colour and a dashed outline.
- The store write path, token handling, `validYamlPath`, `ensureFile` and all reconcile semantics are unchanged.
- Commits: conventional messages ending with the line `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>` (implementers on opus write `Claude Opus 5.5`).

## Review Focus

1. Navigating across a DST change: week/month grids and day buckets stay 7 / 35–42 days with no skipped or doubled day (Task 1, 2).
2. Events that cross local midnight, end exactly at midnight, or have zero/negative duration render in sane columns, not NaN or negative heights (Task 2).
3. All-day event with exclusive end: covers `start..end-1` only; one-day all-day is one day (Task 2).
4. Description that is plain text with `<` characters, or HTML with `<script>`, `onclick`, `javascript:` links: nothing executes; plain text keeps line breaks (Task 2 detection helper, Task 4 rendering).
5. A checkbox line with a ref AFTER a fenced code block reports the right line number; the same ref in prose is a note reference but not a task (Task 4).
6. Rapid navigation (clicking › five times) triggers coalesced fetches, never overlapping syncs, never a lost final range (Task 3).

---

### Task 1: Ranges and grids (pure)

**Files:**
- Create: `src/range.ts`, `test/range.test.ts`

**Interfaces — Produces** (exact names; Tasks 2–4 consume them):
```ts
export type Range = { from: string; to: string };          // local dates YYYY-MM-DD, `to` exclusive
export const ymd = (d: Date): string;                       // local-date string of d
export const parseYmd = (s: string): Date;                  // local midnight of s (throws RangeError on junk)
export const addDays = (s: string, n: number): string;      // DST-safe (calendar arithmetic, not +86400000)
export const weekStart = (s: string): string;               // Monday on/before s
export const weekRange = (anchor: string): Range;           // 7 days from weekStart(anchor)
export const monthGrid = (anchor: string): Range;           // from weekStart(first of anchor's month) to the end of the week containing the month's last day (35 or 42 days)
export const withMargin = (r: Range, days?: number): Range; // default 14 days each side
export const mergeRanges = (rs: Range[]): Range[];          // sorted, touching/overlapping merged, empty ranges dropped
export const missingParts = (loaded: Range[], need: Range): Range[]; // parts of `need` not covered by `loaded`
export const rangeInstants = (r: Range): { timeMin: string; timeMax: string }; // local midnight of from / to as ISO UTC strings
```
`addDays` must use `new Date(y, m, d + n)` style calendar arithmetic so a DST day does not skip or repeat a date.

- [ ] **Step 1: Write failing tests** in `test/range.test.ts`, with these exact cases:
  - `weekStart("2026-12-18") === "2026-12-14"` (Fri → Mon); `weekStart("2026-12-14") === "2026-12-14"`; `weekStart("2026-12-20") === "2026-12-14"` (Sun belongs to the previous Monday).
  - `weekRange("2026-12-18")` equals `{from:"2026-12-14", to:"2026-12-21"}`.
  - `monthGrid("2026-12-18")` equals `{from:"2026-11-30", to:"2027-01-04"}` (35 days, matches the user's Dec 2026 screenshot: Mon Nov 30 … Sun Jan 3). Feb 2027 starts on a Monday and has 28 days, so `monthGrid("2027-02-15")` equals `{from:"2027-02-01", to:"2027-03-01"}`. A 6-row month: `monthGrid("2026-08-10")` equals `{from:"2026-07-27", to:"2026-09-07"}` (42 days).
  - `addDays` across DST: `addDays("2027-03-27", 1) === "2027-03-28"` and `addDays("2027-03-28", 1) === "2027-03-29"`, same for `"2026-10-24"`/`"2026-10-25"`/`"2026-10-26"`; negative n works; run these with the process zone as is AND assert a loop: for 400 consecutive days from `2026-01-01`, each `addDays(prev,1)` is strictly greater (string compare) and `weekStart` of every day is a Monday (`parseYmd(...).getDay() === 1`).
  - `withMargin({from:"2026-12-14", to:"2026-12-21"}) ` equals `{from:"2026-11-30", to:"2027-01-04"}` (±14).
  - `mergeRanges`: overlapping, touching (`to === next.from`) and unsorted input merge; empty/inverted ranges (`from >= to`) are dropped; input not mutated.
  - `missingParts`: need fully inside loaded → `[]`; need fully outside → `[need]`; need straddling one loaded interval → one part; need spanning a hole between two loaded intervals → exactly the hole; need larger than loaded on both sides → two parts.
  - `rangeInstants` returns ISO strings with `new Date(timeMin) < new Date(timeMax)` and `new Date(timeMin).getTime() === parseYmd(from).getTime()`.
  - `parseYmd("junk")` throws RangeError.
- [ ] **Step 2: Run** `bun test test/range.test.ts`; expect FAIL (module not found).
- [ ] **Step 3: Implement** `src/range.ts` per the Interfaces block (calendar arithmetic, no libraries).
- [ ] **Step 4: Run** the focused test, then `bun test`, `bunx tsc --noEmit`; expect all pass, tsc clean.
- [ ] **Step 5: Commit** `feat: week/month ranges and gap math`.

---

### Task 2: Layout and formatting (pure)

**Files:**
- Create: `src/layout.ts`, `src/format.ts`, `test/layout.test.ts`, `test/format.test.ts`
- Read: `src/schema.ts` (types `EventRecord`, `GTime`, `instant`, `displayTitle`), `src/range.ts`

**Interfaces — Consumes:** Task 1 (`Range`, `ymd`, `parseYmd`, `addDays`). **Produces:**
```ts
// layout.ts
export type Occurrence = { rec: EventRecord; day: string; allDay: boolean;
  startMin: number; endMin: number;          // minutes from 00:00 of `day` (timed); 0..1440, endMin > startMin
  continuesBefore: boolean; continuesAfter: boolean };
export type Placed = Occurrence & { col: number; cols: number };   // column index / column count in its overlap cluster
export function occurrences(events: EventRecord[], r: Range): Occurrence[]
// one Occurrence per (event, local day) it covers inside r; skips cancelled (remote.state==="cancelled") and events with no usable start;
// timed events are split at local midnight; all-day covers start.date .. end.date-1 (exclusive end; missing end = one day);
// zero/negative duration timed events get a minimum of 30 minutes; endMin clamped to 1440.
export function packDay(occs: Occurrence[]): Placed[]
// timed occurrences of ONE day → side-by-side columns (greedy by startMin, cluster = transitively overlapping); all-day excluded.
export function monthCells(occs: Occurrence[], r: Range, maxPerCell: number): { day: string; items: Occurrence[]; more: number }[]
// one cell per day in r; all-day first, then timed by startMin; items capped at maxPerCell, `more` = hidden count.
export function weekAllDay(occs: Occurrence[], week: Range): { rec: EventRecord; startCol: number; span: number; continuesBefore: boolean; continuesAfter: boolean; row: number }[]
// all-day events as bars across the 7 columns (0-based startCol, span ≥1), stacked into rows (first-fit).
export const calendarColor = (rec: EventRecord): string  // CSS variable name, e.g. "--color-blue": local (remote===null) → "--color-green"; else hash(remote.calendar_id) over ["--color-blue","--color-red","--color-orange","--color-yellow","--color-green","--color-cyan","--color-purple","--color-pink"], skipping nothing; stable for the same id.
// format.ts
export function person(p: unknown): string       // {displayName?, email?, self?} → "Name <email>" | "email" | "Name" | "" ; tolerates non-objects/strings; never JSON
export function descriptionKind(s: string): "html" | "text"   // "html" iff it contains something that looks like a tag: /<\/?[a-z][a-z0-9-]*(\s[^<>]*)?\/?>/i
export function textToLines(s: string): string[]  // split on /\r?\n/
export function whenText(rec: EventRecord): string // all-day: "Fri, Jan 8" / "Thu, Jan 7 – Mon, Jan 11" (last day = exclusive end − 1 day); timed: "Fri, Dec 18, 10:00 – 11:30" (local zone); different days: "Fri, Dec 18, 22:00 – Sat, Dec 19, 01:00"; junk → "(no time)"
```

- [ ] **Step 1: Write failing tests** (all with explicit local-time constructors so they hold in any process time zone — build ISO strings from `new Date(y, m, d, h, mi).toISOString()`):
  - occurrences: timed 10:00–11:30 → one Occurrence, `startMin 600`, `endMin 690`, day correct; event 23:00→01:00 next day → two Occurrences (`endMin 1440` on day 1 with `continuesAfter`, `startMin 0` on day 2 with `continuesBefore`); event ending exactly 00:00 next day → one occurrence ending 1440, none on the next day; zero-duration and negative-duration timed events → 30 min; all-day `date 2027-01-07`, exclusive end `2027-01-12` → occurrences on Jan 7..11 only (5), all `allDay`; one-day all-day (end = start+1) → 1; all-day with missing end → 1; events outside `r` produce nothing; cancelled skipped; `missing` kept; record with no `start` skipped; junk `dateTime` skipped (no throw).
  - packDay: two overlapping events → `cols 2`, columns 0 and 1; a chain A–B overlap, B–C overlap, A–C not → one cluster of `cols` ≥ 2 and each event has distinct column within its overlaps; non-overlapping events → `cols 1` each; back-to-back (end == next start) → not overlapping; order stable for equal starts (by `rec.id`).
  - monthCells: cell count equals the range length; all-day before timed; cap + `more` count (maxPerCell 2 with 4 items → 2 items, `more 2`); an empty day has `items []`, `more 0`.
  - weekAllDay: 5-day event Thu–Mon within week Mon..Sun → `startCol 3`, `span 4` (clipped at Sunday) with `continuesAfter true`; two overlapping all-day events → different `row`; non-overlapping share row 0.
  - calendarColor: same calendar → same var; local → `--color-green`; result always one of the 8 names; a record with `remote.calendar_id` undefined does not throw.
  - format: `person({email:"a@b.c", displayName:"A B"}) === "A B <a@b.c>"`; email only → `"a@b.c"`; displayName only → `"A B"`; `person(undefined)`/`null`/`42`/`[]` → `""`; `person("x@y.z")` → `"x@y.z"`; `person({self:true,email:"e"})` → `"e"` (no JSON ever: assert result never contains `{` or `"email"`). `descriptionKind("plain <3 love")` → `"text"` ("<3" is not a tag); `descriptionKind("a<br>b")` and `"<p>x</p>"` and `'<a href="x">y</a>'` → `"html"`; `textToLines("a\r\nb\nc")` → `["a","b","c"]`. `whenText` cases for all-day multi-day (user's example: start `2027-01-07`, end `2027-01-12` → contains both "Jan 7" and "Jan 11" and not "Jan 12"), timed same day, timed across days, junk.
- [ ] **Step 2: Run** `bun test test/layout.test.ts test/format.test.ts`; expect FAIL.
- [ ] **Step 3: Implement** both modules per the Interfaces block. `occurrences` buckets by LOCAL day using `ymd`/`parseYmd`/`addDays` from Task 1 (never `+86400000`); format with `Intl.DateTimeFormat`/`toLocale*` with an explicit locale-independent shape where tests need determinism (tests assert via substrings that hold in en-US; if you need a fixed locale for determinism, accept it as an optional parameter defaulting to `undefined` and pass `"en-US"` in tests).
- [ ] **Step 4: Run** the focused tests, then `bun test`, `bunx tsc --noEmit`.
- [ ] **Step 5: Commit** `feat: calendar layout and formatting helpers`.

---

### Task 3: Range-driven sync, lazy loading, 5-minute poll

**Files:**
- Modify: `src/main.ts`, `src/settings.ts`, `src/sync.ts` (add pure helpers only), `test/sync.test.ts`
- Read: `src/range.ts`

**Interfaces — Consumes:** Task 1. **Produces** (used by Task 4):
```ts
// main.ts (GcalEventsPlugin)
loaded: Range[]                                   // merged ranges already fetched this session
ensureLoaded(visible: Range): void                // needed = withMargin(visible); fetches only missingParts(loaded, needed); coalesced; fire-and-forget
onLoadedChange?: () => void                       // optional callback the view sets; called after each successful range sync
// sync.ts (pure)
export function windowForRange(r: Range): { timeMin: string; timeMax: string }   // = rangeInstants
// settings: Settings loses pastDays/futureDays; syncIntervalMinutes default becomes 5
```
`sync({ silent, range })` gains an optional `range: Range`; when given, the window is `rangeInstants(range)`, otherwise `rangeInstants({from: today−14d, to: today+15d})`. A successful run adds its range to `loaded` (merge). The 5-minute interval (`scheduleSync`, unchanged mechanism) now calls `syncLoaded()`: for each range in `loaded` run `sync({silent:true, range})` sequentially; if `loaded` is empty, one default-window silent sync. Startup sync (unchanged gating) calls `ensureLoaded(weekRange(today))`.

- [ ] **Step 1: Write failing tests** (pure only, in `test/sync.test.ts`): `windowForRange({from:"2026-12-14",to:"2026-12-21"})` returns instants whose `timeMin`/`timeMax` are `new Date(2026,11,14).toISOString()`/`new Date(2026,11,21).toISOString()`; a pure coalescing helper `planFetch(loaded: Range[], needed: Range): Range[]` (= `missingParts`, re-exported from sync.ts or tested via range) — do NOT invent extra pure code beyond what the glue needs.
- [ ] **Step 2: Run** focused test, expect FAIL for `windowForRange`.
- [ ] **Step 3: Implement.** Details the implementer must follow:
  - `ensureLoaded` coalescing: keep `pending?: Range` (latest needed range) and a `running` flag. If a sync is running (`this.syncing` or an ensure loop), store the newest needed range in `pending` and return. The loop: take `needed`, compute `missingParts(this.loaded, needed)`, for each gap run `await this.sync({silent:true, range: gap})` (a gap that fails to sync is not added to `loaded`; stop the loop on failure so a broken login does not spam — the sync itself already shows its Notice), then if `pending` was set meanwhile, repeat with it. Never overlap syncs: reuse the existing `syncing` guard; if `sync` returns because it was already running, re-queue the needed range once and stop (it will be retried on the next navigation or poll).
  - `loaded` is session state (not persisted). It is reset when `yamlPath` or `calendarIds` settings change (the settings tab already calls hooks on change; add `this.plugin.loaded = []` there and trigger `ensureLoaded` for the view's current range via a plugin method the view registers, or simply leave it to the next navigation — pick the smaller change and say which).
  - After a successful sync, `sync()` already calls `loadStore()`; also call `this.onLoadedChange?.()` so the open view can re-render after `loaded` changes (the view re-renders on store change already; call it only if cheap).
  - Remove `pastDays`/`futureDays` from `Settings`, `defaultSettings()`, the settings tab rows, and the README settings table (a short note: "visible range ± 2 weeks"); `loadData()` merge must ignore the old keys without error. `windowFor` and its tests are deleted if unused; grep before deleting.
  - README: update the "Sync" and settings sections and the default interval (5). Keep README claims accurate to the code.
  - Keep the Notices, silent semantics and token handling exactly as they are.
- [ ] **Step 4: Run** `bun test` (all), `bunx tsc --noEmit`, `bun run build`.
- [ ] **Step 5: Commit** `feat: fetch by visible range, lazy loading and 5-minute poll`.

---

### Task 4: Event-linked tasks (pure parse + index)

**Files:**
- Modify: `src/refs.ts`, `src/main.ts` (only the two `setNote` call sites), `test/refs.test.ts`

**Interfaces — Produces** (used by Task 5):
```ts
// refs.ts
export type TaskRef = { id: string; line: number; text: string; done: boolean };   // line is 0-based in the note text
export function parseTaskRefs(text: string, noteIds: string[] = []): TaskRef[]
// A task line = a Markdown list item with a checkbox: /^\s*(?:[-*+]|\d+[.)])\s+\[( |x|X)\]\s+(.*)$/. Its event ids are (1) every `[event:: evt-xxxxxxxx]` inline ref on the line (same ID rules as parseInlineRefs) UNION (2) `noteIds` — the events the WHOLE NOTE is connected to through its `event`/`events` properties (passed in by the caller from `frontmatterRefs`): when a note is connected to an event via properties, EVERY checkbox line in the note is a task of that event, with or without an inline ref. One TaskRef PER distinct (line, id); duplicates (inline id equal to a note id) collapse. A checkbox line with no inline refs and empty `noteIds` produces nothing. `text` = the item text with the `[event:: …]` markers removed and whitespace collapsed/trimmed. `done` = checkbox is x/X. Lines inside fenced code and inline-code spans are ignored (same rules as parseInlineRefs). CRLF tolerated. Line numbers refer to the ORIGINAL text, so `stripCode` must keep one output entry per input line (push "" for dropped fence lines instead of skipping) — existing ref tests must stay green.
// RefIndex additions
setNote(path: string, ids: string[], tasks?: TaskRef[]): void   // tasks default []
tasksFor(canonicalId: string): { path: string; task: TaskRef }[]   // resolves each task's id through the resolver like notesFor does; stable order by path then line
hasTasks(canonicalId: string): boolean
// removeNote / renameNote move/remove the note's tasks together with its ids.
```
**Wiring:** both `setNote` call sites in `main.ts` (the `metadataCache.on("changed")` handler and the startup `indexNotes`) compute `const fm = frontmatterRefs(<that site's frontmatter>)` once, and pass `parseTaskRefs(text, fm)` as the third argument (the ids list already passed as the second argument stays `[...new Set([...fm, ...parseInlineRefs(text)])]`). Nothing else in main.ts changes.

- [ ] **Step 1: Write failing tests** in `test/refs.test.ts`: (a) `- [ ] call vendor [event:: evt-aaaaaaaa]` → one TaskRef `{id:"evt-aaaaaaaa", line:0, text:"call vendor", done:false}`; `- [x] done [event:: evt-aaaaaaaa]` → `done:true`; `* [X]` and `1. [ ]` and `1) [ ]` forms parse; indented (nested) items parse; (b) a plain bullet without a checkbox, and a checkbox line without a ref, produce nothing; a plain paragraph line with a ref produces nothing here (still an inline ref for notes); (c) two refs on one task line → two TaskRefs, text without either marker; (d) refs inside a fenced block and inside inline code produce nothing, AND a task AFTER a fenced block reports the correct original `line` number (e.g. fence occupying lines 1–3, task on line 4 → `line:4`); CRLF text gives the same lines; (e) `[event:: evt-bad]` (invalid id) ignored; (e2) NOTE-LEVEL: `parseTaskRefs(text, ["evt-aaaaaaaa"])` on a note with three checkbox lines (none with inline refs) and one plain bullet → three TaskRefs, all id `evt-aaaaaaaa`, lines correct, `done` per box; a checkbox line carrying an inline ref to `evt-bbbbbbbb` in that same note yields two TaskRefs (A and B) for that line; an inline ref equal to the note id yields ONE TaskRef; two note ids → each checkbox line yields two TaskRefs; checkboxes inside a fenced block are not tasks even when `noteIds` is non-empty; empty `noteIds` and no inline refs → nothing; (f) RefIndex: `setNote("a.md", ["evt-aaaaaaaa"], [task])` → `tasksFor("evt-aaaaaaaa")` returns `[{path:"a.md", task}]`; a task whose id is an alias resolves to the canonical id via the resolver; `hasTasks` true/false; `removeNote` removes its tasks; `renameNote` moves them to the new path; ordering by path then line across two notes; `setNote` called again for the same path REPLACES that note's tasks.
- [ ] **Step 2: Run** `bun test test/refs.test.ts`; expect the new tests FAIL.
- [ ] **Step 3: Implement** per Interfaces. Keep `parseInlineRefs`/`frontmatterRefs` behaviour unchanged.
- [ ] **Step 4: Run** focused test, `bun test`, `bunx tsc --noEmit`, `bun run build`.
- [ ] **Step 5: Commit** `feat: index checkbox tasks that reference events`.

---

### Task 5: Calendar view (week + month), detail panel, styles

**Files:**
- Create: `src/calendar.ts`
- Delete: `src/agenda.ts` (move anything still needed; `possibleDuplicates` stays exported from reconcile)
- Modify: `src/main.ts` (register `CALENDAR_VIEW`, keep command id `gcal-events:open-agenda` but label it "Open calendar", ribbon label "Open calendar", the metadata-changed/vault refresh hooks now call the new view's `render()`/`refreshDetail()`), `styles.css` (replace the agenda classes), `README.md` (commands/view description)
- Read: `src/range.ts`, `src/layout.ts`, `src/format.ts`, `src/schema.ts`, existing `src/agenda.ts` (detail pane code to reuse: backlinks, Copy ID, Open in Google Calendar)

**Interfaces — Consumes:** Tasks 1–4 (`weekRange`, `monthGrid`, `addDays`, `ymd`; `occurrences`, `packDay`, `monthCells`, `weekAllDay`, `calendarColor`, `person`, `descriptionKind`, `textToLines`, `whenText`; `plugin.ensureLoaded`, `plugin.events()`, `plugin.refs.notesFor`, `plugin.refs.tasksFor`, `plugin.refs.hasTasks`, `plugin.onLoadedChange`).
**Produces:** `export const CALENDAR_VIEW = "gcal-events-calendar"`, `class CalendarView extends ItemView` with `render()` and `refreshDetail()` (same public contract the main.ts hooks already use).

View contract:
- **Toolbar:** `Today` button, `‹` `›` icon buttons (step one week in week view, one month in month view), the title (week: "December 14 – 20, 2026" / month: "December 2026", localized), a Week/Month `select`. State kept in the view: `mode`, `anchor` (a `YYYY-MM-DD`). Every navigation calls `plugin.ensureLoaded(visibleRange)` (week → `weekRange(anchor)`, month → `monthGrid(anchor)`), then re-renders from the store. `onOpen` also calls it. Persist mode/anchor in `getState/setState` is NOT required.
- **Week view:** header row with weekday name and day number (today = accent-filled circle with `--text-on-accent`); an all-day section from `weekAllDay` (bars across columns, stacked rows); a scrolling time grid with hour labels in a left gutter (24 rows, `--divider-color` lines), 7 day columns, timed events absolutely positioned from `packDay` (`top = startMin/1440*100%`, `height = (endMin-startMin)/1440*100%`, width/left from `col/cols`; the grid body has a fixed pixel height per hour via a CSS variable `--gcal-hour: 48px`), a red now-line (`--color-red`, dot at the left) in today's column when today is visible, updated every 60 s while the view is open (register the interval so it is cleared on close). On first render scroll so the earliest timed event of the week (or 07:00) is near the top. Event block shows title (bold) and time range; truncates with ellipsis; clickable.
- **Month view:** weekday header; rows of day cells from `monthCells(occurrences(events, monthGrid), grid, 3)`: day number top-left (today = accent circle; first of a month shows "1 Dec"/"1 Jan"; days outside the anchor month are muted), all-day events as filled bars (event colour background, `--text-on-accent`-style contrast text), timed events as `dot + time + title` chips; `+N more` link switches the view to week mode on that day. Past events are faded.
- **Colours / look:** event colour from `calendarColor(rec)` used as `var(<name>)`; all-day and timed blocks in week view use a translucent fill via `color-mix(in srgb, var(<name>) 20%, var(--background-primary))` with a solid left border in the colour, titles in `--text-normal`; month all-day bars use the solid colour. Past events: `opacity: 0.55`. `missing` events: faded + dashed border. Local events: dashed outline. Selected event: `--interactive-accent` outline. Use `--radius-s/m`, `--size-4-*` spacing, `--font-ui-*` sizes, `--background-secondary` for the toolbar and gutter, `--divider-color` for grid lines. Add `:focus-visible` rings and make events keyboard-activatable (`tabindex=0`, Enter/Space opens detail). Respect `prefers-reduced-motion` (no animations are required).
- **Detail panel** (docked right inside the view, closable with a ✕; below the grid when the view is narrow via a CSS container/media query): title (`h3`), "When" (`whenText`), "Creator" (`person(rec.creator)`; hide the row when empty), "Organizer" (`person(rec.organizer)`; hide when empty), description (if present): `descriptionKind==="html"` → `el.appendChild(sanitizeHTMLToDom(desc))`, then post-process: every `<a>` gets `target="_blank"`, `rel="noopener noreferrer"`, and any `href` not starting with `https://`, `http://` or `mailto:` is removed; otherwise render each `textToLines` line via `createDiv({text})`/`createEl("br")` inside a `white-space: normal` container; buttons "Open in Google Calendar" (only `https://` `remote.html_link`) and "Copy ID" (`navigator.clipboard.writeText(rec.id)`, Notice `Copied <id>`); "Notes" section listing `plugin.refs.notesFor(rec.id)` as links that call `app.workspace.openLinkText(path, "", false)`, with "No notes reference this event." when none. Nothing else from the event body is shown.
- **Tasks block** (between the buttons and "Notes"): heading "Tasks"; one row per `plugin.refs.tasksFor(rec.id)` entry showing a read-only checkbox glyph (checked = done, done text struck through with `--text-faint`), the task text, and the note path in muted small text; clicking a row opens the note at that line: `const f = app.vault.getAbstractFileByPath(path); if (f instanceof TFile) await app.workspace.getLeaf(false).openFile(f, { eState: { line: task.line } })`. Show "No tasks reference this event." when empty. Task text is inserted with `createSpan({text})` (untrusted).
- **Task marker in the grid:** every event for which `plugin.refs.hasTasks(rec.id)` is true gets a small check-circle icon (use Obsidian's `setIcon(el, "check-circle-2")`; fall back to `"circle-check"` is NOT needed) at the right of the title in week blocks, month chips and month all-day bars, with `aria-label="Has tasks"`; open tasks vs all-done: icon uses `--text-muted` normally and `--color-green` when every linked task is done (compute from `tasksFor`). Re-render the grid when the ref index changes (the existing metadata hooks call `render()`).
- **Empty/edge states:** no events in the range → grid still draws, no error; an event with a missing title shows "(no title)" (use `displayTitle`).
- Delete the old filters (calendar/origin/rescheduled/duplicates), markers and the reschedule history display.

- [ ] **Step 1:** Implement `src/calendar.ts` and wire `main.ts` (register view type, command, ribbon, refresh hooks; set `plugin.onLoadedChange = () => view.render()` for open views and clear it on close).
- [ ] **Step 2:** Replace the agenda CSS in `styles.css` with the calendar styles per the look contract above (theme variables only — run `grep -nE '#[0-9a-fA-F]{3,8}\b|rgba?\(' styles.css` and expect no match).
- [ ] **Step 3:** Update README (view description, commands, remove reschedule/duplicate UI claims, screenshots not required).
- [ ] **Step 4:** Delete `src/agenda.ts`; `bunx tsc --noEmit`, `bun test`, `bun run build`.
- [ ] **Step 5:** The environment has no Obsidian: do NOT claim visual verification. Add a short list of manual visual checks to the report.
- [ ] **Step 6: Commit** `feat: week and month calendar view with detail panel`.

---

### Task 6: Version and release notes

**Files:** Modify `manifest.json`, `package.json`, `versions.json`, `README.md`

- [ ] **Step 1:** Bump to `0.2.0` in `manifest.json` and `package.json`; add `"0.2.0": "<manifest minAppVersion>"` to `versions.json`; add a short "Changes in 0.2.0" section to the README (calendar views, range-based fetching, 5-minute default poll, removed settings `pastDays`/`futureDays`, removed reschedule/duplicate UI).
- [ ] **Step 2:** `bun test && bun run build`; expect pass.
- [ ] **Step 3: Commit** `chore: release 0.2.0`. (Tagging and pushing are done by the controller, not the implementer.)
