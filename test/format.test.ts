import { expect, test } from "bun:test";
import { descriptionKind, person, textToLines, whenText, declined, joinLinks, eventLabel } from "../src/format";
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
    .toMatch(/^Fri, Dec 18, 10:00\sAM – 11:30\sAM$/);
  expect(whenText(rec({ start: { dateTime: iso(2026, 12, 18, 22) }, end: { dateTime: iso(2026, 12, 19, 1) } }), "en-US"))
    .toMatch(/^Fri, Dec 18, 10:00\sPM – Sat, Dec 19, 01:00\sAM$/);
  expect(whenText(rec({ start: { dateTime: iso(2026, 12, 18, 22) } }), "en-GB")).toMatch(/18 Dec.*22:00$/);
});

test("whenText: junk", () => {
  for (const r of [rec({}), rec({ start: { dateTime: "nope" } }), rec({ start: "x" }), rec({ start: { date: "2026-13-01" } })])
    expect(whenText(r, "en-US")).toBe("(no time)");
});

const ev = (extra: Record<string, unknown>) => ({ id: "evt-aaaaaaaa", ...extra }) as never;

test("declined: only the calendar's own attendee entry counts", () => {
  expect(declined(ev({ attendees: [{ self: true, responseStatus: "declined" }] }))).toBe(true);
  expect(declined(ev({ attendees: [{ responseStatus: "declined" }, { self: true, responseStatus: "accepted" }] }))).toBe(false);
  expect(declined(ev({}))).toBe(false);
  expect(declined(ev({ attendees: [null, "junk"] }))).toBe(false);
});

test("joinLinks: conference entry, then duplicates in location and description collapse", () => {
  const rec = ev({
    conferenceData: { entryPoints: [
      { entryPointType: "video", uri: "https://us02web.zoom.us/j/123?pwd=abc" },
      { entryPointType: "phone", uri: "tel:+1-555" },
    ] },
    location: "https://zoom.us/j/123",
    description: '<a href="https://us02web.zoom.us/j/123?pwd=abc">join</a> numbers: https://us02web.zoom.us/u/kxyz',
  });
  expect(joinLinks(rec)).toEqual([{ url: "https://us02web.zoom.us/j/123?pwd=abc", label: "Join Zoom" }]);
});

test("joinLinks: Zoom found in free text, entities and trailing punctuation removed, password variant preferred", () => {
  expect(joinLinks(ev({ location: "https://acme.zoom.us/j/9.", description: "&lt;https://acme.zoom.us/j/9?pwd=x&amp;uname=y&gt;" })))
    .toEqual([{ url: "https://acme.zoom.us/j/9?pwd=x&uname=y", label: "Join Zoom" }]);
  expect(joinLinks(ev({ description: "Room: (https://zoom.us/my/peter)." }))).toEqual([{ url: "https://zoom.us/my/peter", label: "Join Zoom" }]);
});

test("joinLinks: Meet is labelled and listed after Zoom; lookalikes and non-https are ignored", () => {
  expect(joinLinks(ev({ hangoutLink: "https://meet.google.com/abc-defg-hij", location: "https://zoom.us/j/1" })).map((l) => l.label))
    .toEqual(["Join Zoom", "Join Google Meet"]);
  expect(joinLinks(ev({
    location: "https://zoom.us.evil.example/j/1 http://zoom.us/j/2 https://example.com/j/3",
    conferenceData: { entryPoints: [{ entryPointType: "video", uri: "javascript:alert(1)" }] },
  }))).toEqual([]);
  expect(joinLinks(ev({ conferenceData: "junk", location: 5 }))).toEqual([]);
});

test("eventLabel names the day and the states that are otherwise only styling", () => {
  const rec = { start: { dateTime: "2026-12-16T10:00:00" }, end: { dateTime: "2026-12-16T11:00:00" },
    remote: { state: "missing" }, attendees: [{ self: true, responseStatus: "declined" }] } as unknown as EventRecord;
  const label = eventLabel(rec, "Retro", "open", "en-US");
  for (const part of ["Retro", "Wed, Dec 16", "declined", "removed from Google Calendar", "open tasks"]) expect(label).toContain(part);
  expect(eventLabel({ start: { date: "2026-12-16" } } as unknown as EventRecord, "Off", "none", "en-US")).toBe("Off, Wed, Dec 16, local event");
});
