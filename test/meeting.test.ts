import { expect, test } from "bun:test";
import { parse } from "yaml";
import { currentMeetings, earlierOccurrences, meetingNote } from "../src/meeting";
import type { EventRecord } from "../src/schema";

const at = (d: number, h: number, mi = 0) => new Date(2026, 11, d, h, mi);
const ev = (id: string, extra: Record<string, unknown> = {}) => ({ id, ids: [], tags: [], notes: "", reschedules: [], remote: null, ...extra }) as EventRecord;
const timed = (id: string, d: number, h: number, extra: Record<string, unknown> = {}) =>
  ev(id, { start: { dateTime: at(d, h).toISOString() }, end: { dateTime: at(d, h + 1).toISOString() }, ...extra });
const series = (rid: string, state = "active") => ({ remote: { recurring_event_id: rid, state } });

test("currentMeetings: running or starting within 10 minutes, latest start first", () => {
  const events = [timed("a", 22, 9), timed("b", 22, 10), timed("c", 22, 11), ev("d", { start: { date: "2026-12-22" }, end: { date: "2026-12-23" } })];
  const ids = (h: number, mi: number) => currentMeetings(events, at(22, h, mi)).map((e) => e.id);
  expect(ids(9, 30)).toEqual(["a"]);
  expect(ids(9, 50)).toEqual(["b", "a"]);
  expect(ids(10, 0)).toEqual(["b"]); // a has just ended
  expect(ids(13, 0)).toEqual([]);
});

test("currentMeetings: declined, cancelled and missing events are not meetings you are in", () => {
  const events = [
    timed("a", 22, 9, { attendees: [{ self: true, responseStatus: "declined" }] }),
    timed("b", 22, 9, { remote: { state: "cancelled" } }),
    timed("c", 22, 9, { remote: { state: "missing" } }),
  ];
  expect(currentMeetings(events, at(22, 9, 30))).toEqual([]);
});

test("meetingNote: name from title and date, properties name the event and the other attendees", () => {
  const n = meetingNote(timed("evt-aaaaaaaa", 22, 10, {
    summary: 'Sync: "Q1" / [plan] #2',
    attendees: [
      { self: true, email: "me@x.com" },
      { displayName: "Anna Smith", email: "anna@x.com" },
      { email: "bob@x.com" },
      { resource: true, displayName: "Room 4" },
      null,
    ],
  }));
  expect(n.names[0]).toBe("Sync Q1 plan 2 2026-12-22");
  expect(n.names).toEqual([n.names[0], `${n.names[0]} 1000`, `${n.names[0]} evt-aaaaaaaa`]);
  expect(n.content.startsWith("---\n")).toBe(true);
  expect(parse(n.content.split("---")[1])).toEqual({ event: "evt-aaaaaaaa", date: "2026-12-22", attendees: ["Anna Smith", "bob@x.com"] });
});

test("meetingNote: all-day, untitled and hostile titles stay usable file names", () => {
  expect(meetingNote(ev("evt-bbbbbbbb", { start: { date: "2026-12-24" } })).names[0]).toBe("(no title) 2026-12-24");
  expect(meetingNote(ev("evt-bbbbbbbb", { summary: "../..", start: { date: "2026-12-24" } })).names[0]).toBe("2026-12-24");
  expect(meetingNote(ev("evt-bbbbbbbb", { summary: "x".repeat(300) })).names[0].length).toBeLessThanOrEqual(100);
});

test("earlierOccurrences: same series, before this one, newest first, split series included, cancelled not", () => {
  const events = [
    timed("w1", 1, 10, series("abc")),
    timed("w2", 8, 10, series("abc")),
    timed("w3", 15, 10, series("abc_R20261215T090000Z")),
    timed("gone", 16, 10, series("abc", "cancelled")),
    timed("other", 17, 10, series("zzz")),
    timed("w5", 29, 10, series("abc")),
    timed("single", 18, 10),
  ];
  const now = timed("w4", 22, 10, series("abc_R20261215T090000Z"));
  expect(earlierOccurrences(events, now).map((e) => e.id)).toEqual(["w3", "w2", "w1"]);
  expect(earlierOccurrences(events, events[6])).toEqual([]);
});

test("meetingNote: a long title is cut between characters, not inside an emoji", () => {
  const n = meetingNote(ev("evt-bbbbbbbb", { summary: `${"x".repeat(79)}\u{1F389}\u{1F389}`, start: { date: "2026-12-24" } }));
  expect(n.names[0]).toBe(`${"x".repeat(79)}\u{1F389} 2026-12-24`);
});
