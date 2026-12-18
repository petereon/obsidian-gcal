import { expect, test } from "bun:test";
import { GcalError, LOGIN_CMD } from "../src/gcal";
import { BAD_PATH, CANT_REACH, fetchError, humanError, noticeText, partialError, SETUP_NEEDED, statusAction, statusText } from "../src/humanize";
import { parseStore, StoreError } from "../src/store";
import { syncText } from "../src/sync";
import { OPTS } from "./helpers";

const storeErr = (text: string) => {
  try { parseStore(text); } catch (e) { return e; }
  throw new Error("expected a StoreError");
};
const GENERIC = "Something unexpected went wrong";

test("GcalError kinds map to a short title, our own message as detail, and an action", () => {
  const cases: [GcalError["kind"], string, "settings" | "retry"][] = [
    ["login", "Google sign-in needed", "retry"],
    ["no_gcloud", "gcloud not found", "settings"],
    ["api_disabled", "Google Calendar API is not enabled", "settings"],
    ["forbidden", "No permission to use the quota project", "settings"],
    ["no_project", "Quota project not found", "settings"],
    ["not_found", "A calendar ID in settings was not found", "settings"],
    ["transient", "Google Calendar is not responding", "retry"],
    ["other", "Google Calendar request failed", "retry"],
  ];
  for (const [kind, title, action] of cases) {
    expect(humanError(new GcalError(kind, `msg for ${kind}`))).toEqual({ title, detail: `msg for ${kind}`, action });
  }
});

test("login detail carries the gcloud command (from GcalError's own message)", () => {
  const h = humanError(new GcalError("login", `Could not get a Google access token from gcloud. Run: ${LOGIN_CMD}`));
  expect(h.detail).toContain("gcloud auth application-default login");
});

test("invalid YAML: says so, with the parser's line and column, never the parser text", () => {
  const e = storeErr("version: 1\nevents: [\n  a: b: c\n");
  expect(e).toBeInstanceOf(StoreError);
  const h = humanError(e);
  expect(h.title).toBe("The events file isn't valid YAML");
  expect(h.detail).toMatch(/^Problem near line \d+, column \d+\. Fix the file; nothing was changed\.$/);
  expect(h.action).toBe("retry");
});

test("store shape problems name the problem and say nothing was changed", () => {
  const cases: [string, string][] = [
    ["- a\n- b\n", "The events file has an unexpected structure"],
    ["version: 2\nevents: []\n", "The events file has an unsupported version"],
    ["version: 1\nevents: 3\n", "The events file has no events list"],
    ["version: 1\nevents:\n  - just a string\n", "An entry in the events file isn't an event"],
  ];
  for (const [text, title] of cases) {
    const h = humanError(storeErr(text));
    expect(h.title).toBe(title);
    expect(h.detail).toContain("nothing was changed");
  }
});

test("invalid date in the store", () => {
  const bad = "version: 1\nevents:\n  - { id: evt-aaaaaaaa, start: { dateTime: nope }, remote: null }\n  - { id: evt-bbbbbbbb, start: { dateTime: also-bad }, remote: null }\n";
  let err: unknown;
  try { syncText(bad, [], OPTS); } catch (e) { err = e; }
  const h = humanError(err);
  expect(h.title).toBe("An event in the events file has an invalid date");
  expect(h.detail).toContain("nothing was changed");
});

test("file-system errors become a vault message", () => {
  const h = humanError(Object.assign(new Error("EACCES: permission denied, open '/secret/x'"), { code: "EACCES" }));
  expect(h.title).toBe("Couldn't read or write a file in the vault");
  expect(JSON.stringify(h)).not.toContain("/secret");
});

test("junk and JS errors get the generic text, never the raw message", () => {
  const junk: unknown[] = [undefined, null, 42, "Cannot read properties of undefined (reading 'x')", new Error("boom ya29.SECRET"),
    new TypeError("Cannot read properties of undefined (reading 'setText')"), { message: "x" }];
  for (const j of junk) {
    const h = humanError(j);
    expect(h.title).toBe(GENERIC);
    expect(h.action).toBe("retry");
    const s = JSON.stringify(h);
    for (const bad of ["Cannot read", "SECRET", "boom", "see console"]) expect(s).not.toContain(bad);
    expect(h.detail).toContain("developer console (Ctrl/Cmd+Shift+I)");
  }
});

test("fetchError: GcalError as usual, anything else is a network problem", () => {
  expect(fetchError(new GcalError("transient", "m")).title).toBe("Google Calendar is not responding");
  expect(fetchError(new Error("net::ERR_INTERNET_DISCONNECTED"))).toBe(CANT_REACH);
  expect(JSON.stringify(CANT_REACH)).not.toContain("net::");
});

test("partialError: one calendar keeps its own title; several are counted; ids listed", () => {
  const one = partialError([{ calendarId: "team@x", err: new GcalError("not_found", "Calendar ID not found. Check the calendar list in settings.") }]);
  expect(one).toEqual({ title: "A calendar ID in settings was not found", detail: "Not synced: team@x. Calendar ID not found. Check the calendar list in settings.", action: "settings" });
  const two = partialError([{ calendarId: "a", err: new GcalError("transient", "T.") }, { calendarId: "b", err: new TypeError("Cannot read properties") }]);
  expect(two.title).toBe("2 calendars didn't sync");
  expect(two.detail).toBe("Not synced: a, b. T.");
  expect(two.action).toBe("retry");
  expect(JSON.stringify(two)).not.toContain("Cannot read");
});

test("noticeText joins title and detail", () => {
  expect(noticeText({ title: "A", detail: "B c." })).toBe("A. B c.");
  expect(noticeText({ title: "A" })).toBe("A");
});

test("setup errors point at settings", () => {
  expect(SETUP_NEEDED.action).toBe("settings");
  expect(BAD_PATH.action).toBe("settings");
});

test("statusText", () => {
  const now = new Date(2026, 11, 19, 15, 30, 0).getTime();
  const at = (d: number, h: number, m: number) => new Date(2026, 11, d, h, m).getTime();
  expect(statusText({ phase: "loading" }, now)).toBe("Loading…");
  expect(statusText({ phase: "syncing", lastOkAt: now }, now)).toBe("Syncing…");
  expect(statusText({ phase: "idle" }, now)).toBe("Not synced yet");
  expect(statusText({ phase: "idle", lastOkAt: now - 30_000 }, now)).toBe("Synced just now");
  expect(statusText({ phase: "idle", lastOkAt: now - 5 * 60_000 }, now)).toBe("Synced 5 min ago");
  expect(statusText({ phase: "idle", lastOkAt: at(19, 14, 5) }, now)).toBe("Synced today 14:05");
  expect(statusText({ phase: "idle", lastOkAt: at(14, 9, 0) }, now, "en-US")).toBe("Synced Mon 09:00");
  expect(statusText({ phase: "setup", error: SETUP_NEEDED }, now)).toBe("Set up Google Calendar");
  expect(statusText({ phase: "setup", error: BAD_PATH }, now)).toBe(BAD_PATH.title);
  expect(statusText({ phase: "error", error: { title: "Google sign-in needed" } }, now)).toBe("Sync failed: Google sign-in needed");
});

test("statusAction", () => {
  expect(statusAction({ phase: "idle" })).toBeUndefined();
  expect(statusAction({ phase: "syncing" })).toBeUndefined();
  expect(statusAction({ phase: "setup", error: SETUP_NEEDED })).toBe("settings");
  expect(statusAction({ phase: "error", error: { title: "x", action: "retry" } })).toBe("retry");
  expect(statusAction({ phase: "error", error: { title: "x", action: "none" } })).toBeUndefined();
  expect(statusAction({ phase: "error", error: { title: "x" } })).toBe("retry");
});
