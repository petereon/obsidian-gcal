import { expect, test } from "bun:test";
import { displayTitle, instant, newId, splitGoogleEvent } from "../src/schema";
import { gev } from "./helpers";

test("newId format and uniqueness", () => {
  const taken = new Set<string>(); const a = newId(taken);
  expect(a).toMatch(/^evt-[a-z2-7]{8}$/); taken.add(a); expect(newId(taken)).not.toBe(a);
});
test("instant normalises offsets and all-day", () => {
  expect(instant({ dateTime: "2026-12-21T10:00:00+01:00" })).toBe(instant({ dateTime: "2026-12-21T09:00:00Z" }));
  expect(instant({ date: "2026-12-24" })).toBe("date:2026-12-24"); expect(instant(undefined)).toBeUndefined();
});
test("splitGoogleEvent moves housekeeping to remote, passes the rest through", () => {
  const { body, remote } = splitGoogleEvent({ ...gev(), fooBar: 1 }, { calendarId: "c1", accessRole: "owner", now: "2026-12-18T10:00:00Z" });
  for (const k of ["id","etag","iCalUID","htmlLink","sequence","created","updated","kind"]) expect(body).not.toHaveProperty(k);
  expect(body).toMatchObject({ summary: "Team sync", fooBar: 1, eventType: "default" });
  expect(remote).toMatchObject({ calendar_id: "c1", id: "evt_timed_001", ical_uid: "uid-1@google.com", state: "active", also_in: [], recurring_event_id: null });
});
test("splitGoogleEvent: cancelled → state cancelled; instance fields captured", () => {
  const { remote } = splitGoogleEvent(gev({ status: "cancelled", recurringEventId: "r1", originalStartTime: { dateTime: "2026-12-21T10:00:00+01:00" } }), { calendarId: "c1", now: "x" });
  expect(remote.state).toBe("cancelled"); expect(remote.recurring_event_id).toBe("r1");
});
test("displayTitle falls back", () => { expect(displayTitle({ id:"x", ids:[], tags:[], notes:"", reschedules:[], remote:null } as any)).toBe("(no title)"); });
