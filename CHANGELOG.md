# Changelog

Each version's section is also the text of its GitHub release.

## 0.9.0 - 2026-12-27

- A meeting with tasks shows how many are done beside its name, such as **1/4** and a round check, without opening it. It turns grey once all are done.
- Closed meetings no longer list their tasks. Open a meeting to see and tick them.

## 0.8.1 - 2026-12-19

- Dots on the month map no longer overflow on busy days: more than four meetings show as three dots and a **+**.
- An open task on a later meeting of a busy day now always gets its dot.

## 0.8.0 - 2026-12-19

- The **Week** and **Month** views are replaced by one view: a small month map with a dot per meeting (your accent colour when it has open tasks, grey otherwise), **Still to prepare this week**, and the selected day written out meeting by meeting.
- There is no hour grid any more, so overlapping meetings are listed one after another and there is no current-time line.
- The event detail panel is now inside the open meeting on the day page.

## 0.7.0 - 2026-12-19

- **Sign in with Google** from the calendar when a sync finds you signed out, plus an optional **Sign in automatically** setting (off by default).
- Setup and sync problems show above your events, with the login command and buttons.
- The event detail shows time, location and join buttons first, then tasks and notes, then the description.
- Fixes week day numbers and all-day bars being squeezed out of sight, and makes short and side-by-side events readable.
- Narrow panes get a 3-day week and a month of dots with a list for the picked day.

## 0.6.2 - 2026-12-19

- The macOS 24-Hour Time switch is followed. Windows and Linux keep 24-hour times.
- Hour labels on a 12-hour clock no longer start with a zero.
- **Create meeting note** tries another name when a note differs only in letter case.
- **Last time** still loads if you change the view while a sync is running.
- Long event titles are no longer cut in the middle of an emoji.

## 0.6.1 - 2026-12-19

- Dates and times in the calendar follow your regional settings (on macOS, including a region that differs from the app's language). Notes keep ISO dates.

## 0.6.0 - 2026-12-19

- Recurring meetings show **Last time**: the earlier occurrence's still-open tasks and its notes.

## 0.5.0 - 2026-12-19

- **Create meeting note** in the event detail: one click makes a note linked to the event, so every checkbox in it is a task of that event.
- New command **Link current meeting**: inserts a reference to the meeting you are in.

## 0.4.0 - 2026-12-19

- Declined events are drawn hollow with a struck-through title, and the detail panel says so.
- The detail panel has **Join** buttons for an event's video meeting (Zoom, Google Meet).

## 0.3.0 - 2026-12-19

- The calendar toolbar has a **Sync** button and a status text (Syncing…, Synced 5 min ago, Sync failed: …, Set up Google Calendar).
- Errors are shown as plain sentences that say what to do, in the toolbar (hover for details); automatic syncs no longer pop a notice for every failed tick.
- Events load as soon as the plugin is configured: no restart needed after entering the gcloud path and quota project.
- A missing or non-executable gcloud is reported as such instead of as a sign-in problem.
- The detail panel's **Notes** list opens a note at the line that references the event, with a short preview of that line.
- Tasks in the detail panel have a working checkbox: it ticks or unticks the task in the note (only the checkbox character; your tasks plugin adds any done date).

## 0.2.1 - 2026-12-19

- Fixes the calendar view failing to open (`Cannot read properties of undefined (reading 'setText')`).

## 0.2.0 - 2026-12-18

- New week and month calendar views with a detail panel: title, when, creator, organizer, description (HTML rendered safely), Copy ID, Open in Google Calendar, Tasks and Notes.
- Checkbox tasks linked to events: a line with `[event:: evt-…]`, or every checkbox in a note whose `event`/`events` property references the event. They are listed in the detail panel, and an event with tasks shows a task icon in the grid.
- Only a window around the visible range (visible days ± 14 days) is fetched, loaded lazily as you navigate.
- Events are refreshed every 5 minutes (new default). Installs that had the interval at 0 are moved to 5 once; set it to 0 again to turn it off.
- Removed the settings `pastDays` and `futureDays`; old values are ignored.
- Removed the agenda's reschedule and duplicate UI (filters, history, markers). The store still records reschedules, and sync notices still count them and possible duplicates.

## 0.1.0 - 2026-12-18

- First release: read-only sync of Google Calendar into `Calendar/events.yaml`, on startup, on an interval or on demand.
- Reference events from notes inline (`[event:: evt-…]`) or with `event`/`events` properties, and see the notes that cite an event.
- Agenda view, local-only events, and commands to insert a reference.
- Rescheduled events keep their history, and the same event on several calendars becomes one record.
