import { expect, test } from "bun:test";
import { calendarColor, monthCells, occurrences, packDay, weekAllDay, type Occurrence } from "../src/layout";
import type { EventRecord } from "../src/schema";

const iso = (y: number, m: number, d: number, h = 0, mi = 0) => new Date(y, m - 1, d, h, mi).toISOString();
let n = 0;
const rec = (extra: Record<string, unknown>, remote: unknown = null): EventRecord =>
  ({ id: `evt-${String(++n).padStart(3, "0")}`, ids: [], tags: [], notes: "", reschedules: [], remote, ...extra }) as EventRecord;
const timed = (s: string, e?: string, remote: unknown = null) => rec({ start: { dateTime: s }, ...(e ? { end: { dateTime: e } } : {}) }, remote);
const allDay = (s: string, e?: string) => rec({ start: { date: s }, ...(e ? { end: { date: e } } : {}) });
const R = { from: "2026-12-14", to: "2026-12-28" };
const occ = (o: Partial<Occurrence> & { startMin: number; endMin: number }): Occurrence =>
  ({ rec: rec({}), day: "2026-12-18", allDay: false, continuesBefore: false, continuesAfter: false, ...o });

test("occurrences: timed same day", () => {
  const o = occurrences([timed(iso(2026, 12, 18, 10), iso(2026, 12, 18, 11, 30))], R);
  expect(o).toHaveLength(1);
  expect(o[0]).toMatchObject({ day: "2026-12-18", allDay: false, startMin: 600, endMin: 690, continuesBefore: false, continuesAfter: false });
});

test("occurrences: split at local midnight", () => {
  const o = occurrences([timed(iso(2026, 12, 18, 23), iso(2026, 12, 19, 1))], R);
  expect(o).toHaveLength(2);
  expect(o[0]).toMatchObject({ day: "2026-12-18", startMin: 1380, endMin: 1440, continuesAfter: true, continuesBefore: false });
  expect(o[1]).toMatchObject({ day: "2026-12-19", startMin: 0, endMin: 60, continuesBefore: true, continuesAfter: false });
});

test("occurrences: ending exactly at midnight stays on one day", () => {
  const o = occurrences([timed(iso(2026, 12, 18, 23), iso(2026, 12, 19, 0))], R);
  expect(o).toHaveLength(1);
  expect(o[0]).toMatchObject({ day: "2026-12-18", endMin: 1440, continuesAfter: false });
});

test("occurrences: zero and negative duration get 30 minutes", () => {
  const o = occurrences([timed(iso(2026, 12, 18, 9), iso(2026, 12, 18, 9)), timed(iso(2026, 12, 18, 9), iso(2026, 12, 18, 8)), timed(iso(2026, 12, 18, 9))], R);
  expect(o.map((x) => [x.startMin, x.endMin])).toEqual([[540, 570], [540, 570], [540, 570]]);
});

test("occurrences: synthesized minimum end never crosses midnight", () => {
  const zero = occurrences([timed(iso(2026, 12, 18, 23, 50), iso(2026, 12, 18, 23, 50))], R);
  expect(zero.map((x) => [x.day, x.startMin, x.endMin, x.continuesAfter])).toEqual([["2026-12-18", 1430, 1440, false]]);
  const endless = occurrences([timed(iso(2026, 12, 18, 23, 45))], R);
  expect(endless.map((x) => [x.day, x.startMin, x.endMin, x.continuesAfter])).toEqual([["2026-12-18", 1425, 1440, false]]);
  const real = occurrences([timed(iso(2026, 12, 18, 23, 50), iso(2026, 12, 19, 0, 10))], R);
  expect(real.map((x) => [x.day, x.startMin, x.endMin])).toEqual([["2026-12-18", 1430, 1440], ["2026-12-19", 0, 10]]);
});

test("occurrences: all-day exclusive end", () => {
  const o = occurrences([allDay("2027-01-07", "2027-01-12")], { from: "2027-01-04", to: "2027-01-18" });
  expect(o.map((x) => x.day)).toEqual(["2027-01-07", "2027-01-08", "2027-01-09", "2027-01-10", "2027-01-11"]);
  expect(o.every((x) => x.allDay && x.startMin === 0 && x.endMin === 1440)).toBe(true);
  expect(o[0]).toMatchObject({ continuesBefore: false, continuesAfter: true });
  expect(o[4]).toMatchObject({ continuesBefore: true, continuesAfter: false });
});

test("occurrences: one-day all-day and missing end", () => {
  expect(occurrences([allDay("2026-12-18", "2026-12-19")], R)).toHaveLength(1);
  expect(occurrences([allDay("2026-12-18")], R)).toHaveLength(1);
});

test("occurrences: outside range, cancelled, missing, junk", () => {
  const out = [timed(iso(2027, 2, 1, 10), iso(2027, 2, 1, 11)), allDay("2026-11-01", "2026-11-03")];
  expect(occurrences(out, R)).toEqual([]);
  const cancelled = timed(iso(2026, 12, 18, 10), iso(2026, 12, 18, 11), { calendar_id: "c", state: "cancelled" });
  const missing = timed(iso(2026, 12, 18, 10), iso(2026, 12, 18, 11), { calendar_id: "c", state: "missing" });
  const junk = [rec({}), rec({ start: { dateTime: "not a date" } }), rec({ start: { date: "2026-02-30" } }), rec({ start: "x" }),
    null as unknown as EventRecord, 42 as unknown as EventRecord];
  const o = occurrences([cancelled, missing, ...junk], R);
  expect(o).toHaveLength(1);
  expect(o[0].rec).toBe(missing);
});

test("occurrences: clipped to range", () => {
  const o = occurrences([allDay("2026-12-10", "2026-12-16")], R);
  expect(o.map((x) => x.day)).toEqual(["2026-12-14", "2026-12-15"]);
  expect(o[0].continuesBefore).toBe(true);
});

test("occurrences: DST day uses local wall minutes", () => {
  const r = { from: "2027-03-22", to: "2027-04-05" };
  const o = occurrences([timed(iso(2027, 3, 28, 10), iso(2027, 3, 28, 11))], r);
  expect(o).toHaveLength(1);
  expect(o[0]).toMatchObject({ day: "2027-03-28", startMin: 600, endMin: 660 });
  const late = occurrences([timed(iso(2026, 10, 25, 22), iso(2026, 10, 26, 2))], { from: "2026-10-19", to: "2026-11-02" });
  expect(late.map((x) => [x.day, x.startMin, x.endMin])).toEqual([["2026-10-25", 1320, 1440], ["2026-10-26", 0, 120]]);
});

test("packDay: overlap → two columns", () => {
  const p = packDay([occ({ startMin: 600, endMin: 660 }), occ({ startMin: 630, endMin: 700 })]);
  expect(p.map((x) => [x.col, x.cols])).toEqual([[0, 2], [1, 2]]);
});

test("packDay: chain cluster", () => {
  const p = packDay([occ({ startMin: 600, endMin: 660 }), occ({ startMin: 650, endMin: 720 }), occ({ startMin: 700, endMin: 760 })]);
  expect(new Set(p.map((x) => x.cols)).size).toBe(1);
  expect(p[0].cols).toBeGreaterThanOrEqual(2);
  expect(p[0].col).not.toBe(p[1].col);
  expect(p[1].col).not.toBe(p[2].col);
});

test("packDay: non-overlapping and back-to-back", () => {
  const p = packDay([occ({ startMin: 600, endMin: 660 }), occ({ startMin: 660, endMin: 720 }), occ({ startMin: 900, endMin: 960 })]);
  expect(p.map((x) => [x.col, x.cols])).toEqual([[0, 1], [0, 1], [0, 1]]);
});

test("packDay: clusters are isolated", () => {
  const p = packDay([occ({ startMin: 540, endMin: 600 }), occ({ startMin: 570, endMin: 630 }), occ({ startMin: 720, endMin: 780 })]);
  expect(p.map((x) => [x.col, x.cols])).toEqual([[0, 2], [1, 2], [0, 1]]);
});

test("packDay: equal starts ordered by id, all-day excluded", () => {
  const a = rec({}), b = rec({});
  const p = packDay([occ({ rec: b, startMin: 600, endMin: 660 }), occ({ rec: a, startMin: 600, endMin: 660 }), occ({ allDay: true, startMin: 0, endMin: 1440 })]);
  expect(p.map((x) => x.rec)).toEqual([a, b]);
  expect(p.map((x) => x.col)).toEqual([0, 1]);
});

test("monthCells: count, order, cap", () => {
  const r = { from: "2026-12-14", to: "2026-12-21" };
  const occs = [occ({ startMin: 900, endMin: 960 }), occ({ startMin: 600, endMin: 660 }), occ({ allDay: true, startMin: 0, endMin: 1440 }), occ({ startMin: 700, endMin: 760 })];
  const cells = monthCells(occs, r, 2);
  expect(cells).toHaveLength(7);
  const fri = cells.find((c) => c.day === "2026-12-18")!;
  expect(fri.items).toHaveLength(2);
  expect(fri.items[0].allDay).toBe(true);
  expect(fri.items[1].startMin).toBe(600);
  expect(fri.more).toBe(2);
  expect(cells[0]).toEqual({ day: "2026-12-14", items: [], more: 0 });
});

test("weekAllDay: clipped span and rows", () => {
  const week = { from: "2027-01-04", to: "2027-01-11" };
  const long = allDay("2027-01-07", "2027-01-12"), over = allDay("2027-01-08", "2027-01-09"), apart = allDay("2027-01-04", "2027-01-05");
  const bars = weekAllDay(occurrences([long, over, apart], { from: "2027-01-01", to: "2027-01-20" }), week);
  const b = (r: EventRecord) => bars.find((x) => x.rec === r)!;
  expect(b(long)).toMatchObject({ startCol: 3, span: 4, continuesBefore: false, continuesAfter: true });
  expect(b(over).row).not.toBe(b(long).row);
  expect(b(apart)).toMatchObject({ startCol: 0, span: 1, row: 0 });
  expect(b(long).row).toBe(0);
});

test("calendarColor", () => {
  const names = ["--color-blue", "--color-red", "--color-orange", "--color-yellow", "--color-green", "--color-cyan", "--color-purple", "--color-pink"];
  expect(calendarColor(rec({}))).toBe("--color-green");
  const a = calendarColor(rec({}, { calendar_id: "work@x" })), a2 = calendarColor(rec({}, { calendar_id: "work@x" }));
  expect(a).toBe(a2);
  for (const id of ["a", "b", "primary", "x@group.calendar.google.com", ""]) expect(names).toContain(calendarColor(rec({}, { calendar_id: id })));
  expect(names).toContain(calendarColor(rec({}, { state: "active" })));
  const seen = new Set(Array.from({ length: 40 }, (_, i) => calendarColor(rec({}, { calendar_id: `cal-${i}@group.calendar.google.com` }))));
  expect(seen.size).toBeGreaterThanOrEqual(5);
  expect(calendarColor(rec({}, { calendar_id: "primary" }))).toBe("--color-orange");
  expect(calendarColor(rec({}, { calendar_id: "work@example.com" }))).toBe("--color-purple");
});
