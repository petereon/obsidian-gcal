import { expect, test } from "bun:test";
import { GcalError, LOGIN_CMD } from "../src/gcal";
import { BAD_PATH, CANT_REACH, fetchError, humanError, liveText, nextStatus, noticeText, partialError, SETUP_NEEDED, splitCommand, statusAction, statusText } from "../src/humanize";
import { parseStore, StoreError } from "../src/store";
import { syncText } from "../src/sync";
import { OPTS } from "./helpers";

const storeErr = (text: string) => {
  try { parseStore(text); } catch (e) { return e; }
  throw new Error("expected a StoreError");
};
const GENERIC = "Something unexpected went wrong";

test("GcalError kinds map to a short title, our own message as detail, and an action", () => {
  const cases: [GcalError["kind"], string, "settings" | "retry" | "login"][] = [
    ["login", "Google sign-in needed", "login"],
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

test("partialError: a network failure first reads as offline, not as an internal error, and does not claim nothing changed", () => {
  const h = partialError([{ calendarId: "a", err: new TypeError("Failed to fetch") }, { calendarId: "b", err: new GcalError("transient", "T.") }]);
  expect(h.detail).toBe(`Not synced: a, b. ${CANT_REACH.detail}`);
  const one = partialError([{ calendarId: "a", err: new Error("net::ERR_TIMED_OUT") }]);
  expect(one.title).toBe(CANT_REACH.title);
  for (const x of [h, one]) {
    expect(x.action).toBe("retry");
    expect(JSON.stringify(x)).not.toMatch(/Nothing was changed|unexpected|console|net::|Failed to fetch/);
  }
});

test("noticeText joins title and detail", () => {
  expect(noticeText({ title: "A", detail: "B c." })).toBe("A. B c.");
  expect(noticeText({ title: "A" })).toBe("A");
});

test("setup problems map to a setup status whose action opens settings", () => {
  for (const problem of [SETUP_NEEDED, BAD_PATH]) {
    const s = nextStatus({ phase: "idle", lastOkAt: 5 }, { type: "setup", problem });
    expect(s).toEqual({ phase: "setup", lastOkAt: 5, error: problem });
    expect(statusAction(s)).toBe("settings");
  }
});

test("nextStatus transitions", () => {
  const err = { title: "x", action: "retry" as const };
  // loading → ready
  expect(nextStatus({ phase: "loading" }, { type: "ready" })).toEqual({ phase: "idle", lastOkAt: undefined });
  expect(nextStatus({ phase: "loading" }, { type: "ready", problem: SETUP_NEEDED })).toEqual({ phase: "setup", lastOkAt: undefined, error: SETUP_NEEDED });
  // start keeps lastOkAt, drops the error
  expect(nextStatus({ phase: "error", lastOkAt: 7, error: err }, { type: "start" })).toEqual({ phase: "syncing", lastOkAt: 7 });
  // success: idle with the new time, error cleared
  expect(nextStatus({ phase: "syncing", lastOkAt: 7 }, { type: "ok", at: 99 })).toEqual({ phase: "idle", lastOkAt: 99 });
  // failure (full, partial or unexpected) keeps the last good time
  expect(nextStatus({ phase: "syncing", lastOkAt: 7 }, { type: "fail", error: err })).toEqual({ phase: "error", lastOkAt: 7, error: err });
  const partial = partialError([{ calendarId: "c", err: new GcalError("not_found", "m") }]);
  expect(nextStatus({ phase: "syncing" }, { type: "fail", error: partial })).toEqual({ phase: "error", lastOkAt: undefined, error: partial });
  expect(nextStatus({ phase: "syncing" }, { type: "fail", error: humanError(new TypeError("x")) }).phase).toBe("error");
  // complete config: setup → idle; other phases unchanged
  expect(nextStatus({ phase: "setup", lastOkAt: 3, error: SETUP_NEEDED }, { type: "configOk" })).toEqual({ phase: "idle", lastOkAt: 3 });
  const e = { phase: "error" as const, lastOkAt: 3, error: err };
  expect(nextStatus(e, { type: "configOk" })).toBe(e);
});

test("statusText", () => {
  const now = new Date(2026, 11, 19, 15, 30, 0).getTime();
  const at = (d: number, h: number, m: number) => new Date(2026, 11, d, h, m).getTime();
  expect(statusText({ phase: "loading" }, now)).toBe("Loading…");
  expect(statusText({ phase: "syncing", lastOkAt: now }, now)).toBe("Syncing…");
  expect(statusText({ phase: "idle" }, now)).toBe("Not synced yet");
  expect(statusText({ phase: "idle", lastOkAt: now - 30_000 }, now)).toBe("Synced just now");
  expect(statusText({ phase: "idle", lastOkAt: now - 5 * 60_000 }, now)).toBe("Synced 5 min ago");
  expect(statusText({ phase: "idle", lastOkAt: now - 59_999 }, now)).toBe("Synced just now");
  expect(statusText({ phase: "idle", lastOkAt: now - 60_000 }, now)).toBe("Synced 1 min ago");
  expect(statusText({ phase: "idle", lastOkAt: now - 59 * 60_000 - 59_999 }, now)).toBe("Synced 59 min ago");
  expect(statusText({ phase: "idle", lastOkAt: now - 60 * 60_000 }, now, "en-GB")).toBe("Synced today 14:30");
  expect(statusText({ phase: "idle", lastOkAt: at(19, 14, 5) }, now, "en-GB")).toBe("Synced today 14:05");
  expect(statusText({ phase: "idle", lastOkAt: at(14, 9, 0) }, now, "en-GB")).toBe("Synced Mon 09:00");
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

test("liveText: announces only failures, setup and recovery (plus a manual sync's result), never a quiet poll", () => {
  const now = Date.now();
  const err = { phase: "error" as const, error: { title: "Google sign-in needed" } };
  // quiet poll / navigation: idle → syncing → idle says nothing
  expect(liveText("ok", { phase: "syncing", lastOkAt: 1 }, now)).toBeUndefined();
  expect(liveText("ok", { phase: "idle", lastOkAt: now }, now)).toBeUndefined();
  expect(liveText("ok", { phase: "loading" }, now)).toBeUndefined();
  // a failure is announced once; the same failure on the next poll is not
  expect(liveText("ok", err, now)).toEqual({ key: "error|Google sign-in needed", text: "Sync failed: Google sign-in needed" });
  expect(liveText("error|Google sign-in needed", err, now)).toBeUndefined();
  expect(liveText("error|Google sign-in needed", { phase: "syncing" }, now)).toBeUndefined();
  // recovery and setup
  expect(liveText("error|Google sign-in needed", { phase: "idle", lastOkAt: now }, now)).toEqual({ key: "ok", text: "Synced just now" });
  expect(liveText("ok", { phase: "setup", error: SETUP_NEEDED }, now)?.text).toBe("Set up Google Calendar");
  // manual sync: its result is announced even when nothing changed, but not while it runs
  expect(liveText("ok", { phase: "idle", lastOkAt: now }, now, true)).toEqual({ key: "ok", text: "Synced just now" });
  expect(liveText("error|Google sign-in needed", err, now, true)?.text).toBe("Sync failed: Google sign-in needed");
  expect(liveText("ok", { phase: "syncing" }, now, true)).toBeUndefined();
});

test("splitCommand takes the login command out of an error detail", () => {
  expect(splitCommand(`Google rejected the login. Run: ${LOGIN_CMD}`)).toEqual({ text: "Google rejected the login. Run:", command: LOGIN_CMD });
  expect(splitCommand("Check your connection.")).toEqual({ text: "Check your connection." });
});

test("sign-in: login errors are clickable and waiting can be reopened", () => {
  const failed = nextStatus({ phase: "syncing" }, { type: "fail", error: humanError(new GcalError("login", "x")) });
  expect(statusAction(failed)).toBe("login");
  const waiting = nextStatus(failed, { type: "signin" });
  expect(statusText(waiting, 0)).toBe("Waiting for Google sign-in…");
  expect(statusAction(waiting)).toBe("login");
});
