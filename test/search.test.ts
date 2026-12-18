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

test("location matches; all-day and ties; no-start last", () => {
  const rs = [
    { id: "evt-dddddddd" },
    { id: "evt-bbbbbbbb", summary: "A", start: { date: "2026-12-19" } },
    { id: "evt-aaaaaaaa", summary: "B", location: "Room Foo", start: { dateTime: "2026-12-19T00:00:00Z" } },
  ] as any[];
  expect(rankEvents(rs, "", new Date("2026-12-19T00:00:00Z")).map((r) => r.id)).toEqual(["evt-aaaaaaaa", "evt-bbbbbbbb", "evt-dddddddd"]);
  expect(rankEvents(rs, "foo", new Date()).map((r) => r.id)).toEqual(["evt-aaaaaaaa"]);
});
