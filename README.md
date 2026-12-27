# Google Calendar Events for Obsidian

Syncs Google Calendar into one YAML file in your vault, shows it as a month map beside a written page for the day, lets you cite an event from any note, and shows every note and task that cites a given event. Sync is read-only: nothing is ever written to Google.

- Events live in `Calendar/events.yaml` (path configurable), one record per real-world event.
- Notes reference events by a stable local ID (`evt-k3f9x2ab`), so a reference survives renames, reschedules and de-duplication.
- Rescheduled events keep their history.
- You can also create local-only events that never leave the vault.

Desktop only (`isDesktopOnly: true`, Obsidian 1.4.0 or newer). Sync runs the `gcloud` command line tool to get an access token, which needs Node and a local process; that does not exist on mobile.

## Changes in 0.9.0

- A meeting with tasks shows how many are done beside its name, such as **1/4** and a round check, without opening it. It turns grey once all are done.
- Closed meetings no longer list their tasks. Open a meeting to see and tick them.

## Changes in 0.8.1

- Dots on the month map no longer overflow on busy days: more than four meetings show as three dots and a **+**.
- An open task on a later meeting of a busy day now always gets its dot.

## Changes in 0.8.0

- The **Week** and **Month** views are replaced by one view: a small month map with a dot per meeting (your accent colour when it has open tasks, grey otherwise), **Still to prepare this week**, and the selected day written out meeting by meeting.
- There is no hour grid any more, so overlapping meetings are listed one after another and there is no current-time line.
- The event detail panel is now inside the open meeting on the day page.

## Changes in 0.6.2

- The macOS 24-Hour Time switch is followed. Windows and Linux keep 24-hour times.
- Hour labels on a 12-hour clock no longer start with a zero.
- **Create meeting note** tries another name when a note differs only in letter case.
- **Last time** still loads if you change the view while a sync is running.
- Long event titles are no longer cut in the middle of an emoji.

## Changes in 0.6.1

- Dates and times in the calendar follow your regional settings (on macOS, including a region that differs from the app's language). Notes keep ISO dates.

## Changes in 0.6.0

- Recurring meetings show **Last time**: the earlier occurrence's still-open tasks and its notes.

## Changes in 0.5.0

- **Create meeting note** in the event detail: one click makes a note linked to the event, so every checkbox in it is a task of that event.
- New command **Link current meeting**: inserts a reference to the meeting you are in.

## Changes in 0.4.0

- Declined events are drawn hollow with a struck-through title, and the detail panel says so.
- The detail panel has **Join** buttons for an event's video meeting (Zoom, Google Meet).

## Changes in 0.3.0

- The calendar toolbar has a **Sync** button and a status text (Syncing…, Synced 5 min ago, Sync failed: …, Set up Google Calendar).
- Errors are shown as plain sentences that say what to do, in the toolbar (hover for details); automatic syncs no longer pop a notice for every failed tick.
- Events load as soon as the plugin is configured: no restart needed after entering the gcloud path and quota project.
- A missing or non-executable gcloud is reported as such instead of as a sign-in problem.
- The detail panel's **Notes** list opens a note at the line that references the event, with a short preview of that line.
- Tasks in the detail panel have a working checkbox: it ticks or unticks the task in the note (only the checkbox character; your tasks plugin adds any done date).

## Changes in 0.2.1

- Fixes the calendar view failing to open (`Cannot read properties of undefined (reading 'setText')`).

## Changes in 0.2.0

- New week and month calendar views with a detail panel: title, when, creator, organizer, description (HTML rendered safely), Copy ID, Open in Google Calendar, Tasks and Notes.
- Checkbox tasks linked to events: a line with `[event:: evt-…]`, or every checkbox in a note whose `event`/`events` property references the event. They are listed in the detail panel, and an event with tasks shows a task icon in the grid.
- Only a window around the visible range (visible days ± 14 days) is fetched, loaded lazily as you navigate.
- Events are refreshed every 5 minutes (new default). Installs that had the interval at 0 are moved to 5 once; set it to 0 again to turn it off.
- Removed the settings `pastDays` and `futureDays`; old values are ignored.
- Removed the agenda's reschedule and duplicate UI (filters, history, markers). The store still records reschedules, and sync notices still count them and possible duplicates.

## Install

Copy `main.js`, `manifest.json` and `styles.css` from a release into `<vault>/.obsidian/plugins/gcal-events/` and enable the plugin. To build from source: `bun install && bun run build`.

## One-time Google setup

You need the [gcloud CLI](https://cloud.google.com/sdk/docs/install) and a Google Cloud project (any project you can use as a quota project, with the Google Calendar API enabled on it and the `serviceusage.services.use` permission for you). The plugin has no OAuth client of its own; it uses your gcloud Application Default Credentials.

Run once in a terminal:

```
gcloud auth application-default login --scopes=https://www.googleapis.com/auth/calendar.readonly,https://www.googleapis.com/auth/cloud-platform
```

then

```
gcloud auth application-default set-quota-project <PROJECT>
```

Then, in the plugin settings, set **Quota project** to the same `<PROJECT>`.

You can also sign in from the plugin. When a sync finds you signed out, click **Sign in with Google** in the calendar (or the toolbar status, or the failure notice): the plugin runs that same `login` command, gcloud opens your browser, and you sign in there. A sync follows. The plugin reads nothing from the command's output and never sees your password. Turn on **Sign in automatically** to have the browser open by itself when a sync finds you signed out; it does so once, then waits until a sync has succeeded before doing it again.

Obsidian launched from the Dock (macOS) or a desktop launcher has a thin `PATH`, so a bare `gcloud` is not found. The **gcloud path** setting must be an absolute path. Run `which gcloud` in a terminal and paste the result, or press **Detect**, which checks `/opt/homebrew/bin/gcloud`, `/usr/local/bin/gcloud`, `~/google-cloud-sdk/bin/gcloud` and `/opt/homebrew/share/google-cloud-sdk/bin/gcloud`.

## Settings

| Setting | Default | Meaning |
|---|---|---|
| gcloud path | auto-detected on first run, else empty | Absolute path to `gcloud`. |
| Quota project | empty | Sent as `X-Goog-User-Project`. |
| Events file | `Calendar/events.yaml` | Vault-relative path of the YAML store, ending in `.yaml` or `.yml` (no leading `/`, no `..`). A new path takes effect when you leave the field, press Enter or close settings. Created on first sync or first local event. Moving or renaming it inside Obsidian updates this setting; if it disappears otherwise, sync stops and asks you to fix the path instead of starting a new file. |
| Sync interval (minutes) | `5` | Re-fetches every date range loaded this session. `0` = off. Whole numbers only. Takes effect immediately, no reload. |
| Sync on startup | on | 5 seconds after Obsidian finishes loading, fetch the current week ± 2 weeks; a calendar tab restored at startup also gets its visible days ± 14 days as soon as the events file has been read. Off: nothing is fetched automatically at startup; the first fetch happens on the next calendar navigation or interval tick. |
| Sign in automatically | off | Open Google sign-in in the browser when a sync finds you signed out. |
| Calendars | `primary` | Comma-separated calendar IDs. **Load my calendars** lists your calendars with toggles. |

There is no fixed sync window. The plugin fetches by date range (local days, midnight to midnight) and remembers, for the current session only, which ranges it has fetched:

- **Startup:** the current week (Monday to Sunday) ± 14 days. Nothing syncs until Obsidian has finished loading and the plugin has read the events file; a request made earlier (a calendar tab restored at startup) is held until then, and dropped if **Sync on startup** is off. **Sync now** pressed that early shows "still loading".
- **Calendar view:** the days on the month map (whole weeks) ± 14 days. Only the days not fetched yet are requested, one sync per gap, so stepping one month ahead fetches only what the previous one did not cover. Requests made while a sync runs are merged: only the latest one is fetched. If a gap fails, the remaining gaps are not attempted until the view asks again. A gap where one calendar failed is still written for the calendars that succeeded, but it is not counted as fetched, so the view requests it again on the next navigation.
- **Interval:** every range fetched this session is fetched again, one after another, stopping at the first failure (a calendar failing counts). The cost of each tick grows with the number of separate ranges fetched this session (adjacent ranges merge into one). A failure, such as a broken login, shows in the calendar toolbar, not as a notice. Before anything is fetched, an interval run fetches today − 14 days to today + 15 days.
- **Sync now** (command): today − 14 days to today + 15 days.
- **Sync button** (calendar toolbar): the visible days ± 14 days, fetched again even if already fetched this session.
- **Settings:** about 1 second after **gcloud path**, **Quota project** or **Calendars** last changed, or after a new **Events file** path is committed (leaving the field, pressing Enter, or closing settings; never while you type), and if the settings are complete: the ranges fetched so far are forgotten and the calendar's visible days ± 14 days are fetched again, quietly. No restart is needed after the first setup, and a failure caused by the old settings is replaced by the new result. With several calendar tabs open, one of them is fetched right away and the others on their next navigation.

Changing **Events file** or **Calendars** clears the fetched ranges: the next calendar navigation fetches its range again, and an interval tick, with nothing fetched, fetches today − 14 days to today + 15 days. Old `pastDays`/`futureDays` values in `data.json` are ignored.

Startup sync only runs when both **gcloud path** and **Quota project** are set. Startup, view, settings and interval syncs are quiet: they show a notice only when something changed; failures and missing settings show only in the calendar toolbar's status. A tick that overlaps a running sync is skipped. **Sync now** and the toolbar **Sync** button show exactly one notice: the change report, the failure, or, when some calendars failed, both in one notice. Very small intervals are a bad idea: every run spawns `gcloud` for a fresh token and fetches every calendar for every loaded range, so you will burn through Google API quota for no gain. Delays above about 24.8 days (35,791 minutes) are capped at that limit.

## Commands

Command palette names are prefixed with "Google Calendar Events:".

| Command | What it does |
|---|---|
| Sync now | Syncs today − 14 days to today + 15 days and shows the result, or what went wrong, as a notice. |
| Open calendar | Opens the calendar view in a tab (or reveals it if one is open). The same view opens from the calendar icon in the left ribbon ("Open calendar"). The command ID is still `gcal-events:open-agenda`, so existing hotkeys keep working. |
| New local event | Form for a local-only event: title, all day, start, end, location, description. End defaults to 30 minutes after the start (timed) or the start day (all day). |
| Link current meeting | Inserts `[event:: <id>]` for the timed event running now or starting within 10 minutes; if several, pick one. Declined, cancelled and missing events are skipped. |
| Insert event reference | Pick an event by name and insert `[event:: <id>]` at the cursor (replacing any selection). Every search word must appear in the title or location; nearest to today first, at most 50 shown. |
| Add event to note properties | Pick an event and add its ID to the active note's `events` property (a list; duplicates are skipped). |

### Calendar view

On the left, a month map and **Still to prepare this week**; on the right, one day written out meeting by meeting. Above the day are the sync status and the **Sync** button (circular arrows, "Sync now"). Only the days on the month map ± 14 days are fetched (see above), and the interval sync re-fetches those ranges every **Sync interval** minutes (5 by default). Times are shown in your computer's time zone. In a narrow pane the month, the day and the list are stacked.

- **Sync button:** fetches the visible days ± 14 days again. While any sync runs (yours, startup, navigation, settings or interval) the arrows spin (no animation when the system asks for reduced motion) and the button is greyed out and disabled; it is also disabled while Obsidian is still loading.
- **Status:** `Loading…` until Obsidian has finished loading, then `Not synced yet`, `Syncing…`, or `Synced just now` / `Synced 5 min ago` / `Synced today 14:05` / `Synced Mon 14:05` (updated every minute). After a failure it shows `Sync failed:` and a short reason in red; the details are in its tooltip (hover) and, when the month shown has no events, in a message in place of the day. Screen readers hear a failure, a setup problem, and the recovery from one, plus the result of a sync you start with **Sync** or **Retry**; quiet syncs (startup, navigation, interval) and the minute-by-minute age are not announced. A reason that needs a settings change (gcloud path, quota project, calendar ID) opens the plugin settings when clicked; any other failure syncs again when clicked. With the gcloud path or quota project empty, or an invalid **Events file** path, it reads `Set up Google Calendar` (or `Fix the events file path`) and opens the settings.
- **Empty states:** when the month shown has no events and setup is missing, the last sync failed, or nothing was synced yet this session, a message stands in place of the day with a button: **Open settings**, **Retry** or **Sync now**. While a sync runs and those days have not been fetched yet this session, it reads "Loading events from Google Calendar…". With events shown, a setup or sync problem appears as a banner above the day.
- **Month map:** weeks start on Monday. Each day has one dot per meeting: purple (your theme's accent colour) when the meeting still has open tasks (its own, or before it is over, those left from last time), grey when nothing is owed; a day with more than four shows three, those with open tasks first, and a **+**. All-day events get a dot only when they have open tasks. Today's number sits in an accent circle and this week is shaded. Click a day, or move with the arrow keys, to read it; **‹** and **›** step a month and **Today** returns.
- **Still to prepare this week:** the rest of this week's meetings that have open tasks, with how many. Clicking one opens it.
- **The day:** meetings in time order with their start and end, the free time between them (30 minutes or more), and for a running one how long is left. One meeting is open: today the one running (with the most open tasks) or else the next one; on other days the first that owes something. Click a title, or Tab to it and press Enter, to open or close it. A meeting with tasks shows how many are done (such as **1/4** and a round check, grey once all are); open it to see and tick them. A running meeting keeps its join buttons when closed.
- **The open meeting:** **Location**, **Response: Declined** (on a calendar someone shares with you this is the owner's answer), **Status** (local or removed events), join buttons for the video meeting (**Join Zoom**, **Join Google Meet** or **Join meeting**: taken from the event's conference data, plus Zoom links written in its location or description), **Create meeting note** (see below), **Tasks**, **Notes**, **Last time**, the description, **Creator**, **Organizer**, **Open in Google Calendar** (remote events with an `https` link) and **Copy ID**. An HTML description is sanitized: images, frames, scripts, styles and forms are removed, links open in your browser, and only `http`, `https` and `mailto` links stay clickable. A plain-text description keeps its line breaks.
- **Look:** each calendar gets one colour of the theme palette (picked from its calendar ID) as a dot beside the title; local events are green. Declined meetings are struck through, and declined, local and removed ones have a hollow dot and say so in words. Cancelled events are not shown. All colours come from the active Obsidian theme, so light, dark and custom themes apply.
- **Last time:** for a recurring event, the latest earlier occurrence that has open tasks or notes is listed, with its date. Its checkboxes work like the others. Opening a recurring event fetches from about seven weeks before it, so weekly and monthly meetings are covered; less frequent ones show only what was fetched before.
- **Meeting note:** **Create meeting note** makes a note named after the title and date, in the folder where Obsidian puts new notes, with `event`, `date` and `attendees` properties, and opens it. Once a note has this event in its `event` property, the button reads **Open meeting note** and opens it, even after a rename.
- **Tasks:** the checkbox tasks linked to the event (see [Referencing events](#referencing-events)), each with a checkbox, its text and its note. Clicking the text opens the note at that line. Ticking or unticking the checkbox (click it, or Tab to it and press Space) changes only that one character in the note, `[ ]` to `[x]` or back (`[X]` counts as done). Nothing else is written: no done date, no recurrence handling. If you use a tasks plugin that adds a `[done:: …]` stamp or advances recurring tasks when a checkbox changes, that plugin does it. If the line changed since the calendar last read the note (edited, moved or deleted), nothing is written, a notice says so and the list is refreshed.
- **Notes:** one row per line that references the event inline, showing the note name, `:` and the line number, with a short preview of that line below (the reference itself left out). Clicking a row opens the note at that line. A note that references the event only through its `event`/`events` property gets one row without a line number and opens normally. A reference on a line already listed under **Tasks** is not repeated.

## Referencing events

- Inline: `[event:: evt-k3f9x2ab]`. Whitespace after `::` and before `]` is allowed. References inside fenced code blocks and inline code are ignored.
- Properties: `event` or `events`, each a string or a list of IDs. No other property name is read.

```yaml
---
events: [evt-k3f9x2ab, evt-q8m2c7de]
---
```

An ID is `evt-` plus 8 characters from `a-z` and `2-7`. If two records are merged by de-duplication, the merged-away ID still resolves to the surviving record, so no reference breaks. The backlink index is built once when the workspace loads and then updated as notes change, are renamed or deleted.

### Tasks

A checkbox list item (`- [ ]` open, `- [x]` done; also `*`, `+` and numbered lists, nested or not) is a task of an event when:

- the line contains an inline `[event:: …]`, which links just that task; or
- the note's `event`/`events` property references the event: then every checkbox in the note is a task of that event, with or without an inline reference. A checkbox that also has an inline reference to another event is a task of both.

As for note references, references inside code are ignored. An inline reference on a line that is not a checkbox stays a plain note reference.

## Titles instead of IDs (chip rule)

The plugin exposes `title(id)`, which returns the event title (or `(no title)`), or `undefined` for an unknown ID. It does not edit other plugins' settings. To render titles in place of IDs, add this rule by hand in the settings of the `obsidian-chip-annotations` plugin:

- Regex: `\[event::\s*(evt-[a-z2-7]{8})\s*\]`
- Transform: `(_, id) => app.plugins.plugins['gcal-events']?.title(id) ?? id`

Known limits:

- The chip plugin compiles transforms with `new Function("return " + …)`, so the transform runs in global scope and must be synchronous. That is why it reaches the plugin through `app.plugins.plugins`.
- Chips can render before this plugin has loaded. After the store loads and after each sync, the plugin calls `workspace.updateOptions()` and re-renders open Reading-mode notes (`previewMode.rerender(true)`). Whether that refreshes chips reliably has **not been verified in Obsidian**. If titles do not appear, reload the note or restart Obsidian.
- Property values are not text lines, so properties always show the raw ID.

## The YAML store

```yaml
version: 1
events:
  - id: evt-k3f9x2ab
    ids: []                  # merged-away IDs, still resolve
    summary: Team sync       # event body: Google's Event resource, verbatim field names
    start: { dateTime: "2026-12-21T10:00:00+01:00", timeZone: Europe/Bratislava }
    end:   { dateTime: "2026-12-21T10:30:00+01:00", timeZone: Europe/Bratislava }
    tags: []                 # yours, never overwritten by sync
    notes: ""                # yours
    reschedules: []          # appended by sync
    remote:                  # null for local events
      source: google_calendar
      calendar_id: you@example.com
      id: <google event id>
      state: active          # active | cancelled | missing
      ...
  - id: evt-q8m2c7de         # local-only event
    summary: Write chapter 3
    start: { dateTime: "2026-12-22T14:00:00+01:00" }
    end:   { dateTime: "2026-12-22T16:00:00+01:00" }
    remote: null
```

- **Body.** The event is Google's Event resource with Google's own field names (`summary`, `start`, `end`, `attendees`, `reminders`, `conferenceData`, …). Anything Google adds later passes through. Server housekeeping moves into `remote`: `kind` (dropped), `id`, `etag`, `iCalUID`, `htmlLink`, `sequence`, `created`, `updated`, `recurringEventId`, `originalStartTime`.
- **Envelope** (snake_case, owned by this plugin): `id`, `ids`, `tags`, `notes`, `reschedules`, `remote`.
- **`remote` keys:** `source`, `calendar_id`, `id`, `ical_uid`, `etag`, `sequence`, `html_link`, `created`, `updated`, `recurring_event_id`, `original_start_time`, `access_role`, `calendar_time_zone`, `first_seen_at`, `synced_at`, `state`, `also_in`.
- Records are sorted by start instant, then `id`. Only a comment block at the very top of the file survives a rewrite; comments elsewhere are lost.
- Sync never deletes a record. A remote event that Google cancels gets `remote.state: cancelled`; one that disappears from Google inside the date range being synced gets `missing`, and goes back to `active` if it reappears. Cancelled events Google reports that the store has never seen are skipped.
- A title is never lost: if Google sends a changed event with no `summary`, the existing one is kept. The display title is `summary`, else `(no title)`.

### Remote events are overwritten

When Google's `etag` for a remote event changes, the record is replaced from Google. **Only `id`, `ids`, `tags`, `notes`, `reschedules` and `remote.first_seen_at` survive** (plus `remote.also_in`, which sync itself maintains). Edits you make to other fields of a remote event are lost on the next change. Put your own data in `tags` and `notes`, or create a local event.

## Rescheduling and de-duplication

- **Reschedule detection.** On a changed etag, `start` and `end` are compared as instants (all-day events by date; all-day to timed counts as a change). If they differ, an entry `{at, from, to}` is appended to `reschedules`. A time zone label change alone is not a reschedule.
- **Dedup key.** `iCalUID` plus the instant of `originalStartTime` for a recurring instance (empty otherwise). The same event on two calendars becomes one record: `remote` points at the preferred copy (calendar owner role, then your primary calendar, then first seen) and the others are listed in `remote.also_in`. Events without an `iCalUID` are only matched by calendar and Google ID.
- **Possible duplicates.** Active events with the same summary and start instant but different dedup keys are never merged. They are counted in the sync notice, computed in memory and not stored. The calendar shows both events.

A sync notice reads like `+2 new, 1 rescheduled (Team sync), 0 cancelled, 0 missing, 1 possible duplicates`.

## Local events

A local event has `remote: null`, the same schema and the same `evt-` IDs. Sync never reads, changes or removes it, and nothing is ever sent to Google. Besides the form, you can write any Google Event field by hand in the YAML (attendees, reminders, and so on). In the calendar, local events are green with a dashed outline.

## Security and privacy

- The plugin is read-only: scope `calendar.readonly`.
- The access token is read for each sync by running `gcloud auth application-default print-access-token` (20 second timeout), held in one local variable, and sent only as the `Authorization` header to `www.googleapis.com`. It is never stored, logged, or put in an error message, a note or the YAML. When `gcloud` fails, its output is discarded rather than reported.
- `events.yaml` holds your event details, including attendee emails and descriptions. Treat it like any other note if your vault is synced or shared.

## Errors

Sync problems are shown as a short reason in the calendar toolbar (details on hover and in the empty-state message), and as one notice when you started the sync yourself (**Sync now** or the **Sync** button). For example: Google sign-in needed, with the `login` command to run (401, or gcloud could not get a token); gcloud not found at the configured path; the Calendar API is not enabled on the quota project (403); no permission to use the quota project (`serviceusage.services.use`, 403); quota project not found (400); a calendar ID in settings was not found (404); can't reach Google Calendar (offline). A 429 or 5xx response is retried once. If the YAML file is not valid, sync aborts and leaves it unchanged; the message names the line and column the parser stopped at. If one calendar fails, the others still sync, the status names the calendars that failed, and a calendar that failed is not used to mark events `missing`. Unexpected internal errors show a generic message and are logged to the developer console (Ctrl/Cmd+Shift+I).

## Known limits

- Full fetch of each date range every time; no `syncToken` incremental sync. The etag check keeps rewrites cheap, not the requests.
- Fetched ranges are not remembered across restarts; events outside the ranges fetched this session stay in the YAML as they were.
- Recurring events are stored as expanded instances inside the fetched ranges; RRULE masters are not stored.
- No write-back, invites or RSVP; one Google account (the one gcloud is logged into); no mobile.
- Events moved between calendars are not tracked as such.
- Chip re-rendering is unverified (see above), and properties never show titles.

## If gcloud stops working

If gcloud's built-in client ever loses Calendar scope, the fallback would be the calendar's secret iCal URL. It is **not implemented**; it has no etag, no incremental sync, thinner metadata, and an admin can disable it.
