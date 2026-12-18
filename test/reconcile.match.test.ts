import { expect, test } from "bun:test";
import { reconcile } from "../src/reconcile";
import type { EventRecord, Store } from "../src/schema";
import { cal, emptyStore, gev, OPTS } from "./helpers";

test("new event → one record", () => {
  const { store, report } = reconcile(emptyStore, [cal("c1", [gev()])], OPTS);
  expect(store.events).toHaveLength(1); const r = store.events[0];
  expect(r.id).toMatch(/^evt-[a-z2-7]{8}$/); expect(r.remote!.id).toBe("evt_timed_001"); expect(r.summary).toBe("Team sync");
  expect(r).not.toHaveProperty("etag"); expect(report.added).toEqual([r.id]);
});

test("same etag on re-fetch → only synced_at changes", () => {
  const a = reconcile(emptyStore, [cal("c1", [gev()])], OPTS).store;
  const b = reconcile(a, [cal("c1", [gev()])], { ...OPTS, now: "2026-12-20T00:00:00Z" }).store;
  expect(b.events).toHaveLength(1); expect({ ...b.events[0], remote: { ...b.events[0].remote!, synced_at: "" } }).toEqual({ ...a.events[0], remote: { ...a.events[0].remote!, synced_at: "" } });
});

test("same iCalUID on two calendars → one record, owner is canonical, either fetch order", () => {
  for (const order of [["own","rdr"],["rdr","own"]]) {
    const f = order.map(n => n === "own" ? cal("own",[gev({id:"a"})]) : cal("rdr",[gev({id:"b"})],{accessRole:"reader"}));
    const { store } = reconcile(emptyStore, f, OPTS);
    expect(store.events).toHaveLength(1); expect(store.events[0].remote!.calendar_id).toBe("own");
    expect(store.events[0].remote!.also_in).toEqual([{ calendar_id: "rdr", id: "b", etag: '"e1"' }]);
  }
});

test("recurring instances share iCalUID but stay separate", () => {
  const i = (d: string) => gev({ id: `s_${d}`, recurringEventId: "s", originalStartTime: { dateTime: `2026-12-${d}T10:00:00+01:00` } });
  expect(reconcile(emptyStore, [cal("c1",[i("21"),i("22")])], OPTS).store.events).toHaveLength(2);
});

test("overwrite preserves tags/notes/ids, passes unknown body fields, drops removed fields", () => {
  const s0 = reconcile(emptyStore, [cal("c1",[gev({ location: "R1" })])], OPTS).store;
  s0.events[0].tags = ["x"]; s0.events[0].notes = "n";
  const s1 = reconcile(s0, [cal("c1",[gev({ etag: '"e2"', summary: "Renamed", newGoogleField: 7 })])], OPTS).store.events[0];
  expect(s1).toMatchObject({ tags: ["x"], notes: "n", summary: "Renamed", newGoogleField: 7 }); expect(s1).not.toHaveProperty("location");
});

test("existing summary never replaced by absent summary", () => {
  const s0 = reconcile(emptyStore, [cal("c1",[gev()])], OPTS).store;
  const g = gev({ etag: '"e2"' }); delete g.summary;
  expect(reconcile(s0, [cal("c1",[g])], OPTS).store.events[0].summary).toBe("Team sync");
});

test("two existing records matching one fetched event merge; loser id lands in ids", () => {
  // A: matches the fetched event by (calendar_id, remote.id); B: matches it by dedupKey. B is earlier → winner.
  const a = reconcile(emptyStore, [cal("c1", [gev({ id: "a", iCalUID: "uid-old@google.com" })])], { ...OPTS, now: "2026-12-02T00:00:00Z" }).store.events[0];
  const b = reconcile(emptyStore, [cal("c2", [gev({ id: "b" })])], { ...OPTS, now: "2026-12-01T00:00:00Z" }).store.events[0];
  a.ids = ["evt-aaaaaaa2"];
  const input: Store = { version: 1, events: [a, b] };
  const before = structuredClone(input);
  const { store } = reconcile(input, [cal("c1", [gev({ id: "a" })])], OPTS);
  expect(store.events).toHaveLength(1);
  expect(store.events[0].id).toBe(b.id);
  expect(store.events[0].ids).toEqual(expect.arrayContaining([a.id, "evt-aaaaaaa2"]));
  expect(input).toEqual(before);
});

test("local events untouched", () => {
  const local: EventRecord = {
    id: "evt-local234", ids: [], tags: ["t"], notes: "mine", reschedules: [], remote: null,
    summary: "Team sync", start: { dateTime: "2026-12-21T10:00:00+01:00" }, end: { dateTime: "2026-12-21T10:30:00+01:00" },
  };
  const input: Store = { version: 1, events: [local] };
  const { store } = reconcile(input, [cal("c1", [gev()])], OPTS);
  expect(store.events.find(e => e.id === local.id)).toEqual(structuredClone(local));
  expect(input.events).toEqual([local]);
});

test("same summary + start, different key → reported as possible duplicate, not merged", () => {
  const { store, report } = reconcile(emptyStore, [cal("c1",[gev(), gev({ id:"z", iCalUID:"uid-2@google.com" })])], OPTS);
  expect(store.events).toHaveLength(2); expect(report.possibleDuplicates).toHaveLength(1);
});

test("cancelled event with no record is skipped", () => {
  const { store, report } = reconcile(emptyStore, [cal("c1", [gev({ status: "cancelled" })])], OPTS);
  expect(store.events).toHaveLength(0); expect(report.added).toEqual([]);
});

test("owned primary calendar beats owned secondary, either fetch order", () => {
  for (const order of [["p","s"],["s","p"]]) {
    const f = order.map(n => n === "p" ? cal("p",[gev({id:"a"})],{primary:true}) : cal("s",[gev({id:"b"})]));
    const { store } = reconcile(emptyStore, f, OPTS);
    expect(store.events).toHaveLength(1); expect(store.events[0].remote!.calendar_id).toBe("p");
    expect(store.events[0].remote!.also_in).toEqual([{ calendar_id: "s", id: "b", etag: '"e1"' }]);
  }
});
