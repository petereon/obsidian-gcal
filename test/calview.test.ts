import { expect, test } from "bun:test";
import { autoOpen, clock, dayDots, dayTitle, duration, hm, isPast, keepAttr, lookBackRange, monthTitle, safeHref, shiftMonth, STRIP_TAGS, taskState } from "../src/calview";
import type { Occurrence } from "../src/layout";
import type { EventRecord } from "../src/schema";

const occ = (day: string, startMin: number, endMin: number, extra: Partial<Occurrence> = {}): Occurrence =>
  ({ rec: { id: "evt-1" } as EventRecord, day, allDay: false, startMin, endMin, continuesBefore: false, continuesAfter: false, ...extra });
const norm = (s: string) => s.replace(/\s/g, " ");

test("safeHref allows only http, https and mailto", () => {
  for (const ok of ["https://x.y", "http://x.y/a?b", "mailto:a@b.c", "  HTTPS://x.y ", "Mailto:a@b.c", "HtTp://x"]) expect(safeHref(ok)).toBe(true);
  for (const bad of ["javascript:alert(1)", " JavaScript:alert(1)", "data:text/html,x", "vbscript:x", "/relative", "relative/x", "//evil.com",
    "#frag", "", "   ", "https:/x", "https:\\\\x", "java\tscript:x", "\u0001javascript:x", "file:///etc/passwd", "obsidian://open"]) expect(safeHref(bad)).toBe(false);
});

test("keepAttr drops handlers, styles, resource urls and unsafe hrefs", () => {
  expect(keepAttr("a", "href", "https://x")).toBe(true);
  expect(keepAttr("a", "href", "javascript:x")).toBe(false);
  expect(keepAttr("div", "href", "https://x")).toBe(false);
  for (const n of ["onclick", "ONLOAD", "onmouseover", "style", "src", "srcset", "xlink:href", "formaction", "action", "poster", "background", "ping"])
    expect(keepAttr("p", n, "x")).toBe(false);
  for (const n of ["title", "colspan", "rowspan", "alt", "TITLE"]) expect(keepAttr("td", n, "x")).toBe(true);
  for (const n of ["class", "id", "data-href", "aria-label", "target", "rel", "name", "lang"]) expect(keepAttr("a", n, "x")).toBe(false);
});

test("STRIP_TAGS covers embeds and active content", () => {
  for (const t of ["img", "iframe", "script", "style", "form", "input", "link", "object", "embed", "svg", "base", "meta"]) expect(STRIP_TAGS).toContain(t);
});

test("taskState", () => {
  const t = (done: boolean) => ({ path: "a.md", task: { id: "evt-1", line: 0, text: "x", done } });
  expect(taskState([])).toBe("none");
  expect(taskState([t(true), t(false)])).toBe("open");
  expect(taskState([t(true), t(true)])).toBe("done");
});

test("isPast compares the occurrence's local end with now", () => {
  const now = new Date(2026, 11, 18, 12, 0);
  expect(isPast(occ("2026-12-17", 600, 660), now)).toBe(true);
  expect(isPast(occ("2026-12-18", 600, 720), now)).toBe(true);
  expect(isPast(occ("2026-12-18", 600, 721), now)).toBe(false);
  expect(isPast(occ("2026-12-19", 0, 30), now)).toBe(false);
  expect(isPast(occ("2026-12-18", 0, 1440, { allDay: true }), now)).toBe(false);
});

test("hm", () => {
  expect(hm(0)).toBe("00:00");
  expect(hm(545)).toBe("09:05");
  expect(hm(1440)).toBe("24:00");
});

test("clock: a time of day the locale's way", () => {
  expect(clock(545, "en-GB")).toBe("09:05");
  expect(clock(13 * 60, "en-US")).toMatch(/^01:00\sPM$/);
});

test("lookBackRange: reaches 35 days before a recurring meeting, unless the view has moved well past it", () => {
  const week = { from: "2026-12-21", to: "2026-12-28" };
  expect(lookBackRange(week, "2026-12-22")).toEqual({ from: "2026-11-17", to: "2026-12-28" });
  const next = { from: "2027-01-04", to: "2027-01-11" };
  expect(lookBackRange(next, "2026-12-22")).toEqual({ from: "2026-11-17", to: "2027-01-11" });
  const far = { from: "2027-06-07", to: "2027-06-14" };
  expect(lookBackRange(far, "2026-12-22")).toEqual(far);
  const before = { from: "2026-10-05", to: "2026-10-12" };
  expect(lookBackRange(before, "2026-12-22")).toEqual(before);
  expect(lookBackRange(week, undefined)).toEqual(week);
});

test("month and day headings, and stepping by month", () => {
  expect(monthTitle("2026-12-18", "en-US")).toBe("December 2026");
  expect(dayTitle("2026-12-16", "en-US")).toBe("Wednesday, December 16");
  expect(shiftMonth("2026-12-31", 1)).toBe("2027-01-01");
  expect(shiftMonth("2026-03-31", -1)).toBe("2026-02-01");
});

test("duration in words", () => {
  expect(duration(45)).toBe("45 minutes");
  expect(duration(60)).toBe("1 hour");
  expect(duration(150)).toBe("2 hours 30 minutes");
  expect(duration(1)).toBe("1 minute");
});

test("autoOpen: running meeting, else next, else the first that still owes something", () => {
  const item = (id: string, day: string, start: number, end: number, owed = 0, extra: Partial<Occurrence> = {}) =>
    ({ o: occ(day, start, end, { rec: { id } as EventRecord, ...extra }), owed });
  const now = new Date(2026, 11, 16, 10, 40);
  const today = "2026-12-16";
  const day = [item("a", today, 540, 570, 1), item("b", today, 600, 660), item("c", today, 780, 840, 2)];
  expect(autoOpen(day, now)).toBe("b");
  expect(autoOpen([item("late", today, 630, 690), item("owes", today, 600, 660, 3)], now)).toBe("owes"); // both running
  expect(autoOpen([item("early", today, 600, 660), item("late", today, 630, 690)], now)).toBe("late");
  expect(autoOpen([day[0], day[2]], now)).toBe("c"); // nothing running: the next one, owed or not
  expect(autoOpen([item("allday", today, 0, 1440, 0, { allDay: true }), day[2]], now)).toBe("c");
  expect(autoOpen(day, new Date(2026, 11, 16, 20, 0))).toBe("a"); // day over
  expect(autoOpen([item("x", "2026-12-18", 600, 660), item("y", "2026-12-18", 700, 760, 1)], now)).toBe("y");
  expect(autoOpen([item("x", "2026-12-18", 600, 660)], now)).toBeUndefined();
});

test("dayDots: up to four as they are, more as three with the open ones kept", () => {
  expect(dayDots([])).toEqual({ dots: [], more: false });
  expect(dayDots([false, true, false, false])).toEqual({ dots: [false, true, false, false], more: false });
  expect(dayDots([false, false, false, false, false])).toEqual({ dots: [false, false, false], more: true });
  expect(dayDots([false, false, false, false, false, false, true])).toEqual({ dots: [true, false, false], more: true });
});
