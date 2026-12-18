import { expect, test } from "bun:test";
import { parseStore, serializeStore, StoreError } from "../src/store";
import type { EventRecord, Store } from "../src/schema";

const rec = (id: string, extra: Record<string, unknown> = {}): EventRecord =>
  ({ id, ids: [], tags: [], notes: "", reschedules: [], remote: null, ...extra }) as EventRecord;

test("empty text → empty store", () => {
  expect(parseStore("  \n")).toEqual({ version: 1, events: [] });
});

test("malformed or wrong version throws StoreError", () => {
  for (const t of ["events: [", "version: 2\nevents: []", "- a\n- b", "version: 1\nevents: 3"]) {
    expect(() => parseStore(t)).toThrow(StoreError);
  }
});

test("fills envelope defaults without overwriting present values", () => {
  const s = parseStore("version: 1\nevents:\n  - id: evt-aaaaaaaa\n    summary: x\n  - id: evt-bbbbbbbb\n    tags: [t]\n    notes: n\n");
  expect(s.events[0]).toEqual({ id: "evt-aaaaaaaa", ids: [], tags: [], notes: "", reschedules: [], remote: null, summary: "x" });
  expect(s.events[1]!.tags).toEqual(["t"]);
  expect(s.events[1]!.notes).toBe("n");
});

test("round-trip with YAML-hostile text", () => {
  const nasty = ["a: b", "#hash", "- dash", "😀 emoji", "line1\nline2\n", "'quoted' \"both\"", "yes", "0123", "null"];
  const s: Store = {
    version: 1,
    events: nasty.map((summary, i) => ({
      id: `evt-aaaaaaa${"abcdefgh"[i % 8]}`, ids: [], tags: [], notes: summary, reschedules: [], remote: null,
      summary, description: summary, start: { date: "2026-12-24" },
    })) as any,
  };
  // The fixture's ids wrap after 8 entries (9th collides with 1st), so storage order is by (start, id), stable.
  const expected = { ...s, events: [...s.events].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)) };
  expect(parseStore(serializeStore(s))).toEqual(expected);
});

test("long lines are not folded", () => {
  const long = "word ".repeat(100).trim();
  const s: Store = { version: 1, events: [rec("evt-aaaaaaaa", { summary: long })] };
  expect(parseStore(serializeStore(s)).events[0]!.summary).toBe(long);
  expect(serializeStore(s)).toContain(long);
});

test("sorted by start then id; stable across two serialisations", () => {
  const shuffled: Store = {
    version: 1,
    events: [
      rec("evt-bbbbbbbb", { start: { dateTime: "2026-12-24T10:00:00+01:00" } }), // 09:00Z on the 24th
      rec("evt-eeeeeeee"), // no start
      rec("evt-dddddddd", { start: { dateTime: "2026-12-23T23:30:00Z" } }), // before the 24th
      rec("evt-cccccccc", { start: { date: "2026-12-24" } }), // 00:00Z on the 24th
      rec("evt-aaaaaaaa", { start: { date: "2026-12-24" } }), // ties with cccccccc, id breaks it
      rec("evt-ffffffff", { start: { dateTime: "2026-12-25T00:00:00Z" } }),
      rec("evt-0aaaaaaa"), // no start, id before eeeeeeee
    ],
  };
  const out = serializeStore(shuffled);
  const order = parseStore(out).events.map((e) => e.id);
  expect(order).toEqual([
    "evt-dddddddd", // 2026-12-23T23:30Z
    "evt-aaaaaaaa", // all-day 24th, 00:00Z, id a
    "evt-cccccccc", // all-day 24th, 00:00Z, id c
    "evt-bbbbbbbb", // timed 24th 09:00Z
    "evt-ffffffff", // 25th
    "evt-0aaaaaaa", // no start, by id
    "evt-eeeeeeee",
  ]);
  expect(serializeStore(parseStore(out))).toBe(out);
});

test("leading comment preserved", () => {
  const prev = "# mine\nversion: 1\nevents: []\n";
  expect(serializeStore(parseStore(prev), prev).startsWith("# mine\n")).toBe(true);
});

test("only the leading comment block is preserved, not later comments", () => {
  const prev = "# one\n# two\n\nversion: 1\n# later\nevents: []\n";
  const out = serializeStore(parseStore(prev), prev);
  expect(out.startsWith("# one\n# two\n")).toBe(true);
  expect(out).not.toContain("later");
  expect(serializeStore(parseStore(out), out)).toBe(out);
});

test("no previous text → no comment", () => {
  expect(serializeStore({ version: 1, events: [] }).startsWith("version: 1")).toBe(true);
});

test("shared object references never become anchors/aliases", () => {
  const shared = { date: "2026-12-24" };
  const sharedTags = ["x"];
  const s: Store = {
    version: 1,
    events: [
      rec("evt-aaaaaaaa", { start: shared, end: shared, tags: sharedTags }),
      rec("evt-bbbbbbbb", { start: shared, tags: sharedTags }),
    ],
  };
  const out = serializeStore(s);
  expect(out).not.toMatch(/(^|[\s:-])[&*][A-Za-z0-9_]/m);
  expect(parseStore(out).events[1]!.start).toEqual({ date: "2026-12-24" });
});

test("present-but-wrong envelope values are normalised; valid ones kept", () => {
  const s = parseStore(`version: 1
events:
  - id: evt-aaaaaaaa
    ids:
    tags:
    reschedules:
    notes:
  - id: evt-bbbbbbbb
    ids: 5
    tags: x
    notes: 7
  - id: evt-cccccccc
    ids: [evt-dddddddd]
    tags: [t]
    notes: hi
    reschedules: [{ at: "2026-12-01T00:00:00Z" }]
    remote: { calendar_id: c1 }
`);
  const env = (r: EventRecord) => ({ ids: r.ids, tags: r.tags, notes: r.notes, reschedules: r.reschedules, remote: r.remote });
  const blank = { ids: [], tags: [], notes: "", reschedules: [], remote: null };
  expect(env(s.events[0])).toEqual(blank);
  expect(env(s.events[1])).toEqual(blank);
  expect(env(s.events[2])).toEqual({ ids: ["evt-dddddddd"], tags: ["t"], notes: "hi", reschedules: [{ at: "2026-12-01T00:00:00Z" }] as any, remote: { calendar_id: "c1", also_in: [], first_seen_at: "" } as any });
});

test("hand-edited remote without also_in / first_seen_at gets safe defaults", () => {
  const s = parseStore("version: 1\nevents:\n  - id: evt-aaaaaaaa\n    remote:\n      calendar_id: c1\n      id: g1\n      also_in: x\n");
  expect(s.events[0]!.remote!.also_in).toEqual([]);
  expect(s.events[0]!.remote!.first_seen_at).toBe("");
});
