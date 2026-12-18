// Run as a child process with TZ set (see reconcile.tz.test.ts): prints which records a range sync of
// 2026-12-14..2026-12-21 (local, `to` exclusive) marks missing when the calendar returns nothing.
import { reconcile } from "../src/reconcile";
import { windowForRange } from "../src/sync";
import { cal, emptyStore, gev, OPTS } from "./helpers";

const at = (d: number, h: number, m: number) => new Date(2026, 11, d, h, m).toISOString(); // local wall clock
const evs = [
  gev({ id: "a", iCalUID: "a", summary: "allday-first", start: { date: "2026-12-14" }, end: { date: "2026-12-15" } }),
  gev({ id: "b", iCalUID: "b", summary: "allday-last", start: { date: "2026-12-20" }, end: { date: "2026-12-21" } }),
  gev({ id: "c", iCalUID: "c", summary: "allday-after", start: { date: "2026-12-21" }, end: { date: "2026-12-22" } }),
  gev({ id: "d", iCalUID: "d", summary: "allday-before", start: { date: "2026-12-13" }, end: { date: "2026-12-14" } }),
  gev({ id: "e", iCalUID: "e", summary: "timed-start", start: { dateTime: at(14, 0, 0) }, end: { dateTime: at(14, 1, 0) } }),
  gev({ id: "f", iCalUID: "f", summary: "timed-before", start: { dateTime: at(13, 23, 59) }, end: { dateTime: at(14, 0, 30) } }),
  gev({ id: "g", iCalUID: "g", summary: "timed-last", start: { dateTime: at(20, 23, 59) }, end: { dateTime: at(21, 0, 30) } }),
  gev({ id: "h", iCalUID: "h", summary: "timed-after", start: { dateTime: at(21, 0, 0) }, end: { dateTime: at(21, 0, 30) } }),
];
const s = reconcile(emptyStore, [cal("c1", evs)], OPTS).store;
const win = windowForRange({ from: "2026-12-14", to: "2026-12-21" });
const r = reconcile(s, [cal("c1", [])], { now: OPTS.now, windowStart: win.timeMin, windowEnd: win.timeMax });
console.log(JSON.stringify(r.store.events.filter((e) => r.report.missing.includes(e.id)).map((e) => e.summary).sort()));
