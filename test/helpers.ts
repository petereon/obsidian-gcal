import type { GEvent, Store } from "../src/schema";
import type { FetchedCalendar } from "../src/reconcile";

export function gev(over: Partial<GEvent> = {}): GEvent {
  return {
    kind: "calendar#event",
    id: "evt_timed_001",
    iCalUID: "uid-1@google.com",
    etag: '"e1"',
    status: "confirmed",
    summary: "Team sync",
    htmlLink: "https://www.google.com/calendar/event?eid=abc",
    created: "2026-12-01T08:00:00.000Z",
    updated: "2026-12-02T08:00:00.000Z",
    creator: { email: "me@example.com", self: true },
    organizer: { email: "me@example.com", self: true },
    start: { dateTime: "2026-12-21T10:00:00+01:00", timeZone: "Europe/Bratislava" },
    end: { dateTime: "2026-12-21T10:30:00+01:00", timeZone: "Europe/Bratislava" },
    sequence: 0,
    reminders: { useDefault: true },
    eventType: "default",
    ...over,
  };
}

export const emptyStore: Store = { version: 1, events: [] };

export function cal(calendarId: string, events: GEvent[], over: Partial<FetchedCalendar> = {}): FetchedCalendar {
  return { calendarId, accessRole: "owner", events, ok: true, ...over };
}

export const OPTS = { now: "2026-12-19T08:00:00Z", windowStart: "2026-09-19T00:00:00Z", windowEnd: "2027-12-18T00:00:00Z" };
