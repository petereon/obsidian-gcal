import { expect, test } from "bun:test";
import { clock, hm, hourLabel, isPast, keepAttr, lookBackRange, nowLine, safeHref, scrollMinute, shiftAnchor, STRIP_TAGS, taskState, toolbarTitle, visibleRange } from "../src/calview";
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

test("toolbarTitle: week within a month, across months, across years; month", () => {
  expect(norm(toolbarTitle("week", "2026-12-18", "en-US"))).toBe("December 14 – 20, 2026");
  expect(norm(toolbarTitle("week", "2026-12-02", "en-US"))).toBe("November 30 – December 6, 2026");
  expect(norm(toolbarTitle("week", "2026-12-31", "en-US"))).toBe("December 28, 2026 – January 3, 2027");
  expect(toolbarTitle("month", "2026-12-18", "en-US")).toBe("December 2026");
});

test("visibleRange and shiftAnchor", () => {
  expect(visibleRange("week", "2026-12-18")).toEqual({ from: "2026-12-14", to: "2026-12-21" });
  expect(visibleRange("month", "2026-12-18")).toEqual({ from: "2026-11-30", to: "2027-01-04" });
  expect(shiftAnchor("week", "2026-12-18", 1)).toBe("2026-12-25");
  expect(shiftAnchor("week", "2026-12-18", -1)).toBe("2026-12-11");
  expect(shiftAnchor("month", "2026-12-31", 1)).toBe("2027-01-01");
  expect(shiftAnchor("month", "2026-03-31", -1)).toBe("2026-02-01");
});

test("scrollMinute: earliest timed start of the week, else 07:00", () => {
  expect(scrollMinute([])).toBe(420);
  expect(scrollMinute([occ("2026-12-15", 0, 1440, { allDay: true })])).toBe(420);
  expect(scrollMinute([occ("2026-12-15", 600, 660), occ("2026-12-17", 510, 540)])).toBe(510);
  // the tail of an overnight event starts at an artificial 00:00
  expect(scrollMinute([occ("2026-12-15", 0, 120, { continuesBefore: true }), occ("2026-12-16", 900, 960)])).toBe(900);
});

test("nowLine: position in today's column or null", () => {
  const week = { from: "2026-12-14", to: "2026-12-21" };
  expect(nowLine(week, new Date(2026, 11, 18, 12, 0))).toEqual({ col: 4, frac: 0.5 });
  expect(nowLine(week, new Date(2026, 11, 14, 0, 0))).toEqual({ col: 0, frac: 0 });
  expect(nowLine(week, new Date(2026, 11, 21, 9, 0))).toBeNull();
  expect(nowLine(week, new Date(2026, 11, 13, 23, 59))).toBeNull();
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

test("hourLabel: no leading zero on a 12-hour locale, 24-hour ones keep theirs", () => {
  expect(norm(hourLabel(9, "en-US"))).toBe("9 AM");
  expect(norm(hourLabel(12, "en-US"))).toBe("12 PM");
  expect(norm(hourLabel(9, "en-GB"))).toBe("09:00");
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

test("narrow week view: days start at the anchor and step by the same count", () => {
  expect(visibleRange("week", "2026-12-20", 3)).toEqual({ from: "2026-12-20", to: "2026-12-23" });
  expect(visibleRange("month", "2026-12-18", 3)).toEqual(visibleRange("month", "2026-12-18"));
  expect(shiftAnchor("week", "2026-12-30", 1, 3)).toBe("2027-01-02");
  expect(norm(toolbarTitle("week", "2026-12-16", "en-US", 3))).toBe("December 16 – 18, 2026");
});
