import { expect, test } from "bun:test";
import { descriptionKind, person, textToLines, whenText } from "../src/format";
import type { EventRecord } from "../src/schema";

const iso = (y: number, m: number, d: number, h = 0, mi = 0) => new Date(y, m - 1, d, h, mi).toISOString();
const rec = (extra: Record<string, unknown>) => ({ id: "evt-1", ids: [], tags: [], notes: "", reschedules: [], remote: null, ...extra }) as EventRecord;

test("person", () => {
  expect(person({ email: "a@b.c", displayName: "A B" })).toBe("A B <a@b.c>");
  expect(person({ email: "a@b.c" })).toBe("a@b.c");
  expect(person({ displayName: "A B" })).toBe("A B");
  for (const junk of [undefined, null, 42, [], {}, { email: 5 }]) expect(person(junk)).toBe("");
  expect(person("x@y.z")).toBe("x@y.z");
  const self = person({ self: true, email: "e" });
  expect(self).toBe("e");
  for (const s of [self, person({ email: "a", displayName: "b", self: true })]) {
    expect(s).not.toContain("{");
    expect(s).not.toContain('"email"');
  }
});

test("descriptionKind", () => {
  expect(descriptionKind("plain <3 love")).toBe("text");
  expect(descriptionKind("a < b > c")).toBe("text");
  expect(descriptionKind("a<br>b")).toBe("html");
  expect(descriptionKind("<p>x</p>")).toBe("html");
  expect(descriptionKind('<a href="x">y</a>')).toBe("html");
});

test("textToLines", () => {
  expect(textToLines("a\r\nb\nc")).toEqual(["a", "b", "c"]);
});

test("whenText: all-day", () => {
  const multi = whenText(rec({ start: { date: "2027-01-07" }, end: { date: "2027-01-12" } }), "en-US");
  expect(multi).toContain("Jan 7");
  expect(multi).toContain("Jan 11");
  expect(multi).not.toContain("Jan 12");
  expect(multi).toBe("Thu, Jan 7 – Mon, Jan 11");
  expect(whenText(rec({ start: { date: "2027-01-08" }, end: { date: "2027-01-09" } }), "en-US")).toBe("Fri, Jan 8");
  expect(whenText(rec({ start: { date: "2027-01-08" } }), "en-US")).toBe("Fri, Jan 8");
});

test("whenText: timed", () => {
  expect(whenText(rec({ start: { dateTime: iso(2026, 12, 18, 10) }, end: { dateTime: iso(2026, 12, 18, 11, 30) } }), "en-US"))
    .toBe("Fri, Dec 18, 10:00 – 11:30");
  expect(whenText(rec({ start: { dateTime: iso(2026, 12, 18, 22) }, end: { dateTime: iso(2026, 12, 19, 1) } }), "en-US"))
    .toBe("Fri, Dec 18, 22:00 – Sat, Dec 19, 01:00");
});

test("whenText: junk", () => {
  for (const r of [rec({}), rec({ start: { dateTime: "nope" } }), rec({ start: "x" }), rec({ start: { date: "2026-13-01" } })])
    expect(whenText(r, "en-US")).toBe("(no time)");
});
