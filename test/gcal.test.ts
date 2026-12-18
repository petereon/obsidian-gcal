import { expect, test } from "bun:test";
import errors from "./fixtures/errors.json";
import { authHeaders, detectGcloud, type Exec, fetchCalendar, type FetchJson, GcalError, getToken, listCalendars, mapError } from "../src/gcal";
import { gev } from "./helpers";

const bodyFor = (status: number, reason: string): any =>
  errors.find((b: any) => b.error.code === status && (b.error.errors?.[0]?.reason === reason || b.error.status === reason));
const noSleep = async () => {};

test("error mapping table", () => {
  const cases: [number, string, GcalError["kind"]][] = [[401,"authError","login"],[401,"required","login"],[403,"accessNotConfigured","api_disabled"],[403,"forbidden","forbidden"],[400,"INVALID_ARGUMENT","no_project"],[404,"notFound","not_found"]];
  for (const [status, reason, kind] of cases) expect(mapError(status, bodyFor(status, reason)).kind).toBe(kind);
});

test("error mapping: transient, other, and unparseable bodies", () => {
  expect(mapError(429, {}).kind).toBe("transient");
  expect(mapError(503, null).kind).toBe("transient");
  expect(mapError(400, { error: { code: 400, status: "INVALID_ARGUMENT", errors: [{ reason: "badRequest" }] } }).kind).toBe("other");
  expect(mapError(418, "<html>").kind).toBe("other");
});

test("error messages are plain sentences naming the fix and carry no body text", () => {
  expect(mapError(401, bodyFor(401, "authError")).message).toContain("gcloud auth application-default login --scopes=https://www.googleapis.com/auth/calendar.readonly,https://www.googleapis.com/auth/cloud-platform");
  for (const [s, r] of [[403, "accessNotConfigured"], [403, "forbidden"], [400, "INVALID_ARGUMENT"]] as const)
    expect(mapError(s, bodyFor(s, r)).message).toContain("quota project");
  expect(mapError(403, bodyFor(403, "forbidden")).message).not.toContain("example-project");
});

test("fetchCalendar builds exact URL, encodes the calendar id, follows pages", async () => {
  const urls: string[] = []; const pages = [{ items:[gev({id:"1"})], nextPageToken:"p2", accessRole:"owner", timeZone:"Europe/Bratislava" }, { items:[gev({id:"2"})], accessRole:"owner", timeZone:"Europe/Bratislava" }];
  const f: FetchJson = async (u) => { urls.push(u); return { status: 200, json: pages[urls.length-1] }; };
  const r = await fetchCalendar(f, {}, "en.slovak#holiday@group.v.calendar.google.com", { timeMin:"A", timeMax:"B" });
  expect(r.events.map(e=>e.id)).toEqual(["1","2"]); expect(r.ok).toBe(true); expect(r.timeZone).toBe("Europe/Bratislava");
  expect(r.accessRole).toBe("owner"); expect(r.calendarId).toBe("en.slovak#holiday@group.v.calendar.google.com");
  expect(urls[0]).toContain("/calendars/en.slovak%23holiday%40group.v.calendar.google.com/events?");
  for (const p of ["singleEvents=true","showDeleted=true","maxResults=250","timeMin=A","timeMax=B"]) expect(urls[0]).toContain(p);
  expect(urls[1]).toContain("pageToken=p2");
});

test("429 retried once then transient error", async () => {
  let calls = 0;
  const f: FetchJson = async () => { calls++; return { status: 429, json: {} }; };
  await expect(fetchCalendar(f, {}, "primary", { timeMin: "A", timeMax: "B" }, noSleep)).rejects.toMatchObject({ kind: "transient" });
  expect(calls).toBe(2);
});

test("a 5xx then success is retried and returned", async () => {
  let calls = 0;
  const f: FetchJson = async () => (++calls === 1 ? { status: 503, json: {} } : { status: 200, json: { items: [gev()], accessRole: "reader" } });
  const r = await fetchCalendar(f, {}, "primary", { timeMin: "A", timeMax: "B" }, noSleep);
  expect(calls).toBe(2); expect(r.events).toHaveLength(1); expect(r.accessRole).toBe("reader");
});

test("non-2xx is mapped and not retried", async () => {
  let calls = 0;
  const f: FetchJson = async () => { calls++; return { status: 404, json: bodyFor(404, "notFound") }; };
  await expect(fetchCalendar(f, {}, "nope", { timeMin: "A", timeMax: "B" }, noSleep)).rejects.toMatchObject({ kind: "not_found" });
  expect(calls).toBe(1);
});

test("listCalendars follows pages and passes headers", async () => {
  const seen: Record<string, string>[] = []; const urls: string[] = [];
  const pages = [{ items: [{ id: "a", summary: "A", primary: true, accessRole: "owner" }], nextPageToken: "n" }, { items: [{ id: "b", summary: "B", accessRole: "reader", selected: true }] }];
  const f: FetchJson = async (u, h) => { urls.push(u); seen.push(h); return { status: 200, json: pages[urls.length - 1] }; };
  const r = await listCalendars(f, { Authorization: "Bearer T" });
  expect(r.map((c) => c.id)).toEqual(["a", "b"]);
  expect(urls[0]).toContain("/users/me/calendarList"); expect(urls[1]).toContain("pageToken=n");
  expect(seen[0]).toEqual({ Authorization: "Bearer T" });
});

test("token never appears in errors", async () => {
  const exec: Exec = async () => { throw Object.assign(new Error("boom ya29.SECRET"), { stderr: "ya29.SECRET" }); };
  // bun's rejects.toSatisfy hands the predicate undefined, so capture the error explicitly.
  const err = await getToken("/x/gcloud", exec).catch((e: Error) => e);
  expect(err).toBeInstanceOf(GcalError); expect((err as GcalError).kind).toBe("login");
  expect((err as Error).message).not.toContain("SECRET");
  const ok: Exec = async () => ({ stdout: "ya29.SECRET\n" }); expect(await getToken("/x/gcloud", ok)).toBe("ya29.SECRET");
});

test("getToken: a missing or non-executable gcloud is no_gcloud, judged by err.code only", async () => {
  for (const code of ["ENOENT", "EACCES"]) {
    const exec: Exec = async () => { throw Object.assign(new Error("spawn ya29.SECRET"), { code, stderr: "ya29.SECRET" }); };
    const err = (await getToken("/bad/gcloud", exec).catch((e: Error) => e)) as GcalError;
    expect(err).toBeInstanceOf(GcalError);
    expect(err.kind).toBe("no_gcloud");
    expect(err.message).toContain("/bad/gcloud");
    expect(err.message).toContain("Set the path in settings");
    expect(err.message).not.toContain("SECRET");
  }
  // exit code, timeout, or a message that merely mentions ENOENT: still a login problem
  for (const e of [Object.assign(new Error("x"), { code: 1 }), Object.assign(new Error("x"), { killed: true, code: null }), new Error("ENOENT"), null]) {
    const err = (await getToken("/x/gcloud", async () => { throw e; }).catch((x: Error) => x)) as GcalError;
    expect(err.kind).toBe("login");
  }
});

test("getToken invokes gcloud with fixed args and a timeout", async () => {
  let call: [string, string[], { timeout: number }] | undefined;
  await getToken("/x/gcloud", async (f, a, o) => { call = [f, a, o]; return { stdout: "T" }; });
  expect(call).toEqual(["/x/gcloud", ["auth", "application-default", "print-access-token"], { timeout: 20000 }]);
});

test("authHeaders", () => { expect(authHeaders("T","P")).toEqual({ Authorization: "Bearer T", "X-Goog-User-Project": "P" }); });

test("detectGcloud returns first existing candidate", () => {
  expect(detectGcloud(p => p === "/usr/local/bin/gcloud")).toBe("/usr/local/bin/gcloud");
  expect(detectGcloud(() => false)).toBeUndefined();
});
