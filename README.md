# Google Calendar Events for Obsidian

See your Google Calendar inside Obsidian and connect meetings to your notes and tasks.

- A month map and a written day, with join links and each meeting's task progress.
- Link any note or checkbox to a meeting.
- Events are kept in a YAML file in your vault (`Calendar/events.yaml`).
- Read-only: nothing is ever written to Google.

Desktop only, Obsidian 1.4.0 or newer. What changed in each version is in the [changelog](CHANGELOG.md) and on the [releases page](https://github.com/petereon/obsidian-gcal/releases).

## Install

With [BRAT](https://github.com/TfTHacker/obsidian42-brat): run **Add a beta plugin for testing** and enter `petereon/obsidian-gcal`.

By hand: copy `main.js`, `manifest.json` and `styles.css` from a [release](https://github.com/petereon/obsidian-gcal/releases) into `<vault>/.obsidian/plugins/gcal-events/`, then enable the plugin.

## Set up Google access

The plugin signs in through the [gcloud CLI](https://cloud.google.com/sdk/docs/install). You also need a Google Cloud project with the Google Calendar API enabled, on which you have the `serviceusage.services.use` permission.

1. Sign in:

   ```
   gcloud auth application-default login --scopes=https://www.googleapis.com/auth/calendar.readonly,https://www.googleapis.com/auth/cloud-platform
   ```

2. Set the quota project:

   ```
   gcloud auth application-default set-quota-project <PROJECT>
   ```

3. In the plugin settings, set **Quota project** to the same `<PROJECT>`, and check **gcloud path**. It must be a full path: press **Detect**, or paste the output of `which gcloud`.

Events load once both are set. If you are signed out later, click **Sign in with Google** in the calendar.

## Settings

| Setting | Default | What it does |
|---|---|---|
| gcloud path | detected on first run | Full path to `gcloud`. |
| Quota project | empty | Your Google Cloud project ID. |
| Events file | `Calendar/events.yaml` | Where events are stored. Must end in `.yaml` or `.yml`. |
| Sync interval (minutes) | `5` | How often events are refreshed. `0` turns it off. |
| Sync on startup | on | Sync shortly after Obsidian opens. |
| Sign in automatically | off | Open Google sign-in in the browser when a sync finds you signed out. |
| Calendars | `primary` | Calendar IDs, comma-separated. **Load my calendars** lets you pick from a list. |

## The calendar

Open it from the calendar icon in the left ribbon, or with **Open calendar**.

- **Month map:** one dot per meeting, in your accent colour when it still has open tasks. Click a day to read it.
- **Still to prepare this week:** the meetings ahead that have open tasks.
- **The day:** meetings in order, with the free time between them. A meeting with tasks shows how many are done, such as **1/4** and a round check.
- **An open meeting:** join buttons, tasks you can tick, notes that reference it, what was left open last time (for recurring meetings), the description and a link to Google Calendar. **Create meeting note** makes a note already linked to the meeting.

Events sync as you move around the calendar. The **Sync** button refreshes the days you are looking at.

## Commands

| Command | What it does |
|---|---|
| Open calendar | Opens the calendar. |
| Sync now | Syncs the two weeks either side of today. |
| Link current meeting | Inserts a reference to the meeting happening now or about to start. |
| Insert event reference | Search for any event and insert a reference to it. |
| Add event to note properties | Links the whole note to an event. |
| New local event | Creates an event that stays in your vault and is not sent to Google. |

## Linking notes and tasks

In a line of text:

```markdown
Agenda for Friday [event:: evt-k3f9x2ab]
- [ ] Send the numbers [event:: evt-k3f9x2ab]
```

Or for a whole note, in its properties (`event` or `events`):

```yaml
---
events: [evt-k3f9x2ab, evt-q8m2c7de]
---
```

A checkbox belongs to a meeting when its line has the reference, or when the note's properties do. Ticking it in the calendar changes only the checkbox in your note.

An ID keeps working when the event is renamed or moved.

### Showing titles instead of IDs (optional)

With the [`obsidian-chip-annotations`](https://github.com/petereon/obsidian-chip-annotations) plugin, add a rule in its settings:

- Regex: `\[event::\s*(evt-[a-z2-7]{8})\s*\]`
- Transform: `(_, id) => app.plugins.plugins['gcal-events']?.title(id) ?? id`

If titles do not appear, reload the note. Properties always show the ID.

## Your data

> **Sync overwrites your edits to Google events.** When an event changes in Google, its record is replaced. Only `tags` and `notes` (and the plugin's own ID and history fields) are kept, so put your own information there.

- Sync never deletes records. Cancelled events are hidden.
- The events file contains event details, including attendee email addresses and descriptions. Keep that in mind if your vault is shared or synced.
- The plugin has read-only calendar access. It never stores or logs your access token.

## Troubleshooting

The calendar's status line says what went wrong; hover it for details.

- **gcloud not found:** set **gcloud path** to the full path.
- **Sign-in needed:** click **Sign in with Google**, or run the command from step 1.
- **Permission or API errors:** check that the Calendar API is enabled on your quota project and that you may use it.
- **Events file is not valid:** fix the line named in the message. Sync leaves the file untouched until then.

## Limits

- One Google account (the one gcloud is signed in to).
- No creating, editing or answering invitations in Google.
- Only the date ranges you have viewed or synced are kept up to date.
- No mobile.

## Development

```
bun install
bun test
bun run build
```

To release: add a section to [CHANGELOG.md](CHANGELOG.md), set the version in `manifest.json`, `package.json` and `versions.json`, and push a tag with that version number.
