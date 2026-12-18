import { expect, test } from "bun:test";
import { rankEvents } from "../src/search";

const mk = (id: string, summary: string, d: string) => ({ id, summary, start: { dateTime: d } } as any);

test("rankEvents: tokens, case, distance order", () => {
  const rs = [mk("evt-aaaaaaaa", "Team sync", "2026-12-21T10:00:00Z"), mk("evt-bbbbbbbb", "Team sync", "2026-12-19T10:00:00Z"), mk("evt-cccccccc", "Lunch", "2026-12-19T12:00:00Z")];
  expect(rankEvents(rs, "TEAM", new Date("2026-12-19T00:00:00Z")).map((r) => r.id)).toEqual(["evt-bbbbbbbb", "evt-aaaaaaaa"]);
  expect(rankEvents(rs, "team lunch", new Date()).length).toBe(0);
  expect(rankEvents(rs, "", new Date()).length).toBe(3);
});

test("records without summary or start don't crash ranking", () => {
  expect(rankEvents([{ id: "evt-aaaaaaaa" } as any], "x", new Date())).toEqual([]);
  expect(rankEvents([{ id: "evt-aaaaaaaa" } as any], "", new Date()).length).toBe(1);
});

test("location matches", () => {
  const rs = [{ id: "evt-aaaaaaaa", summary: "B", location: "Room Foo" }, { id: "evt-bbbbbbbb", summary: "Foo" }, { id: "evt-cccccccc", summary: "Bar" }] as any[];
  expect(rankEvents(rs, "room foo", new Date()).map((r) => r.id)).toEqual(["evt-aaaaaaaa"]);
});

test("all-day start is midnight UTC of its date, not no-start or far away", () => {
  const rs = [
    { id: "evt-zzzzzzzz", summary: "A", start: { date: "2026-12-19" } },
    { id: "evt-aaaaaaaa", summary: "B", start: { dateTime: "2026-12-20T00:00:00Z" } },
    { id: "evt-bbbbbbbb", summary: "C" },
  ] as any[];
  expect(rankEvents(rs, "", new Date("2026-12-19T00:00:00Z")).map((r) => r.id)).toEqual(["evt-zzzzzzzz", "evt-aaaaaaaa", "evt-bbbbbbbb"]);
});

test("equal distance ties by id; no-start last", () => {
  const rs = [
    { id: "evt-dddddddd" },
    { id: "evt-cccccccc", summary: "x", start: { dateTime: "2026-12-20T00:00:00Z" } },
    { id: "evt-bbbbbbbb", summary: "x", start: { dateTime: "2026-12-18T00:00:00Z" } },
    { id: "evt-aaaaaaaa", summary: "x", start: { dateTime: "2026-12-19T00:00:00Z" } },
  ] as any[];
  expect(rankEvents(rs, "", new Date("2026-12-19T00:00:00Z")).map((r) => r.id)).toEqual(["evt-aaaaaaaa", "evt-bbbbbbbb", "evt-cccccccc", "evt-dddddddd"]);
});
