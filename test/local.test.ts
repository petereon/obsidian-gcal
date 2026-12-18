import { expect, test } from "bun:test";
import { buildLocalEvent, type EventRecord, type GTime, groupByDay, instant } from "../src/schema";

const rec = (over: Partial<EventRecord>): EventRecord => ({ id: "evt-aaaaaaaa", ids: [], tags: [], notes: "", reschedules: [], remote: null, ...over });
const timedAt = (dateTime: string) => rec({ id: `evt-t${dateTime.slice(11, 13)}aaaaa`, start: { dateTime }, end: { dateTime } });
const allDay = (date: string) => rec({ id: "evt-dddddddd", start: { date }, end: { date } });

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

test("timed local event: local wall time with offset and zone, body defaults, envelope", () => {
  const r = buildLocalEvent({ summary: " Write ch3 ", start: "2026-12-22T14:00", end: "2026-12-22T16:00", allDay: false, location: "Desk", description: "" }, new Set());
  const start = r.start as GTime;
  expect(start.dateTime).toMatch(/^2026-12-22T14:00:00[+-]\d{2}:\d{2}$/);
  expect(new Date(start.dateTime!).getTime()).toBe(new Date("2026-12-22T14:00").getTime());
  expect(start.timeZone).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
  expect((r.end as GTime).dateTime).toMatch(/^2026-12-22T16:00:00/);
  expect(r).toMatchObject({ summary: "Write ch3", location: "Desk", status: "confirmed", eventType: "default", ids: [], tags: [], notes: "", reschedules: [] });
  expect(r).not.toHaveProperty("description");
});
test("all-day local event without end spans one day; multi-day end is inclusive input", () => {
  expect(buildLocalEvent({ summary: "Off", start: "2026-12-31", allDay: true }, new Set()).end).toEqual({ date: "2027-01-01" });
  expect(buildLocalEvent({ summary: "Trip", start: "2026-12-24", end: "2026-12-26", allDay: true }, new Set()).end).toEqual({ date: "2026-12-27" });
});
test("buildLocalEvent avoids taken ids", () => {
  const taken = new Set<string>();
  for (let i = 0; i < 50; i++) { const r = buildLocalEvent({ summary: "x", start: "2026-12-24", allDay: true }, taken); expect(taken.has(r.id)).toBe(false); taken.add(r.id); }
});
test("buildLocalEvent rejects bad input", () => {
  const bad = (i: Partial<Parameters<typeof buildLocalEvent>[0]>) => () => buildLocalEvent({ summary: "x", start: "2026-12-22T14:00", allDay: false, ...i }, new Set());
  expect(bad({ summary: "  " })).toThrow("Title");
  expect(bad({ start: "tomorrow" })).toThrow("start");
  expect(bad({ start: "2026-02-30T10:00" })).toThrow("start");
  expect(bad({ end: "2026-12-22T14:00" })).toThrow("after");
  expect(bad({ end: "2026-12-22T13:00" })).toThrow("after");
  expect(bad({ allDay: true, start: "2026-12-24", end: "2026-12-23" })).toThrow("on or after");
  expect(bad({ allDay: true, start: "2026-13-01" })).toThrow("start");
});

test("groupByDay: days sorted, all-day before timed, undated last, tolerant of junk", () => {
  const g = groupByDay([
    timedAt("2026-12-23T09:00:00Z"),
    rec({ id: "evt-nostartx" }),
    rec({ id: "evt-badstart", start: { dateTime: "garbage" } }),
    timedAt("2026-12-22T08:00:00Z"),
    allDay("2026-12-22"),
  ], "UTC");
  expect(g.map((x) => x.day)).toEqual(["2026-12-22", "2026-12-23", ""]);
  expect(g[0].events.map((e) => e.id)).toEqual(["evt-dddddddd", "evt-t08aaaaa"]);
  expect(g[2].events.map((e) => e.id).sort()).toEqual(["evt-badstart", "evt-nostartx"]);
});
test("groupByDay: tz decides the day for timed events", () => {
  expect(groupByDay([timedAt("2026-12-21T23:30:00Z")], "UTC")[0].day).toBe("2026-12-21");
  expect(groupByDay([timedAt("2026-12-21T23:30:00Z")], "America/New_York")[0].day).toBe("2026-12-21");
  expect(groupByDay([timedAt("2026-12-21T23:30:00Z")], "Asia/Tokyo")[0].day).toBe("2026-12-22");
});
