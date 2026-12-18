# Google Calendar events in Obsidian — design

Date: 2026-12-18. Status: draft, awaiting approval.

## Intent

View Google Calendar events inside Obsidian, reference them from notes, and trace from an event back to every note that cites it. Events live in one YAML file in the vault. Users can also author local-only events that never leave the vault.

Why: calendar events are the anchor for meeting notes, follow-ups and project timelines. Today a note and its event are linked by memory. The goal is a durable, queryable link in both directions.

## Goals

- Read-only sync from Google Calendar into `events.yaml`.
- Notes cite events by ID, in properties and inline as `[event:: <event-id>]`.
- A command picks an event by name and inserts the reference at the cursor.
- Event → notes trace-back (backlinks), live-updating.
- Dedup: one record per real-world event, even when it appears on several calendars.
- Detect rescheduled events and keep the history.
- Local-only events (`remote: null`), same schema, never synced.
- Schema covers everything Google Calendar can express, for remote and local events alike.
- Titles render over IDs via the existing `obsidian-chip-annotations` plugin, with no change to that plugin.

## Non-goals

- Writing anything back to Google. The token scope is `calendar.readonly`.
- Mobile. Sync needs `gcloud`, so the plugin is `isDesktopOnly`.
- Detecting events moved between calendars (the user meant rescheduling only).
- Storing or expanding RRULE masters. v1 stores expanded instances.
- A month/week grid UI. v1 is an agenda list plus a detail pane.
- Multiple Google accounts (ADC is one account).
- Two-way sync, invites, RSVP.

## Anti-goals (failure even if it "works")

- A token written to disk, a log, a note, or the YAML.
- Sync that blanks or loses a title, a note reference, or `tags`/`notes`.
- A reference that stops resolving after a rename, reschedule, or dedup merge.
- Silent auto-merge of events that merely look alike.

## Constraints

- Auth: Application Default Credentials only; no Cloud project or OAuth client of our own. Setup (user, once):
  `gcloud auth application-default login --scopes=https://www.googleapis.com/auth/calendar.readonly,https://www.googleapis.com/auth/cloud-platform`
  then `gcloud auth application-default set-quota-project <PROJECT>`. Requests send `X-Goog-User-Project: <PROJECT>`.
- Obsidian launched from the Dock has a thin `PATH`. The plugin needs an absolute `gcloud` path setting, with autodetect over common install locations.
- Obsidian ≥ 1.4 (the chip plugin's floor).

## Approaches considered

- **A. Sync inside the plugin** (chosen by the user). `execFile gcloud … print-access-token`, then `requestUrl` to the API. One install, one click. Desktop only.
- B. External script writes the YAML, plugin only reads. Mobile can read; two moving parts. Not chosen. Because reconcile is written as pure functions, this stays cheap to add later.
- C. Secret iCal URL. No gcloud, but no etag, no incremental sync, thinner metadata, admin-disable risk. Not chosen. Fallback if gcloud's built-in client loses calendar scope.

## Identity and references

- **Event ID** (`id`): `evt-` + 8 chars of base32, generated once per record, checked for collisions. Local events use the same format. This is what notes store: `[event:: evt-k3f9x2ab]` or, in properties, `event: evt-k3f9x2ab` / `events: [evt-a, evt-b]` (both keys accepted; string or list).
- Google's ID is kept in `remote.id`. It is 26-ish characters and unique only per calendar, so it is never what a note stores.
- **`ids`**: IDs of records merged into this one by dedup. They still resolve, so no reference ever dangles.
- **Dedup key**: `iCalUID` + (instant of `originalStartTime` if a recurring instance, else empty). Verified live: instances carry `recurringEventId` and `originalStartTime`; ids end `_YYYYMMDD` or `_YYYYMMDDTHHMMSSZ`.
- Same event on two calendars → one record. `remote` points at the canonical copy (prefer `accessRole` owner, then `primary`, then first seen); the others go in `remote.also_in`.
- Fuzzy matches (same summary and start instant, different dedup key) are never merged. They are reported in the sync notice and listed in the agenda as "possible duplicates", computed in memory, not stored.

## Schema (`<vault>/Calendar/events.yaml`, path configurable)

Rule: the event body is Google's Event resource **verbatim, with Google's field names**. Server housekeeping moves into `remote`. Any field not on the housekeeping list passes through top-level. That makes the schema a superset of whatever Google adds, with no projection to drift. Local events can use any body field (attendees, recurrence, reminders, conferenceData, `eventType` with its `*Properties`, attachments, `extendedProperties`, guest-permission flags…). Envelope keys owned by this plugin are snake_case so they cannot collide with Google's camelCase.

```yaml
version: 1
events:
  - id: evt-k3f9x2ab
    ids: []                         # merged-away IDs, still resolve
    summary: Team sync              # body: Google names, verbatim
    description: Weekly sync. Agenda in the shared doc.
    location: Room 4B
    status: confirmed
    eventType: default
    start: { dateTime: "2026-12-21T10:00:00+01:00", timeZone: Europe/Bratislava }
    end:   { dateTime: "2026-12-21T10:30:00+01:00", timeZone: Europe/Bratislava }
    organizer: { email: sam.sample@example.com, displayName: Sam Sample }
    attendees: [ { email: alex.example@example.com, self: true, responseStatus: accepted } ]
    reminders: { useDefault: true }
    tags: []                        # envelope, local-owned, never overwritten by sync
    notes: ""                       # envelope, local-owned
    reschedules:                    # envelope, appended by sync
      - at: "2026-12-19T08:00:00Z"
        from: { start: { dateTime: "2026-12-21T09:00:00+01:00" }, end: { dateTime: "2026-12-21T09:30:00+01:00" } }
        to:   { start: { dateTime: "2026-12-21T10:00:00+01:00" }, end: { dateTime: "2026-12-21T10:30:00+01:00" } }
    remote:
      source: google_calendar
      calendar_id: alex.example@example.com
      id: evt_timed_001
      ical_uid: abc123@google.com
      etag: '"3412..."'
      sequence: 0
      html_link: https://www.google.com/calendar/event?eid=...
      created: "2026-12-01T09:00:00Z"
      updated: "2026-12-19T08:00:00Z"
      recurring_event_id: null      # set for instances
      original_start_time: null     # set for instances
      access_role: owner
      calendar_time_zone: Europe/Bratislava   # fallback when start.timeZone is absent
      first_seen_at: "2026-12-18T10:00:00Z"
      synced_at: "2026-12-19T08:01:00Z"
      state: active                 # active | cancelled | missing
      also_in: []                   # [{calendar_id, id, etag}]
  - id: evt-q8m2c7de                # local-only
    summary: Write chapter 3
    start: { dateTime: "2026-12-22T14:00:00+01:00" }
    end:   { dateTime: "2026-12-22T16:00:00+01:00" }
    remote: null
```

Housekeeping list (moves to `remote`): `kind` (dropped), `id`, `etag`, `iCalUID`, `htmlLink`, `sequence`, `created`, `updated`, `recurringEventId`, `originalStartTime`, plus calendar-level `accessRole` and `calendar_id`.

Remote records are overwritten from Google on every changed sync (Google is truth). Only `id`, `ids`, `tags`, `notes`, `reschedules`, `remote.first_seen_at`, `remote.also_in` survive. Edits to body fields of a remote event are lost; to customise, use `tags`/`notes` or create a local event.

Title for display: `summary`, else `"(no title)"`. Never overwrite an existing `summary` with an absent one.

## Sync

1. **Token.** `execFile(gcloudPath, ['auth','application-default','print-access-token'], {timeout: 20s})` per sync run. Held in a local variable only. Never logged, persisted, or put in an error message.
2. **Calendars.** Setting: list of calendar IDs (default `primary`); a picker fed by `calendarList` (all 10 entries fit one page; handle `nextPageToken` anyway).
3. **Fetch.** Per calendar, `GET /calendar/v3/calendars/{id}/events` with `singleEvents=true&showDeleted=true&timeMin&timeMax&maxResults=250`, following `nextPageToken`. Window default: 90 days back, 365 forward (settings). `fetchJson(url, headers)` is injected so tests feed fixtures without a mock server.
4. **Reconcile** (pure function `reconcile(store, fetched, now) → {store, report}`), per fetched event:
   1. Match: `(calendar_id, id)` in `remote` or `also_in` → else dedup key → else new record. A second hit on the same dedup key adds to `also_in` and, if its `ids` differ, records the loser ID.
   2. Same `etag` → touch `synced_at` only.
   3. Otherwise compare `start`/`end` as instants (all-day compared by date string; all-day ↔ timed counts as a change). Different → append to `reschedules`. A timezone label change alone is not a reschedule. `sequence` is recorded but not trusted for detection.
   4. `status: cancelled` and a record exists → `remote.state: cancelled`, keep the body (cancelled payloads may be slim, e.g. no `summary`). Cancelled and no record → skip (a live sample returned 38 tombstones; importing them is noise).
   5. Otherwise overwrite body from Google, set `state: active`.
   6. After the pass: a record whose start lies inside the fetched window, whose calendar was fetched successfully, and that was not seen → `state: missing` (kept, never deleted). Seen again → `active`.
5. **Write.** Fetch first, then `vault.process(file, text => …)` re-parses the current file, runs `reconcile`, serialises. A manual edit during sync is not clobbered. Output sorted by start then `id` for stable diffs. Uses the `yaml` package (works in tests). Only the file's leading comment is preserved; per-event comments are lost on rewrite.
6. **Trigger.** On startup (delayed), command "Sync now", optional interval (default off).
7. **Report.** Notice: `+N new, M rescheduled, K cancelled, P possible duplicates`. Rescheduled titles listed.
8. **Errors → plain Notices** (verified live):

   | Response | Message |
   |---|---|
   | 401 `authError` / `required` | Run the `gcloud auth application-default login …` command |
   | 403 `accessNotConfigured` / `SERVICE_DISABLED` | Enable Calendar API on the quota project |
   | 403 `forbidden` | You lack `serviceusage.services.use` on the quota project |
   | 400 `INVALID_ARGUMENT` / `USER_PROJECT_DENIED` | Quota project does not exist |
   | 404 `notFound` | Calendar ID not found |
   | 429 / 5xx | One retry with backoff, then report |

Deferred (unverified): `syncToken` incremental sync and `410 Gone` handling. v1 does a windowed full fetch; the etag short-circuit keeps it cheap on the YAML side. Defensive parsing for cases not seen live: confirmed event without `summary`, `dateTime` in `Z`, missing `start.timeZone` (fall back to the response's calendar `timeZone`).

## References and backlinks

- Inline regex: `\[event::\s*(evt-[a-z2-7]{8})\s*\]`, ignoring fenced and inline code. Frontmatter: `event` / `events` via `metadataCache`.
- Index `Map<eventId, Set<path>>`, resolved through `ids` so merged IDs map to the canonical record. Built once at layout-ready; updated incrementally from `metadataCache.on('changed', (file, data))` (the `data` argument avoids re-reading the file), plus `rename` and `delete`. Unknown IDs are kept in a "dangling" list.
- **Insert command:** `SuggestModal` fuzzy-searching summary and date, nearest-to-today first; inserts `[event:: <id>]` at the cursor. In a property editor context it appends to `events`.
- **Agenda view** (`ItemView`): events by day, filters (calendar, local/remote, rescheduled, possible duplicates). Detail pane: body fields, reschedule history, "Open in Google Calendar" (`html_link`), and the notes that reference it (click opens the note; a "rescheduled since written" marker where applicable).
- **New local event** modal: summary, start, end or all-day, location, description. Writes `remote: null`.

## Chip rendering

The chip plugin compiles transforms with `new Function("return " + …)`, so transforms run in global scope and are synchronous. This plugin exposes `title(id): string | undefined` backed by an in-memory map built from the YAML. Rule to add by hand in the chip plugin's settings (this plugin does not edit another plugin's data):

- Regex: `\[event::\s*(evt-[a-z2-7]{8})\s*\]`
- Transform: `(_, id) => app.plugins.plugins['gcal-events']?.title(id) ?? id`

Known limits: chips can render before this plugin loads, so after load and each sync the plugin must force a re-render (candidates: `workspace.updateOptions()`; `previewMode.rerender(true)`; verify in the spike). Frontmatter property values are not text lines, so properties show the raw ID. Accepted.

## Plan

Size: a project. Pure core first, tested against real shapes.

0. **Spike (throwaway).**
   - Save one sanitised live `events.list` page as test fixtures (timed, all-day, recurring instance, full and slim cancelled).
   - Confirm `execFile gcloud` works from Obsidian launched from the Dock.
   - Confirm the chip transform can reach `app.plugins.plugins[...]`, and find the re-render trigger.
1. **Core, no Obsidian imports, `bun test`.** Schema split (body vs housekeeping), reconcile (every case in the sync section, including reschedule, cross-calendar dup, missing-in-window, slim cancelled, no summary, `Z`, no `timeZone`), ref parsing (frontmatter, inline, fenced-code ignored), YAML round-trip and stable ordering.
2. **Sync.** Auth, fetch with paging, settings (gcloud path, quota project, calendars, window, YAML path), error mapping, `vault.process` write, Notice report.
3. **References.** Backlink index, insert command, `title()` API, chip rule documented in the README.
4. **Agenda view, detail pane, new-local-event modal.**
5. **Polish.** Interval sync, setup instructions in the README, release workflow for `main.js`/`manifest.json`/`styles.css`.

Tooling: TypeScript, esbuild, bun (as in the chip plugin), `bun test`. One runtime dep: `yaml`. Repo layout: `src/{schema,reconcile,refs,store,sync,main,view}.ts`. Pure modules do not import `obsidian`.

## Left to the builder

- Plugin id (proposed: `gcal-events`) and repo name.
- Exact gcloud autodetect paths and the settings UI layout.
- Agenda visual design.
- Re-render mechanism for chips (spike output decides).

## Calls made without being asked

- Local `evt-` IDs instead of Google IDs or `iCalUID` in notes.
- Event body is Google's resource verbatim; no `title`, no `aliases`.
- `showDeleted=true` but cancelled tombstones for unknown events are skipped.
- `missing` state instead of deletion.
- Fuzzy duplicates reported, never merged.
- Windowed full fetch in v1, `syncToken` deferred.
- `yaml` package rather than Obsidian's `parseYaml`, so logic is testable and comments survive.
- Chip rule documented, not auto-installed.
