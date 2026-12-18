# Calendar view (week + month) — design

Replaces the agenda list from the 0.1.0 design. The rest of `2026-12-18-gcal-events-obsidian-design.md`
(schema, reconcile, store, refs, local events, auth) stays binding; this document only changes the view,
the detail pane, and the sync window.

## Intent
Look at Google Calendar events inside Obsidian the way Google Calendar shows them (week grid, month grid),
click one to see what matters, and trace it to the notes that cite it.

## Decisions (user-stated)
- Week and month views that resemble Google Calendar (reference screenshots: Monday-first week with an hour
  gutter, today as a filled circle, red now-line, pale past events; month grid of 5–6 week rows with dot-and-time
  chips and filled all-day bars).
- Detail shows only: event name, When, Creator, Organizer, and the description rendered as HTML. Creator and
  Organizer are shown as a person (display name and email), never as JSON. Reminders and every other raw field
  are not shown. "Copy ID" and "Open in Google Calendar" stay.
- Rescheduled and possible-duplicate filters/markers are removed from the UI. Reconcile still records
  `reschedules` and merges duplicates internally.
- Fetch only the viewed range plus 2 weeks in every direction. Fetch further weeks lazily as the user navigates, so
  a 2-week margin is always loaded. Poll the API every 5 minutes (default) to pick up new/changed events and
  reconcile states.
- Colours align with the active Obsidian theme: only Obsidian CSS variables (`--background-*`, `--text-*`,
  `--interactive-accent`, `--color-red/orange/yellow/green/cyan/blue/purple/pink`, `--divider-color`, `--radius-*`,
  `--size-*`, `--font-*`). No hard-coded hex colours; light and dark themes both work.

## Decisions (mine, proposals the user can overrule)
- Week starts Monday. Times render in the machine's local time zone.
- Detail opens in a panel docked at the right of the view (closable); narrow views stack it below.
- Notes that reference the event stay in the detail panel (core feature: trace back from event to notes).
- Description: Google descriptions are untrusted HTML or plain text. If it contains a tag it goes through Obsidian's
  `sanitizeHTMLToDom` (scripts/styles/handlers stripped); links get `target=_blank rel=noopener` and open externally.
  Otherwise it is shown as plain text with line breaks. Never `innerHTML` with raw text.
- Cancelled events are hidden (Google hides them). `missing` events are drawn faded. Local events get a dashed
  outline and the green theme colour.
- Event colour: per calendar, hashed from `remote.calendar_id` over the 8 Obsidian palette colours; local events use
  green. Past events are drawn faded (as in the screenshots); today's date is an accent-filled circle.
- Multi-day all-day events: a spanning bar in the week all-day row; in the month grid a chip on each covered day
  (supersedes the 0.1.0 "first day only" limit).
- Overlapping timed events in a day column sit side by side (Google layout).
- Hours shown 00:00–24:00; the grid scrolls and opens scrolled so the earliest event of the week (or 07:00) is at top.

## Fetch model
- `Range = { from: string; to: string }` of local dates `YYYY-MM-DD`, `to` exclusive.
- The view reports its visible range (week: 7 days; month: the 5–6 week grid). Needed range = visible ± 14 days.
- The plugin tracks `loaded: Range[]` (merged, sorted). `ensureLoaded(needed)` fetches only the parts of `needed`
  not in `loaded`, one sync per gap, through the existing guarded `sync()`, with the gap's local-midnight instants as
  `timeMin/timeMax` and as reconcile `windowStart/windowEnd`. A successful sync adds its range to `loaded`.
  Failed syncs add nothing. Requests made while a sync runs are coalesced (latest needed range wins).
- Poll: every `syncIntervalMinutes` (default 5) re-fetch every range in `loaded` (silent unless something changed).
  Startup: ensureLoaded(today's week ± 14 days) after layout-ready.
- `pastDays`/`futureDays` settings are removed (old values in data.json are ignored).
- Events outside fetched ranges stay in the YAML untouched (reconcile only marks `missing` inside its window).

## Non-goals
Day view, creating or editing events from the grid, drag and drop, per-calendar visibility toggles, search.

## Event-linked tasks (added by the user)
A Markdown task line (`- [ ] …` / `- [x] …`, also `*`/`+`/numbered lists, nested) in any note that contains
`[event:: evt-…]` is a task connected to that event. The detail panel shows them in a "Tasks" block (checkbox state,
text, note, click opens the note at the line). Events with at least one linked task show a check-circle icon in the
week and month views (green when all linked tasks are done). Refs in code fences/inline code are ignored, as for
note references. A ref on a non-task line remains a plain note reference.

If a note is connected to an event through its `event`/`events` properties, every checkbox in that note is a task of
that event (with or without an inline ref). A checkbox that also carries an inline ref to another event is a task of
both events.
