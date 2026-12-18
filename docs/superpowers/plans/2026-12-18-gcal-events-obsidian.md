# gcal-events Obsidian Plugin Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An Obsidian desktop plugin that syncs Google Calendar read-only into one YAML file, lets notes cite events by ID, and traces events back to the notes that cite them.

**Architecture:** Pure, Obsidian-free core modules (`schema`, `reconcile`, `store`, `refs`, `gcal`, `sync`'s text transform) tested with `bun test` against real API shapes. A thin Obsidian layer (`main`, `settings`, `modals`, `agenda`) wires them to the vault. Sync runs inside the plugin: `gcloud` ADC token via `execFile`, then `requestUrl`.

**Tech Stack:** TypeScript, esbuild, bun (`bun test`), Obsidian API ≥ 1.4.0, one runtime dependency: `yaml`.

**Spec:** `docs/superpowers/specs/2026-12-18-gcal-events-obsidian-design.md` (read it first; this plan does not repeat its rationale).

## Global Constraints

- Plugin id `gcal-events`; `isDesktopOnly: true`; `minAppVersion: "1.4.0"`.
- Only runtime dependency: `yaml`. Modules under `src/` other than `main.ts`, `settings.ts`, `modals.ts`, `agenda.ts` must not import `obsidian`.
- OAuth scope is `calendar.readonly`; the plugin never writes to Google.
- The token lives in one local variable per sync run. It is never logged, stored, put in an error message, a note, or the YAML.
- Event ID format `evt-` + 8 chars from `[a-z2-7]`. Inline ref regex: `\[event::\s*(evt-[a-z2-7]{8})\s*\]`. Frontmatter keys `event` / `events` (string or list).
- YAML default path `Calendar/events.yaml`, top-level `version: 1`, `events: [...]`, sorted by start instant then `id`.
- Event body = Google Event resource verbatim with Google's field names. Housekeeping moves to `remote`: `kind` (dropped), `id`, `etag`, `iCalUID`, `htmlLink`, `sequence`, `created`, `updated`, `recurringEventId`, `originalStartTime`. Envelope keys are snake_case: `id`, `ids`, `tags`, `notes`, `reschedules`, `remote`.
- Fetch params: `singleEvents=true&showDeleted=true&timeMin&timeMax&maxResults=250`; default window 90 days back, 365 forward. Request headers `Authorization: Bearer …` and `X-Goog-User-Project: <quota project>`.
- Remote records are overwritten from Google on a changed etag; only `id`, `ids`, `tags`, `notes`, `reschedules`, `remote.first_seen_at` survive. Local events (`remote: null`) are never touched by sync.
- Never overwrite an existing `summary` with an absent one. Records are never deleted by sync (`missing`/`cancelled` states instead).

## Review Focus

Not exercised by the spec's own cases; each has a test in the named task.

1. All-day event shifted one day, and all-day ↔ timed switch: both are reschedules (Task 3).
2. One of two calendars fails to fetch: nothing gets marked `missing`, no `also_in` is lost (Task 3).
3. Existing YAML file is malformed, empty, or absent: malformed aborts without writing; empty/absent starts a fresh store (Tasks 4, 7).
4. A ref inside a code fence or inline code is not a reference; an unknown ID is listed as dangling, not dropped (Task 6).
5. Titles/descriptions with `:`, `#`, a leading `-`, emoji, multi-line text survive a YAML round-trip unchanged (Task 4).

Repo root is a new directory `obsidian-gcal-events/`; the executor asks the user where (via `request_directory`) before Task 1. All paths below are relative to it.

---

### Task 0: Spike (throwaway; gate for everything else)

**Files:**
- Create: `docs/spike-notes.md`, `test/fixtures/events-page.json` (sanitised)

**Interfaces:** Produces: fixture file used by Tasks 2, 3, 5; written answers in `spike-notes.md` for Tasks 7, 8.

- [ ] **Step 1: Authenticate (user performs; browser consent).** Run `gcloud auth application-default login --scopes=https://www.googleapis.com/auth/calendar.readonly,https://www.googleapis.com/auth/cloud-platform`, then `gcloud auth application-default set-quota-project <PROJECT>`. Expected: both succeed.
- [ ] **Step 2: Capture one real page.** `curl -s -H "Authorization: Bearer $(gcloud auth application-default print-access-token)" -H "X-Goog-User-Project: <PROJECT>" 'https://www.googleapis.com/calendar/v3/calendars/primary/events?singleEvents=true&showDeleted=true&maxResults=40&timeMin=<now-30d>' > /tmp/raw.json`. Token only inside the command substitution. Expected: HTTP 200 JSON with `items`.
- [ ] **Step 3: Sanitise to `test/fixtures/events-page.json`.** Replace every email, name, event id, `iCalUID`, `htmlLink`, `etag`, summary, description and location with stable fake values (jq). Keep structure and one each of: timed, all-day, recurring instance, full cancelled, slim cancelled. The executor reads the final file in full before committing. Expected: `grep -E '@(gmail|[a-z0-9-]+\.)' ` finds only `example.com` addresses.
- [ ] **Step 4: gcloud from Obsidian.** Launch Obsidian from the Dock, open dev console, run `require('child_process').execFile('<abs gcloud path>', ['--version'], (e,o)=>console.log(e,o))`. Expected: prints version. Record the absolute path in `docs/spike-notes.md`. If `ENOENT` for every candidate: STOP and return to the user (design approach B/C).
- [ ] **Step 5: Chip plugin reach and re-render.** In a vault with chip-annotations, add a test rule with transform `(_, id) => String(typeof app.plugins.plugins['obsidian-chip-annotations'])`; confirm chip text is `object`. Then test which of `app.workspace.updateOptions()` (Live Preview) and `view.previewMode.rerender(true)` (Reading mode) makes a changed transform output appear without reopening the note. Record the working calls in `docs/spike-notes.md`.
- [ ] **Step 6: Commit** `docs/spike-notes.md` and the fixture to the new repo (after Task 1 creates it; hold them until then).

---

### Task 1: Scaffold and schema

**Files:**
- Create: `manifest.json`, `package.json`, `tsconfig.json`, `esbuild.config.mjs`, `.gitignore`, `src/main.ts` (empty `Plugin` subclass), `src/schema.ts`, `test/schema.test.ts`, `test/helpers.ts`
- Move in: `test/fixtures/events-page.json`, `docs/spike-notes.md`, the spec and this plan under `docs/superpowers/`

**Interfaces:**
- Produces (`src/schema.ts`):
  - `type GTime = { date?: string; dateTime?: string; timeZone?: string }`
  - `type GEvent = { id: string; status: string; start?: GTime; end?: GTime; iCalUID?: string; etag?: string; summary?: string; [k: string]: unknown }`
  - `interface Remote { source: "google_calendar"; calendar_id: string; id: string; ical_uid: string; etag: string; sequence: number; html_link?: string; created?: string; updated?: string; recurring_event_id: string | null; original_start_time: GTime | null; access_role?: string; calendar_time_zone?: string; first_seen_at: string; synced_at: string; state: "active" | "cancelled" | "missing"; also_in: { calendar_id: string; id: string; etag: string }[] }`
  - `interface Reschedule { at: string; from: { start?: GTime; end?: GTime }; to: { start?: GTime; end?: GTime } }`
  - `interface EventRecord { id: string; ids: string[]; tags: string[]; notes: string; reschedules: Reschedule[]; remote: Remote | null; [bodyField: string]: unknown }`
  - `interface Store { version: 1; events: EventRecord[] }`
  - `newId(taken: Set<string>): string`
  - `instant(t?: GTime): string | undefined` — UTC ISO string for `dateTime`; `"date:YYYY-MM-DD"` for `date`; `undefined` when absent
  - `splitGoogleEvent(g: GEvent, ctx: { calendarId: string; accessRole?: string; calendarTimeZone?: string; now: string }): { body: Record<string, unknown>; remote: Remote }`
  - `displayTitle(r: EventRecord): string` — `summary` or `"(no title)"`
- Produces (`test/helpers.ts`): `gev(over?: Partial<GEvent>): GEvent` — timed event `id: "evt_timed_001"`, `iCalUID: "uid-1@google.com"`, `etag: '"e1"'`, `summary: "Team sync"`, `status: "confirmed"`, start `2026-12-21T10:00:00+01:00`, end `…10:30:00+01:00` (both `timeZone: "Europe/Bratislava"`), plus every always-present field (`kind, created, creator, organizer, eventType: "default", htmlLink, reminders, sequence: 0, updated`); `emptyStore: Store`.

- [ ] **Step 1: Write failing tests** in `test/schema.test.ts`:
```ts
test("newId format and uniqueness", () => {
  const taken = new Set<string>(); const a = newId(taken);
  expect(a).toMatch(/^evt-[a-z2-7]{8}$/); taken.add(a); expect(newId(taken)).not.toBe(a);
});
test("instant normalises offsets and all-day", () => {
  expect(instant({ dateTime: "2026-12-21T10:00:00+01:00" })).toBe(instant({ dateTime: "2026-12-21T09:00:00Z" }));
  expect(instant({ date: "2026-12-24" })).toBe("date:2026-12-24"); expect(instant(undefined)).toBeUndefined();
});
test("splitGoogleEvent moves housekeeping to remote, passes the rest through", () => {
  const { body, remote } = splitGoogleEvent({ ...gev(), fooBar: 1 }, { calendarId: "c1", accessRole: "owner", now: "2026-12-18T10:00:00Z" });
  for (const k of ["id","etag","iCalUID","htmlLink","sequence","created","updated","kind"]) expect(body).not.toHaveProperty(k);
  expect(body).toMatchObject({ summary: "Team sync", fooBar: 1, eventType: "default" });
  expect(remote).toMatchObject({ calendar_id: "c1", id: "evt_timed_001", ical_uid: "uid-1@google.com", state: "active", also_in: [], recurring_event_id: null });
});
test("splitGoogleEvent: cancelled → state cancelled; instance fields captured", () => {
  const { remote } = splitGoogleEvent(gev({ status: "cancelled", recurringEventId: "r1", originalStartTime: { dateTime: "2026-12-21T10:00:00+01:00" } }), { calendarId: "c1", now: "x" });
  expect(remote.state).toBe("cancelled"); expect(remote.recurring_event_id).toBe("r1");
});
test("displayTitle falls back", () => { expect(displayTitle({ id:"x", ids:[], tags:[], notes:"", reschedules:[], remote:null } as any)).toBe("(no title)"); });
```
- [ ] **Step 2: Run** `bun test test/schema.test.ts`. Expected: FAIL (module missing).
- [ ] **Step 3: Scaffold** the Obsidian sample-plugin layout (manifest with the constraints above; `package.json` scripts `dev`, `build` = esbuild bundling `src/main.ts` → `main.js` with `obsidian` external, `test` = `bun test`; dependency `yaml`). Then implement `src/schema.ts` per the Interfaces block. `splitGoogleEvent` tolerates absent `iCalUID`/`etag`/`sequence` (cancelled tombstones): use `""`/`0`.
- [ ] **Step 4: Run** `bun test` and `bun run build`. Expected: all pass; `main.js` produced.
- [ ] **Step 5: Commit** `feat: scaffold plugin and event schema`.

---

### Task 2: Reconcile — match, dedup, merge

**Files:**
- Create: `src/reconcile.ts`, `test/reconcile.match.test.ts`
- Modify: `test/helpers.ts` (add `cal`, `OPTS`)

**Interfaces:**
- Consumes: everything from Task 1's `schema.ts`.
- Produces (`src/reconcile.ts`):
  - `interface FetchedCalendar { calendarId: string; accessRole?: string; primary?: boolean; timeZone?: string; events: GEvent[]; ok: boolean }`
  - `interface Report { added: string[]; rescheduled: string[]; cancelled: string[]; missing: string[]; possibleDuplicates: [string, string][] }` (arrays of local event IDs)
  - `dedupKey(g: { iCalUID?: string; originalStartTime?: GTime }): string` → `` `${iCalUID}|${instant(originalStartTime) ?? ""}` ``
  - `reconcile(store: Store, fetched: FetchedCalendar[], opts: { now: string; windowStart: string; windowEnd: string }): { store: Store; report: Report }` — pure; input not mutated.
- Produces (`test/helpers.ts`): `cal(calendarId: string, events: GEvent[], over?: Partial<FetchedCalendar>): FetchedCalendar` (`ok: true`, `accessRole: "owner"`); `OPTS = { now: "2026-12-19T08:00:00Z", windowStart: "2026-09-19T00:00:00Z", windowEnd: "2027-12-18T00:00:00Z" }`.

- [ ] **Step 1: Write failing tests** in `test/reconcile.match.test.ts`:
```ts
test("new event → one record", () => {
  const { store, report } = reconcile(emptyStore, [cal("c1", [gev()])], OPTS);
  expect(store.events).toHaveLength(1); const r = store.events[0];
  expect(r.id).toMatch(/^evt-[a-z2-7]{8}$/); expect(r.remote!.id).toBe("evt_timed_001"); expect(r.summary).toBe("Team sync");
  expect(r).not.toHaveProperty("etag"); expect(report.added).toEqual([r.id]);
});
test("same etag on re-fetch → only synced_at changes", () => {
  const a = reconcile(emptyStore, [cal("c1", [gev()])], OPTS).store;
  const b = reconcile(a, [cal("c1", [gev()])], { ...OPTS, now: "2026-12-20T00:00:00Z" }).store;
  expect(b.events).toHaveLength(1); expect({ ...b.events[0], remote: { ...b.events[0].remote!, synced_at: "" } }).toEqual({ ...a.events[0], remote: { ...a.events[0].remote!, synced_at: "" } });
});
test("same iCalUID on two calendars → one record, owner is canonical, either fetch order", () => {
  for (const order of [["own","rdr"],["rdr","own"]]) {
    const f = order.map(n => n === "own" ? cal("own",[gev({id:"a"})]) : cal("rdr",[gev({id:"b"})],{accessRole:"reader"}));
    const { store } = reconcile(emptyStore, f, OPTS);
    expect(store.events).toHaveLength(1); expect(store.events[0].remote!.calendar_id).toBe("own");
    expect(store.events[0].remote!.also_in).toEqual([{ calendar_id: "rdr", id: "b", etag: '"e1"' }]);
  }
});
test("recurring instances share iCalUID but stay separate", () => {
  const i = (d: string) => gev({ id: `s_${d}`, recurringEventId: "s", originalStartTime: { dateTime: `2026-12-${d}T10:00:00+01:00` } });
  expect(reconcile(emptyStore, [cal("c1",[i("21"),i("22")])], OPTS).store.events).toHaveLength(2);
});
test("overwrite preserves tags/notes/ids, passes unknown body fields, drops removed fields", () => {
  const s0 = reconcile(emptyStore, [cal("c1",[gev({ location: "R1" })])], OPTS).store;
  s0.events[0].tags = ["x"]; s0.events[0].notes = "n";
  const s1 = reconcile(s0, [cal("c1",[gev({ etag: '"e2"', summary: "Renamed", newGoogleField: 7 })])], OPTS).store.events[0];
  expect(s1).toMatchObject({ tags: ["x"], notes: "n", summary: "Renamed", newGoogleField: 7 }); expect(s1).not.toHaveProperty("location");
});
test("existing summary never replaced by absent summary", () => {
  const s0 = reconcile(emptyStore, [cal("c1",[gev()])], OPTS).store;
  const g = gev({ etag: '"e2"' }); delete g.summary;
  expect(reconcile(s0, [cal("c1",[g])], OPTS).store.events[0].summary).toBe("Team sync");
});
test("two existing records matching one fetched event merge; loser id lands in ids", () => { /* build store with two records, same dedupKey via different calendars' remote ids; assert 1 record, ids contains loser */ });
test("local events untouched", () => { /* store with a remote:null event → deep-equal after reconcile */ });
test("same summary + start, different key → reported as possible duplicate, not merged", () => {
  const { store, report } = reconcile(emptyStore, [cal("c1",[gev(), gev({ id:"z", iCalUID:"uid-2@google.com" })])], OPTS);
  expect(store.events).toHaveLength(2); expect(report.possibleDuplicates).toHaveLength(1);
});
```
(The two comment-bodied tests must be written out in full by the implementer using exactly the assertions in their descriptions.)
- [ ] **Step 2: Run** `bun test test/reconcile.match.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement `reconcile`** (match half). Ladder per fetched event: index by `calendar_id|remote.id` (over `remote` and `also_in`) then by `dedupKey`; both hit different records → merge into the earlier-created, push loser `id` and its own `ids` into the winner's `ids`. Canonical selection: `access_role === "owner"` first, then the calendar flagged `primary`, then earliest seen; a better copy arriving later swaps into `remote` and demotes the old one into `also_in`. Equal `etag` for the matched `(calendar_id, id)` → touch `synced_at` only. Cancelled and unknown → skip (cancel/reschedule/missing logic comes in Task 3). Possible-duplicate scan: active records with equal `summary` and equal `instant(start)` but different keys.
- [ ] **Step 4: Run** the test file. Expected: PASS.
- [ ] **Step 5: Commit** `feat: reconcile matching and dedup`.

---

### Task 3: Reconcile — reschedule, cancel, missing

**Files:**
- Modify: `src/reconcile.ts`
- Create: `test/reconcile.lifecycle.test.ts`

**Interfaces:** Consumes Task 2's `reconcile`, `cal`, `OPTS`. Produces: `reconcile` now also fills `report.rescheduled`, `report.cancelled`, `report.missing` and `EventRecord.reschedules`, `remote.state`.

- [ ] **Step 1: Write failing tests** in `test/reconcile.lifecycle.test.ts`, each starting from `s0 = reconcile(emptyStore,[cal("c1",[gev()])],OPTS).store` and re-fetching a changed event with `etag: '"e2"'`:
```ts
test("start moved → reschedule recorded", () => {
  const r = reconcile(s0, [cal("c1",[gev({ etag:'"e2"', start:{dateTime:"2026-12-21T11:00:00+01:00",timeZone:"Europe/Bratislava"}, end:{dateTime:"2026-12-21T11:30:00+01:00",timeZone:"Europe/Bratislava"} })])], OPTS);
  const ev = r.store.events[0];
  expect(ev.reschedules).toHaveLength(1); expect(ev.reschedules[0]).toMatchObject({ at: OPTS.now, from: { start: { dateTime: "2026-12-21T10:00:00+01:00" } }, to: { start: { dateTime: "2026-12-21T11:00:00+01:00" } } });
  expect(r.report.rescheduled).toEqual([ev.id]);
});
test("same instant in Z form with new etag → no reschedule", () => { /* start 09:00:00Z, end 09:30:00Z → reschedules empty */ });
test("timeZone label change only → no reschedule", () => { /* timeZone "Europe/Prague", same instants */ });
test("all-day shifted one day → reschedule; all-day → timed → reschedule", () => { /* start {date:"2026-12-24"}→{date:"2026-12-25"}; then {date}→{dateTime} */ });
test("recurring instance moved: id and originalStartTime unchanged, start differs → reschedule", () => {});
test("cancelled slim payload on known event → state cancelled, summary kept, body intact", () => {
  const slim = { id: "evt_timed_001", status: "cancelled", start: {dateTime:"2026-12-21T10:00:00+01:00"}, end: {dateTime:"2026-12-21T10:30:00+01:00"}, iCalUID: "uid-1@google.com" } as GEvent;
  const r = reconcile(s0, [cal("c1",[slim])], OPTS);
  expect(r.store.events[0].remote!.state).toBe("cancelled"); expect(r.store.events[0].summary).toBe("Team sync"); expect(r.report.cancelled).toHaveLength(1);
});
test("cancelled for unknown event → no record", () => { expect(reconcile(emptyStore,[cal("c1",[gev({status:"cancelled"})])],OPTS).store.events).toHaveLength(0); });
test("in-window record not returned → missing; returns later → active", () => {
  const m = reconcile(s0, [cal("c1",[])], OPTS); expect(m.store.events[0].remote!.state).toBe("missing"); expect(m.report.missing).toHaveLength(1);
  expect(reconcile(m.store,[cal("c1",[gev()])],OPTS).store.events[0].remote!.state).toBe("active");
});
test("record outside window is not marked missing", () => { /* windowStart after the event's start → state stays active */ });
test("failed calendar fetch marks nothing missing and loses no also_in", () => {
  const two = reconcile(emptyStore,[cal("own",[gev({id:"a"})]),cal("rdr",[gev({id:"b"})],{accessRole:"reader"})],OPTS).store;
  const r = reconcile(two,[cal("own",[]),cal("rdr",[],{ok:false})],OPTS);
  expect(r.store.events[0].remote!.state).toBe("active"); expect(r.store.events[0].remote!.also_in).toHaveLength(1);
});
```
(Comment-bodied tests are written out by the implementer using exactly the assertions in their descriptions.)
- [ ] **Step 2: Run** `bun test test/reconcile.lifecycle.test.ts`. Expected: FAIL.
- [ ] **Step 3: Extend `reconcile`.** Reschedule = `instant(start)` or `instant(end)` differs between old record and new body; push `{at: now, from, to}` using the old and new `start`/`end` objects. Cancelled+known → set state `cancelled` and keep body. After matching: a record with `remote` is `missing` only if its `instant(start)` lies within `[windowStart, windowEnd]`, was not seen, and every calendar in `{remote.calendar_id} ∪ also_in` appears in `fetched` with `ok: true`; a record seen again becomes `active`.
- [ ] **Step 4: Run** `bun test`. Expected: all PASS.
- [ ] **Step 5: Commit** `feat: reconcile reschedule, cancel, missing`.

---

### Task 4: YAML store

**Files:**
- Create: `src/store.ts`, `test/store.test.ts`

**Interfaces:**
- Consumes: `Store`, `instant` from `schema.ts`.
- Produces: `class StoreError extends Error`; `parseStore(text: string): Store` — empty/whitespace → `{version:1, events:[]}`; invalid YAML, non-object, `version !== 1`, or `events` not an array → throws `StoreError`; fills missing envelope defaults (`ids: []`, `tags: []`, `notes: ""`, `reschedules: []`, `remote: null`). `serializeStore(store: Store, previousText?: string): string` — sorted by `instant(start)` then `id`; preserves only the document's leading comment from `previousText`.

- [ ] **Step 1: Write failing tests:**
```ts
test("empty text → empty store", () => { expect(parseStore("  \n")).toEqual({ version: 1, events: [] }); });
test("malformed or wrong version throws StoreError", () => {
  for (const t of ["events: [", "version: 2\nevents: []", "- a\n- b", "version: 1\nevents: 3"]) expect(() => parseStore(t)).toThrow(StoreError);
});
test("round-trip with YAML-hostile text", () => {
  const nasty = ["a: b", "#hash", "- dash", "😀 emoji", "line1\nline2\n", "'quoted' \"both\"", "yes", "0123", "null"];
  const s: Store = { version: 1, events: nasty.map((summary, i) => ({ id: `evt-aaaaaaa${"abcdefgh"[i % 8]}`, ids: [], tags: [], notes: summary, reschedules: [], remote: null, summary, description: summary, start: { date: "2026-12-24" } })) as any };
  expect(parseStore(serializeStore(s))).toEqual(s);
});
test("sorted by start then id; stable across two serialisations", () => { /* shuffled input → expected order; serialize(parse(serialize(x))) === serialize(x) */ });
test("leading comment preserved", () => { expect(serializeStore(parseStore("# mine\nversion: 1\nevents: []\n"), "# mine\nversion: 1\nevents: []\n").startsWith("# mine")).toBe(true); });
```
- [ ] **Step 2: Run** `bun test test/store.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** with the `yaml` package (`parseDocument`/`stringify`; `lineWidth: 0` to avoid folding). Validation is shape-only, not field-level.
- [ ] **Step 4: Run** `bun test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: yaml store with validation and stable ordering`.

---

### Task 5: Google API client

**Files:**
- Create: `src/gcal.ts`, `test/gcal.test.ts`, `test/fixtures/errors.json` (the six verified error bodies)

**Interfaces:**
- Consumes: `GEvent`, `FetchedCalendar`.
- Produces (`src/gcal.ts`):
  - `type FetchJson = (url: string, headers: Record<string, string>) => Promise<{ status: number; json: any }>`
  - `type Exec = (file: string, args: string[], opts: { timeout: number }) => Promise<{ stdout: string }>`
  - `getToken(gcloudPath: string, exec?: Exec): Promise<string>` — default `exec` wraps `child_process.execFile` (no shell); trims stdout; failure throws `GcalError("login", …)` with a fixed message that never includes stdout/stderr.
  - `authHeaders(token: string, quotaProject: string): Record<string, string>`
  - `class GcalError extends Error { kind: "login" | "api_disabled" | "forbidden" | "no_project" | "not_found" | "transient" | "other" }`
  - `mapError(status: number, body: any): GcalError` — table from the spec
  - `listCalendars(fetchJson: FetchJson, headers): Promise<{ id: string; summary: string; primary?: boolean; accessRole: string; selected?: boolean }[]>`
  - `fetchCalendar(fetchJson: FetchJson, headers, calendarId: string, win: { timeMin: string; timeMax: string }): Promise<FetchedCalendar>` — `ok: true`, copies `accessRole` and `timeZone` from the response, follows `nextPageToken`, retries a 429/5xx once.
  - `detectGcloud(exists?: (p: string) => boolean): string | undefined` — checks `/opt/homebrew/bin/gcloud`, `/usr/local/bin/gcloud`, `~/google-cloud-sdk/bin/gcloud`, `/opt/homebrew/share/google-cloud-sdk/bin/gcloud`.

- [ ] **Step 1: Write failing tests:**
```ts
test("error mapping table", () => {
  const cases: [number, string, GcalError["kind"]][] = [[401,"authError","login"],[401,"required","login"],[403,"accessNotConfigured","api_disabled"],[403,"forbidden","forbidden"],[400,"INVALID_ARGUMENT","no_project"],[404,"notFound","not_found"]];
  for (const [status, reason, kind] of cases) expect(mapError(status, bodyFor(status, reason)).kind).toBe(kind);   // bodyFor reads test/fixtures/errors.json
});
test("fetchCalendar builds exact URL, encodes the calendar id, follows pages", async () => {
  const urls: string[] = []; const pages = [{ items:[gev({id:"1"})], nextPageToken:"p2", accessRole:"owner", timeZone:"Europe/Bratislava" }, { items:[gev({id:"2"})], accessRole:"owner", timeZone:"Europe/Bratislava" }];
  const f: FetchJson = async (u) => { urls.push(u); return { status: 200, json: pages[urls.length-1] }; };
  const r = await fetchCalendar(f, {}, "en.slovak#holiday@group.v.calendar.google.com", { timeMin:"A", timeMax:"B" });
  expect(r.events.map(e=>e.id)).toEqual(["1","2"]); expect(r.ok).toBe(true); expect(r.timeZone).toBe("Europe/Bratislava");
  expect(urls[0]).toContain("/calendars/en.slovak%23holiday%40group.v.calendar.google.com/events?");
  for (const p of ["singleEvents=true","showDeleted=true","maxResults=250","timeMin=A","timeMax=B"]) expect(urls[0]).toContain(p);
  expect(urls[1]).toContain("pageToken=p2");
});
test("429 retried once then transient error", async () => { /* fetchJson always returns 429 → rejects GcalError kind "transient"; called exactly 2 times */ });
test("token never appears in errors", async () => {
  const exec: Exec = async () => { throw Object.assign(new Error("boom ya29.SECRET"), { stderr: "ya29.SECRET" }); };
  await expect(getToken("/x/gcloud", exec)).rejects.toSatisfy((e: Error) => !e.message.includes("SECRET"));
  const ok: Exec = async () => ({ stdout: "ya29.SECRET\n" }); expect(await getToken("/x/gcloud", ok)).toBe("ya29.SECRET");
});
test("authHeaders", () => { expect(authHeaders("T","P")).toEqual({ Authorization: "Bearer T", "X-Goog-User-Project": "P" }); });
test("detectGcloud returns first existing candidate", () => { expect(detectGcloud(p => p === "/usr/local/bin/gcloud")).toBe("/usr/local/bin/gcloud"); });
```
- [ ] **Step 2: Run** `bun test test/gcal.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `src/gcal.ts`. Non-2xx → `throw mapError(status, json)`. `listCalendars` follows `nextPageToken` too. Error `message` strings are the plain user-facing sentences from the spec table.
- [ ] **Step 4: Run** `bun test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: google calendar client with error mapping`.

---

### Task 6: References and backlink index

**Files:**
- Create: `src/refs.ts`, `test/refs.test.ts`

**Interfaces:**
- Produces: `parseInlineRefs(text: string): string[]` (unique, document order, ignores fenced blocks and inline code); `frontmatterRefs(fm: Record<string, unknown> | undefined): string[]` (keys `event`, `events`; string or string[]); `class RefIndex { constructor(resolve: (id: string) => string | undefined); setNote(path: string, ids: string[]): void; removeNote(path: string): void; renameNote(from: string, to: string): void; notesFor(canonicalId: string): string[]; dangling(): { id: string; paths: string[] }[] }` — `resolve` maps any known ID (canonical or in `ids`) to its canonical ID, else `undefined`. `RefIndex.refresh(): void` re-resolves all stored raw IDs after the store changes.

- [ ] **Step 1: Write failing tests:**
```ts
test("inline refs: variants, dedupe, order", () => {
  expect(parseInlineRefs("a [event:: evt-aaaaaaaa] b [event::evt-bbbbbbbb ] c [event:: evt-aaaaaaaa]")).toEqual(["evt-aaaaaaaa","evt-bbbbbbbb"]);
});
test("refs inside fenced or inline code are ignored", () => {
  expect(parseInlineRefs("```\n[event:: evt-aaaaaaaa]\n```\n`[event:: evt-bbbbbbbb]` [event:: evt-cccccccc]")).toEqual(["evt-cccccccc"]);
});
test("malformed ids ignored", () => { expect(parseInlineRefs("[event:: evt-AAAA] [event:: Team sync] [event:: evt-aaaaaaaa1]")).toEqual([]); });
test("frontmatter: string, list, both keys", () => {
  expect(frontmatterRefs({ event: "evt-aaaaaaaa", events: ["evt-bbbbbbbb"] })).toEqual(["evt-aaaaaaaa","evt-bbbbbbbb"]); expect(frontmatterRefs(undefined)).toEqual([]);
});
test("index resolves merged ids to canonical; unknown ids are dangling", () => {
  const map: Record<string,string> = { "evt-aaaaaaaa":"evt-aaaaaaaa", "evt-oldoldol":"evt-aaaaaaaa" };
  const idx = new RefIndex(id => map[id]); idx.setNote("n1.md",["evt-oldoldol"]); idx.setNote("n2.md",["evt-zzzzzzzz"]);
  expect(idx.notesFor("evt-aaaaaaaa")).toEqual(["n1.md"]); expect(idx.dangling()).toEqual([{ id:"evt-zzzzzzzz", paths:["n2.md"] }]);
});
test("rename and remove", () => { /* renameNote moves paths; removeNote drops them from notesFor and dangling */ });
test("refresh picks up newly resolvable ids", () => { /* dangling id becomes resolved after map gains it and refresh() */ });
```
- [ ] **Step 2: Run** `bun test test/refs.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `src/refs.ts`. Strip fenced blocks (``` and ~~~) and inline code spans before applying the regex from Global Constraints. Notes store raw IDs; resolution happens at query time via `resolve`.
- [ ] **Step 4: Run** `bun test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: reference parsing and backlink index`.

---

### Task 7: Plugin wiring — settings, sync, store, `title()`

**Files:**
- Create: `src/settings.ts`, `src/sync.ts`, `test/sync.test.ts`
- Modify: `src/main.ts`

**Interfaces:**
- Consumes: Tasks 1–6.
- Produces (`src/sync.ts`, no `obsidian` import):
  - `syncText(oldText: string, fetched: FetchedCalendar[], opts: { now: string; windowStart: string; windowEnd: string }): { text: string; report: Report }` — `parseStore` → `reconcile` → `serializeStore(store, oldText)`; propagates `StoreError`.
  - `formatReport(r: Report, titleOf: (id: string) => string): string` — e.g. `+3 new, 1 rescheduled (Team sync), 0 cancelled, 2 missing`.
- Produces (`src/settings.ts`): `interface Settings { gcloudPath: string; quotaProject: string; calendarIds: string[]; pastDays: number; futureDays: number; yamlPath: string; syncOnStartup: boolean; syncIntervalMinutes: number }` with defaults (`calendarIds: ["primary"]`, `90`, `365`, `"Calendar/events.yaml"`, `syncOnStartup: true`, `0`, `gcloudPath` from `detectGcloud() ?? ""`); `GcalSettingTab` including a "Setup" help block with the two gcloud commands and a "Load my calendars" button (uses `listCalendars`).
- Produces (`src/main.ts`): command `gcal-events:sync-now`; `GcalEventsPlugin#title(id: string): string | undefined` (resolves through `ids`; in-memory map rebuilt on load, after sync, and on `vault.on("modify")` of the YAML path); `GcalEventsPlugin#store: Store` (current in-memory copy); `GcalEventsPlugin#events(): EventRecord[]`.

- [ ] **Step 1: Write failing tests** in `test/sync.test.ts`:
```ts
test("absent/empty file → fresh store with synced events", () => {
  const { text } = syncText("", [cal("c1",[gev()])], OPTS); expect(parseStore(text).events).toHaveLength(1);
});
test("malformed existing file → throws StoreError, never returns text", () => { expect(() => syncText("events: [", [cal("c1",[gev()])], OPTS)).toThrow(StoreError); });
test("second sync with a manual edit between preserves the edit", () => {
  const t1 = syncText("", [cal("c1",[gev()])], OPTS).text; const s = parseStore(t1); s.events[0].tags = ["mine"];
  const t2 = syncText(serializeStore(s), [cal("c1",[gev()])], OPTS).text; expect(parseStore(t2).events[0].tags).toEqual(["mine"]);
});
test("formatReport", () => { expect(formatReport({ added:["a","b"], rescheduled:["a"], cancelled:[], missing:[], possibleDuplicates:[] }, id => "Team sync")).toBe("+2 new, 1 rescheduled (Team sync), 0 cancelled, 0 missing"); });
```
- [ ] **Step 2: Run** `bun test test/sync.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement `syncText` and `formatReport`.** Then the Obsidian layer: sync command order is `getToken` → `listCalendars`-free fetch of each configured calendar with `requestUrl({url, headers, throw: false})` as `FetchJson` → per-calendar failure yields `{ok:false, events:[]}` plus a Notice with the `GcalError` message → `app.vault.process(file, text => syncText(text, …).text)` (create the file and parent folder if absent). A `StoreError` aborts the write with a Notice naming the file; the file is untouched. After the write, reload the store, rebuild the title map, show `formatReport` as a Notice (plus `possibleDuplicates` count). Guard against concurrent syncs with a boolean.
- [ ] **Step 4: Run** `bun test` and `bun run build`. Expected: PASS; `main.js` builds.
- [ ] **Step 5: Manual verification** in a test vault (symlink repo into `.obsidian/plugins/gcal-events`): enable plugin, fill settings, run "Sync now". Expected: `Calendar/events.yaml` appears with events; second sync reports `+0 new`; corrupting the YAML makes sync fail with a Notice and leaves the file byte-identical.
- [ ] **Step 6: Commit** `feat: settings, sync command, store loading`.

---

### Task 8: Insert reference and chip rendering

**Files:**
- Create: `src/search.ts`, `test/search.test.ts`, `src/modals.ts` (`EventSuggestModal`)
- Modify: `src/main.ts` (commands, `RefIndex` wiring, re-render hook per `docs/spike-notes.md`)

**Interfaces:**
- Produces (`src/search.ts`, pure): `rankEvents(records: EventRecord[], query: string, now: Date): EventRecord[]` — every whitespace-separated query token must appear (case-insensitive) in `summary` or `location`; empty query matches all; ordered by absolute distance of `instant(start)` from `now`, ties by `id`.
- Produces (`src/main.ts`): commands `gcal-events:insert-ref` (editor command; inserts `[event:: <id>]` at the cursor on the current line) and `gcal-events:add-to-properties` (`app.fileManager.processFrontMatter` appends the ID to `events`, creating the list; no duplicates). `plugin.refs: RefIndex` kept current via `metadataCache.on("changed", (file, data) => …)` (frontmatter from cache, inline from `data`), `rename`, `delete`, and an initial pass at `app.workspace.onLayoutReady`.

- [ ] **Step 1: Write failing tests:**
```ts
test("rankEvents: tokens, case, distance order", () => {
  const mk = (id: string, summary: string, d: string) => ({ id, summary, start: { dateTime: d } } as any);
  const rs = [mk("evt-aaaaaaaa","Team sync","2026-12-21T10:00:00Z"), mk("evt-bbbbbbbb","Team sync","2026-12-19T10:00:00Z"), mk("evt-cccccccc","Lunch","2026-12-19T12:00:00Z")];
  expect(rankEvents(rs,"TEAM", new Date("2026-12-19T00:00:00Z")).map(r=>r.id)).toEqual(["evt-bbbbbbbb","evt-aaaaaaaa"]);
  expect(rankEvents(rs,"team lunch", new Date()).length).toBe(0); expect(rankEvents(rs,"", new Date()).length).toBe(3);
});
test("records without summary or start don't crash ranking", () => { /* rankEvents([{id:'evt-aaaaaaaa'} as any], "x", new Date()) → [] and with "" → length 1 */ });
```
- [ ] **Step 2: Run** `bun test test/search.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `rankEvents`, `EventSuggestModal` (renders `displayTitle` and a short date; `onChooseSuggestion` calls back with the record), commands, index wiring, and call the re-render hook from the spike after load and each sync.
- [ ] **Step 4: Run** `bun test` and `bun run build`. Expected: PASS.
- [ ] **Step 5: Manual verification.** Add the chip rule from the spec to chip-annotations. Run "Insert event reference", pick an event: `[event:: evt-…]` appears on the cursor line and renders as the event title in Live Preview and Reading mode; after a sync that renames the event, the chip shows the new title without reopening the note. An unknown ID renders as the raw ID. Properties show the raw ID (accepted limit).
- [ ] **Step 6: Commit** `feat: insert event reference and chip title api`.

---

### Task 9: Local events and agenda view

**Files:**
- Create: `src/agenda.ts`, `test/local.test.ts`
- Modify: `src/schema.ts` (add `buildLocalEvent`, `groupByDay`), `src/modals.ts` (`LocalEventModal`), `src/main.ts` (view registration, ribbon icon, commands), `styles.css`

**Interfaces:**
- Produces (`src/schema.ts`, pure):
  - `buildLocalEvent(input: { summary: string; start: string; end?: string; allDay: boolean; location?: string; description?: string }, taken: Set<string>): EventRecord` — timed: `start`/`end` as `{dateTime}` from local ISO input with the local offset appended, `end` defaults to start + 30 min; all-day: `{date}` with exclusive `end.date` = input end (or start) + 1 day; empty `location`/`description` omitted; `remote: null`; `eventType: "default"`, `status: "confirmed"`.
  - `groupByDay(records: EventRecord[], tz: string): { day: string; events: EventRecord[] }[]` — `day` as `YYYY-MM-DD` in `tz`; all-day events grouped by their `start.date`; sorted by day then start.
- Produces (`src/agenda.ts`): `AgendaView extends ItemView` (view type `gcal-events-agenda`) with a day-grouped list, filter toggles (calendar, local/remote, rescheduled, possible duplicates), and a detail pane: body fields, reschedule history, "Open in Google Calendar" for `remote.html_link`, "Copy ID", referencing notes from `plugin.refs.notesFor(id)` (click opens the note), and the marker "rescheduled after this note was modified" when `reschedules.at` is later than the note's `mtime`. Missing `start.timeZone` falls back to `remote.calendar_time_zone`, then to the system zone. Commands: `gcal-events:open-agenda`, `gcal-events:new-local-event`.

- [ ] **Step 1: Write failing tests** in `test/local.test.ts`:
```ts
test("timed local event", () => {
  const r = buildLocalEvent({ summary: "Write ch3", start: "2026-12-22T14:00", allDay: false }, new Set());
  expect(r.remote).toBeNull(); expect(r.id).toMatch(/^evt-[a-z2-7]{8}$/); expect(instant((r.end as GTime))).toBe(new Date(new Date(instant(r.start as GTime)!).getTime() + 30*60000).toISOString());
  expect(r).not.toHaveProperty("location");
});
test("all-day local event has exclusive end", () => {
  const r = buildLocalEvent({ summary: "Off", start: "2026-12-24", end: "2026-12-24", allDay: true }, new Set());
  expect(r.start).toEqual({ date: "2026-12-24" }); expect(r.end).toEqual({ date: "2026-12-25" });
});
test("groupByDay: all-day by date, timed by tz day, sorted", () => {
  const g = groupByDay([timedAt("2026-12-21T23:30:00Z"), allDay("2026-12-22")] as any, "Europe/Bratislava");
  expect(g.map(x => x.day)).toEqual(["2026-12-22"]); expect(g[0].events).toHaveLength(2);
});
```
- [ ] **Step 2: Run** `bun test test/local.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `buildLocalEvent`, `groupByDay`, then `LocalEventModal` (writes via `vault.process`, same store path as sync; refuses on `StoreError`), `AgendaView`, ribbon icon, styles. Local events edited by the user directly in the YAML are picked up by the existing `vault.on("modify")` reload.
- [ ] **Step 4: Run** `bun test` and `bun run build`. Expected: PASS.
- [ ] **Step 5: Manual verification.** Open agenda: synced and local events listed by day; creating a local event appears immediately and survives "Sync now"; a note citing an event shows in its detail pane and clicking opens the note; an event rescheduled on Google (change time, sync) shows the history and the marker; an unreferenced event shows "no notes".
- [ ] **Step 6: Commit** `feat: local events and agenda view`.

---

### Task 10: Interval sync, README, release

**Files:**
- Create: `README.md`, `.github/workflows/release.yml`, `versions.json`
- Modify: `src/main.ts` (interval, startup sync)

**Interfaces:** Consumes `Settings.syncOnStartup`, `Settings.syncIntervalMinutes`.

- [ ] **Step 1: Implement** startup sync (after `onLayoutReady`, 5 s delay, skipped when `gcloudPath` or `quotaProject` is empty) and `registerInterval` when `syncIntervalMinutes > 0`; interval changes in settings take effect without reload.
- [ ] **Step 2: Write `README.md`:** what it does; desktop-only; one-time gcloud setup (the two commands); settings table; reference syntax (`[event:: evt-…]`, `event`/`events` properties); the chip rule (regex and transform from the spec) and its limits; the YAML schema summary and the "remote events are overwritten, use `tags`/`notes`" rule; fallback note on the secret iCal URL (not implemented).
- [ ] **Step 3: Release workflow** building on tag push and attaching `main.js`, `manifest.json`, `styles.css`.
- [ ] **Step 4: Verify** `bun test && bun run build`. Expected: all tests pass; build succeeds. Manual: set interval to 1, observe a sync Notice after a minute; set to 0, none.
- [ ] **Step 5: Commit** `docs: readme, interval sync, release workflow`.

---

## Self-review (run at write time)

- **Spec coverage:** goals → Tasks 2–3 (dedup, reschedule), 4 (YAML), 5/7 (sync, auth, errors), 6/8 (refs, insert, backlinks, chips), 9 (local events, agenda), 10 (setup docs). Non-goals appear nowhere as tasks. Anti-goals: token leak (Task 5 test), title loss (Task 2 test), dangling refs (Tasks 2 `ids` merge, 6 dangling), silent merge (Task 2 possible-duplicates).
- **Spec deltas made here:** (1) `remote.calendar_time_zone` added so the "fall back to the calendar's timeZone" rule has data to fall back on; (2) comment preservation narrowed to the leading comment (a wholesale rewrite cannot keep per-event comments). Both folded into the spec in the same commit.
- **Types:** `FetchedCalendar`, `Report`, `Store`, `EventRecord`, `Remote` are defined once (Tasks 1–2) and consumed by name later; `reconcile`'s `opts` shape matches `syncText`'s.
- **Not covered by any task, on purpose:** `syncToken`, RRULE masters, write-back, mobile.
