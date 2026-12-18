import { describe, expect, test } from "bun:test";
import { fetchAll, formatReport, hasChanges, intervalMs, syncText, titleIndex, migrateSettings, validYamlPath, windowForRange } from "../src/sync";
import { parseStore, serializeStore, StoreError } from "../src/store";
import { GcalError, type FetchJson } from "../src/gcal";
import type { EventRecord } from "../src/schema";
import { cal, gev, OPTS } from "./helpers";

describe("syncText", () => {
  test("absent/empty file → fresh store with synced events", () => {
    const { text } = syncText("", [cal("c1", [gev()])], OPTS);
    expect(parseStore(text).events).toHaveLength(1);
  });

  test("malformed existing file → throws StoreError, never returns text", () => {
    expect(() => syncText("events: [", [cal("c1", [gev()])], OPTS)).toThrow(StoreError);
  });

  test("second sync with a manual edit between preserves the edit", () => {
    const t1 = syncText("", [cal("c1", [gev()])], OPTS).text;
    const s = parseStore(t1);
    s.events[0].tags = ["mine"];
    const t2 = syncText(serializeStore(s), [cal("c1", [gev()])], OPTS).text;
    expect(parseStore(t2).events[0].tags).toEqual(["mine"]);
  });

  test("event with ids: null still syncs and is preserved", () => {
    const t1 = syncText("", [cal("c1", [gev()])], OPTS).text;
    const withNull = t1.replace(/^    ids: \[\]$/m, "    ids: null");
    expect(withNull).toContain("ids: null");
    const { text, report } = syncText(withNull, [cal("c1", [gev({ etag: '"e2"', summary: "Renamed" })])], OPTS);
    const [r] = parseStore(text).events;
    expect(parseStore(text).events).toHaveLength(1);
    expect(r.id).toBe(parseStore(t1).events[0].id);
    expect(r.summary).toBe("Renamed");
    expect(r.ids).toEqual([]);
    expect(report.added).toEqual([]);
  });

  test("unparsable dateTime in the store → StoreError, not a bare RangeError", () => {
    const bad = "version: 1\nevents:\n  - id: evt-aaaaaaaa\n    remote: null\n    start: { dateTime: nonsense }\n";
    expect(() => syncText(bad, [cal("c1", [gev()])], OPTS)).toThrow(StoreError); // second record forces the sort comparator
  });
});

test("formatReport", () => {
  expect(formatReport({ added: ["a", "b"], rescheduled: ["a"], cancelled: [], missing: [], possibleDuplicates: [] }, (id) => "Team sync"))
    .toBe("+2 new, 1 rescheduled (Team sync), 0 cancelled, 0 missing");
});

test("formatReport lists every rescheduled title and possible duplicates", () => {
  const r = { added: [], rescheduled: ["a", "b"], cancelled: ["c"], missing: [], possibleDuplicates: [["x", "y"]] as [string, string][] };
  expect(formatReport(r, (id) => id.toUpperCase())).toBe("+0 new, 2 rescheduled (A, B), 1 cancelled, 0 missing, 1 possible duplicates");
});

test("windowForRange: local-midnight instants of from and (exclusive) to", () => {
  expect(windowForRange({ from: "2026-12-14", to: "2026-12-21" })).toEqual({
    timeMin: new Date(2026, 11, 14).toISOString(),
    timeMax: new Date(2026, 11, 21).toISOString(),
  });
});

describe("titleIndex", () => {
  const rec = (over: Partial<EventRecord>): EventRecord => ({ id: "evt-aaaaaaaa", ids: [], tags: [], notes: "", reschedules: [], remote: null, ...over });

  test("maps id and merged ids to displayTitle", () => {
    const m = titleIndex({ version: 1, events: [rec({ summary: "Team sync", ids: ["evt-bbbbbbbb"] }), rec({ id: "evt-cccccccc" })] });
    expect(m.get("evt-aaaaaaaa")).toBe("Team sync");
    expect(m.get("evt-bbbbbbbb")).toBe("Team sync");
    expect(m.get("evt-cccccccc")).toBe("(no title)");
  });

  test("tolerates non-array ids", () => {
    const m = titleIndex({ version: 1, events: [rec({ summary: "X", ids: null as any })] });
    expect(m.get("evt-aaaaaaaa")).toBe("X");
  });
});

describe("fetchAll", () => {
  const WIN = { timeMin: "2026-09-19T00:00:00Z", timeMax: "2027-12-18T00:00:00Z" };
  const list = { items: [
    { id: "me@example.com", summary: "Me", primary: true, accessRole: "owner" },
    { id: "team@group.calendar.google.com", summary: "Team", accessRole: "reader" },
  ] };
  const events = (items = [gev()]) => ({ accessRole: "owner", timeZone: "Europe/Bratislava", items });
  const noSleep = async () => {};

  function fake(routes: Record<string, () => Promise<{ status: number; json: any }>>) {
    const urls: string[] = [];
    const fj: FetchJson = (url) => {
      urls.push(url);
      const key = Object.keys(routes).find((k) => url.includes(k));
      return key ? routes[key]() : Promise.resolve({ status: 404, json: null });
    };
    return { fj, urls };
  }
  const ok = (json: any) => async () => ({ status: 200, json });

  test("resolves 'primary' to the real id, sets primary and accessRole from calendarList, fetches duplicates once", async () => {
    const { fj, urls } = fake({ calendarList: ok(list), "me%40example.com/events": ok(events()) });
    const notes: string[] = [];
    const out = await fetchAll(fj, {}, ["primary", "me@example.com"], WIN, (m) => notes.push(m), noSleep);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ calendarId: "me@example.com", primary: true, accessRole: "owner", ok: true });
    expect(urls.filter((u) => u.includes("/events"))).toHaveLength(1);
    expect(urls.find((u) => u.includes("/events"))).toContain(`timeMin=${encodeURIComponent(WIN.timeMin)}`);
    expect(notes).toEqual([]);
  });

  test("GcalError on one calendar → ok:false entry plus its message; others still fetched", async () => {
    const { fj } = fake({
      calendarList: ok(list),
      "me%40example.com/events": ok(events()),
      "team%40group": async () => ({ status: 404, json: { error: { code: 404, errors: [{ reason: "notFound" }] } } }),
    });
    const notes: string[] = [];
    const out = await fetchAll(fj, {}, ["primary", "team@group.calendar.google.com"], WIN, (m) => notes.push(m), noSleep);
    expect(out[0].ok).toBe(true);
    expect(out[1]).toEqual({ calendarId: "team@group.calendar.google.com", events: [], ok: false });
    expect(notes).toEqual(["Calendar ID not found. Check the calendar list in settings."]);
  });

  test.each([
    ["rejected fetch", () => Promise.reject(new Error("net::ERR Authorization: Bearer secret"))],
    ["null body", async () => ({ status: 200, json: null })],
    ["non-JSON body", async () => ({ status: 200, json: undefined })],
  ])("%s → ok:false and a generic notice without raw error text", async (_n, route) => {
    const { fj } = fake({ calendarList: ok(list), "team%40group": route });
    const notes: string[] = [];
    const out = await fetchAll(fj, {}, ["team@group.calendar.google.com"], WIN, (m) => notes.push(m), noSleep);
    expect(out).toEqual([{ calendarId: "team@group.calendar.google.com", events: [], ok: false }]);
    expect(notes).toEqual(["Could not fetch calendar team@group.calendar.google.com"]);
  });

  test("calendarList failure propagates (caller aborts the sync)", async () => {
    const { fj } = fake({ calendarList: async () => ({ status: 401, json: { error: { code: 401 } } }) });
    await expect(fetchAll(fj, {}, ["primary"], WIN, () => {}, noSleep)).rejects.toBeInstanceOf(GcalError);
  });
});

describe("intervalMs", () => {
  test("minutes → ms; NaN, negative, zero and non-numbers mean off (0)", () => {
    expect(intervalMs(15)).toBe(900_000);
    for (const bad of [0, -5, NaN, Infinity, undefined as unknown as number, "5" as unknown as number]) expect(intervalMs(bad)).toBe(0);
  });
  test("clamped to the largest delay setInterval accepts (larger values fire immediately)", () => {
    expect(intervalMs(1e9)).toBe(2_147_483_647);
  });
});

describe("hasChanges", () => {
  const empty = { added: [], rescheduled: [], cancelled: [], missing: [], possibleDuplicates: [] as [string, string][] };
  test("false for an empty report, even with standing possible duplicates", () => {
    expect(hasChanges(empty)).toBe(false);
    expect(hasChanges({ ...empty, possibleDuplicates: [["a", "b"]] })).toBe(false);
  });
  test("true when anything was added, rescheduled, cancelled or went missing", () => {
    for (const k of ["added", "rescheduled", "cancelled", "missing"] as const) expect(hasChanges({ ...empty, [k]: ["evt-aaaaaaaa"] })).toBe(true);
  });
});

describe("validYamlPath", () => {
  test("accepts relative .yaml/.yml paths", () => {
    for (const p of ["Calendar/events.yaml", "events.yml", "A/b.YAML"]) expect(validYamlPath(p)).toBe(p);
  });

  test("rejects empty, absolute, traversal, wrong extension, backslash, empty segment, partial", () => {
    for (const p of ["", "   ", "/", "../x.yaml", "a/../b.yaml", "a/b.md", "a/b", "/abs.yaml", "a\\b.yaml", "a//b.yaml", "Calendar/ev"]) {
      expect(validYamlPath(p)).toBeUndefined();
    }
  });
});

describe("migrateSettings", () => {
  test("no version + interval 0 or missing → 5 and version 2, changed", () => {
    expect(migrateSettings({ syncIntervalMinutes: 0, yamlPath: "x.yaml" })).toEqual({ data: { syncIntervalMinutes: 5, yamlPath: "x.yaml", settingsVersion: 2 }, changed: true });
    expect(migrateSettings({ yamlPath: "x.yaml" })).toEqual({ data: { syncIntervalMinutes: 5, yamlPath: "x.yaml", settingsVersion: 2 }, changed: true });
  });
  test("no version + interval 15 → interval kept, version 2", () => {
    expect(migrateSettings({ syncIntervalMinutes: 15 })).toEqual({ data: { syncIntervalMinutes: 15, settingsVersion: 2 }, changed: true });
  });
  test("version 2 + interval 0 stays 0 (user choice), unchanged", () => {
    expect(migrateSettings({ settingsVersion: 2, syncIntervalMinutes: 0 })).toEqual({ data: { settingsVersion: 2, syncIntervalMinutes: 0 }, changed: false });
  });
  test("junk or no data → empty (defaults apply), unchanged", () => {
    for (const junk of [null, undefined, "junk", 5, [1, 2]]) expect(migrateSettings(junk)).toEqual({ data: {}, changed: false });
  });
});
