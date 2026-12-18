import { expect, test } from "bun:test";
import { reconcile } from "../src/reconcile";
import type { GEvent } from "../src/schema";
import { cal, emptyStore, gev, OPTS } from "./helpers";

const s0 = reconcile(emptyStore, [cal("c1", [gev()])], OPTS).store;

test("start moved → reschedule recorded", () => {
  const r = reconcile(s0, [cal("c1",[gev({ etag:'"e2"', start:{dateTime:"2026-12-21T11:00:00+01:00",timeZone:"Europe/Bratislava"}, end:{dateTime:"2026-12-21T11:30:00+01:00",timeZone:"Europe/Bratislava"} })])], OPTS);
  const ev = r.store.events[0];
  expect(ev.reschedules).toHaveLength(1); expect(ev.reschedules[0]).toMatchObject({ at: OPTS.now, from: { start: { dateTime: "2026-12-21T10:00:00+01:00" } }, to: { start: { dateTime: "2026-12-21T11:00:00+01:00" } } });
  expect(r.report.rescheduled).toEqual([ev.id]);
});

test("same instant in Z form with new etag → no reschedule", () => {
  const r = reconcile(s0, [cal("c1",[gev({ etag:'"e2"', start:{dateTime:"2026-12-21T09:00:00Z"}, end:{dateTime:"2026-12-21T09:30:00Z"} })])], OPTS);
  expect(r.store.events[0].reschedules).toEqual([]); expect(r.report.rescheduled).toEqual([]);
});

test("timeZone label change only → no reschedule", () => {
  const r = reconcile(s0, [cal("c1",[gev({ etag:'"e2"', start:{dateTime:"2026-12-21T10:00:00+01:00",timeZone:"Europe/Prague"}, end:{dateTime:"2026-12-21T10:30:00+01:00",timeZone:"Europe/Prague"} })])], OPTS);
  expect(r.store.events[0].reschedules).toEqual([]); expect(r.report.rescheduled).toEqual([]);
});

test("all-day shifted one day → reschedule; all-day → timed → reschedule", () => {
  const base = reconcile(emptyStore, [cal("c1",[gev({ start:{date:"2026-12-24"}, end:{date:"2026-12-25"} })])], OPTS).store;
  const shifted = reconcile(base, [cal("c1",[gev({ etag:'"e2"', start:{date:"2026-12-25"}, end:{date:"2026-12-26"} })])], OPTS);
  expect(shifted.store.events[0].reschedules).toHaveLength(1);
  expect(shifted.store.events[0].reschedules[0]).toMatchObject({ from: { start: { date: "2026-12-24" } }, to: { start: { date: "2026-12-25" } } });
  const timed = reconcile(shifted.store, [cal("c1",[gev({ etag:'"e3"', start:{dateTime:"2026-12-25T00:00:00Z"}, end:{dateTime:"2026-12-26T00:00:00Z"} })])], OPTS);
  expect(timed.store.events[0].reschedules).toHaveLength(2); expect(timed.report.rescheduled).toEqual([timed.store.events[0].id]);
});

test("recurring instance moved: id and originalStartTime unchanged, start differs → reschedule", () => {
  const inst = (over: Partial<GEvent>) => gev({ id: "s_20261221T090000Z", recurringEventId: "s", originalStartTime: { dateTime: "2026-12-21T10:00:00+01:00" }, ...over });
  const base = reconcile(emptyStore, [cal("c1",[inst({})])], OPTS).store;
  const r = reconcile(base, [cal("c1",[inst({ etag:'"e2"', start:{dateTime:"2026-12-21T14:00:00+01:00"}, end:{dateTime:"2026-12-21T14:30:00+01:00"} })])], OPTS);
  expect(r.store.events).toHaveLength(1); expect(r.store.events[0].reschedules).toHaveLength(1);
  expect(r.report.rescheduled).toEqual([r.store.events[0].id]);
});

test("cancelled slim payload on known event → state cancelled, summary kept, body intact", () => {
  const slim = { id: "evt_timed_001", status: "cancelled", start: {dateTime:"2026-12-21T10:00:00+01:00"}, end: {dateTime:"2026-12-21T10:30:00+01:00"}, iCalUID: "uid-1@google.com" } as GEvent;
  const r = reconcile(s0, [cal("c1",[slim])], OPTS);
  expect(r.store.events[0].remote!.state).toBe("cancelled"); expect(r.store.events[0].summary).toBe("Team sync"); expect(r.report.cancelled).toHaveLength(1);
});

test("cancelled for unknown event → no record", () => { expect(reconcile(emptyStore,[cal("c1",[gev({status:"cancelled"})])],OPTS).store.events).toHaveLength(0); });

test("in-window record not returned → missing; returns later → active", () => {
  const m = reconcile(s0, [cal("c1",[])], OPTS); expect(m.store.events[0].remote!.state).toBe("missing"); expect(m.report.missing).toHaveLength(1);
  expect(reconcile(m.store,[cal("c1",[gev()])],OPTS).store.events[0].remote!.state).toBe("active");
});

test("record outside window is not marked missing", () => {
  const r = reconcile(s0, [cal("c1",[])], { ...OPTS, windowStart: "2026-12-22T00:00:00Z" });
  expect(r.store.events[0].remote!.state).toBe("active"); expect(r.report.missing).toEqual([]);
});

test("failed calendar fetch marks nothing missing and loses no also_in", () => {
  const two = reconcile(emptyStore,[cal("own",[gev({id:"a"})]),cal("rdr",[gev({id:"b"})],{accessRole:"reader"})],OPTS).store;
  const r = reconcile(two,[cal("own",[]),cal("rdr",[],{ok:false})],OPTS);
  expect(r.store.events[0].remote!.state).toBe("active"); expect(r.store.events[0].remote!.also_in).toHaveLength(1);
});

test("missing record seen again only via also_in copy → active", () => {
  const two = reconcile(emptyStore,[cal("own",[gev({id:"a"})]),cal("rdr",[gev({id:"b"})],{accessRole:"reader"})],OPTS).store;
  const m = reconcile(two,[cal("own",[]),cal("rdr",[],{accessRole:"reader"})],OPTS).store;
  expect(m.events[0].remote!.state).toBe("missing");
  const r = reconcile(m,[cal("own",[]),cal("rdr",[gev({id:"b"})],{accessRole:"reader"})],OPTS);
  expect(r.store.events[0].remote!.state).toBe("active"); expect(r.report.missing).toEqual([]);
});

test("window end is exclusive (as Google's timeMax): event starting exactly at windowEnd is not marked missing", () => {
  const r = reconcile(s0, [cal("c1", [])], { ...OPTS, windowStart: "2026-12-14T00:00:00Z", windowEnd: "2026-12-21T09:00:00Z" });
  expect(r.report.missing).toEqual([]);
  expect(r.store.events[0].remote?.state).toBe("active");
});

test("window start is inclusive: event starting exactly at windowStart and absent is marked missing", () => {
  const r = reconcile(s0, [cal("c1", [])], { ...OPTS, windowStart: "2026-12-21T09:00:00Z", windowEnd: "2026-12-28T00:00:00Z" });
  expect(r.report.missing).toEqual([r.store.events[0].id]);
});
