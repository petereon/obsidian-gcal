import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import type { FetchedCalendar } from "./reconcile";
import type { GEvent } from "./schema";

export type FetchJson = (url: string, headers: Record<string, string>) => Promise<{ status: number; json: any }>;
export type Exec = (file: string, args: string[], opts: { timeout: number }) => Promise<{ stdout: string }>;
type Sleep = (ms: number) => Promise<void>;
type Headers = Record<string, string>;

const BASE = "https://www.googleapis.com/calendar/v3";
const LOGIN_ARGS = ["auth", "application-default", "login", "--scopes=https://www.googleapis.com/auth/calendar.readonly,https://www.googleapis.com/auth/cloud-platform"];
export const LOGIN_CMD = `gcloud ${LOGIN_ARGS.join(" ")}`;

export class GcalError extends Error {
  constructor(public kind: "login" | "no_gcloud" | "api_disabled" | "forbidden" | "no_project" | "not_found" | "transient" | "other", message: string) {
    super(message);
    this.name = "GcalError";
  }
}

const defaultExec: Exec = (file, args, opts) =>
  new Promise((resolve, reject) =>
    execFile(file, args, { timeout: opts.timeout }, (err, stdout) => (err ? reject(err) : resolve({ stdout }))),
  );

// gcloud itself could not be started. Only the spawn error code is read.
function notRunnable(e: unknown, path: string): GcalError | undefined {
  const code = (e as { code?: unknown } | null)?.code;
  if (code === "ENOENT") return new GcalError("no_gcloud", `gcloud was not found at ${path}. Set the path in settings.`);
  if (code === "EACCES") return new GcalError("no_gcloud", `gcloud at ${path} cannot be run (not an executable file). Set the path in settings.`);
}

/**
 * Runs gcloud's browser sign-in and resolves once it has succeeded. gcloud opens the browser and waits for Google to call
 * back; the user signs in there. No stdin (it never waits for typing) and no output (nothing to show or leak). It gets its
 * own process group, so aborting or timing out also stops the Python process behind the gcloud script.
 */
export function login(gcloudPath: string, signal: AbortSignal, timeoutMs = 5 * 60_000): Promise<void> {
  return new Promise((resolve, reject) => {
    const group = process.platform !== "win32";
    const child = spawn(gcloudPath, LOGIN_ARGS, { stdio: "ignore", detached: group });
    const stop = () => {
      try { if (group && child.pid) process.kill(-child.pid); else child.kill(); } catch { /* already gone */ }
    };
    const timer = setTimeout(stop, timeoutMs);
    signal.addEventListener("abort", stop, { once: true });
    const done = (err?: GcalError) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      if (err) reject(err); else resolve();
    };
    const unfinished = () => new GcalError("login", `Google sign-in did not finish. Sign in again, or run: ${LOGIN_CMD}`);
    child.on("error", (e) => done(notRunnable(e, gcloudPath) ?? unfinished()));
    child.on("exit", (code) => done(code === 0 ? undefined : unfinished()));
  });
}

export async function getToken(gcloudPath: string, exec: Exec = defaultExec): Promise<string> {
  try {
    return (await exec(gcloudPath, ["auth", "application-default", "print-access-token"], { timeout: 20000 })).stdout.trim();
  } catch (e) {
    // Deliberately drop the cause: stdout/stderr may contain the token.
    const cannot = notRunnable(e, gcloudPath);
    if (cannot) throw cannot;
    throw new GcalError("login", `Could not get a Google access token from gcloud. Sign in, or run: ${LOGIN_CMD}`);
  }
}

export const authHeaders = (token: string, quotaProject: string): Headers => ({
  Authorization: `Bearer ${token}`,
  "X-Goog-User-Project": quotaProject,
});

export function mapError(status: number, body: any): GcalError {
  const e = body?.error;
  const reasons = new Set<string>([...(e?.errors ?? []), ...(e?.details ?? [])].map((x: any) => x?.reason));
  if (status === 401) return new GcalError("login", `Google rejected the login. Sign in, or run: ${LOGIN_CMD}`);
  if (status === 403 && (reasons.has("insufficientPermissions") || reasons.has("ACCESS_TOKEN_SCOPE_INSUFFICIENT")))
    return new GcalError("login", `This Google sign-in does not allow reading calendars. Sign in again, or run: ${LOGIN_CMD}`);
  if (status === 403 && (reasons.has("accessNotConfigured") || reasons.has("SERVICE_DISABLED")))
    return new GcalError("api_disabled", "The Google Calendar API is not enabled on the quota project. Enable it, or choose another quota project in settings.");
  if (status === 403 && reasons.has("forbidden"))
    return new GcalError("forbidden", "You lack the serviceusage.services.use permission on the quota project. Ask for access, or choose another quota project in settings.");
  if (status === 400 && (reasons.has("USER_PROJECT_DENIED") || (e?.status === "INVALID_ARGUMENT" && !reasons.has("badRequest"))))
    return new GcalError("no_project", "The quota project does not exist. Check the quota project in settings.");
  if (status === 404) return new GcalError("not_found", "Calendar ID not found. Check the calendar list in settings.");
  if (status === 429 || status >= 500) return new GcalError("transient", "Google Calendar is temporarily unavailable. Try again shortly.");
  return new GcalError("other", `Google Calendar request failed (HTTP ${status}).`);
}

const defaultSleep: Sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// One retry on 429/5xx, then map any non-2xx to a GcalError.
async function get(fetchJson: FetchJson, url: string, headers: Headers, sleep: Sleep): Promise<any> {
  let res = await fetchJson(url, headers);
  if (res.status === 429 || res.status >= 500) {
    await sleep(500);
    res = await fetchJson(url, headers);
  }
  if (res.status < 200 || res.status >= 300) throw mapError(res.status, res.json);
  return res.json;
}

async function pages(fetchJson: FetchJson, url: string, params: Record<string, string>, headers: Headers, sleep: Sleep): Promise<any[]> {
  const out: any[] = [];
  let token: string | undefined;
  do {
    const q = new URLSearchParams(token ? { ...params, pageToken: token } : params);
    const page = await get(fetchJson, `${url}?${q}`, headers, sleep);
    out.push(page);
    token = page.nextPageToken;
  } while (token);
  return out;
}

export async function listCalendars(fetchJson: FetchJson, headers: Headers, sleep: Sleep = defaultSleep) {
  const all = await pages(fetchJson, `${BASE}/users/me/calendarList`, {}, headers, sleep);
  return all.flatMap((p) => p.items ?? []) as { id: string; summary: string; primary?: boolean; accessRole: string; selected?: boolean }[];
}

export async function fetchCalendar(
  fetchJson: FetchJson,
  headers: Headers,
  calendarId: string,
  win: { timeMin: string; timeMax: string },
  sleep: Sleep = defaultSleep,
): Promise<FetchedCalendar> {
  const params = { singleEvents: "true", showDeleted: "true", maxResults: "250", timeMin: win.timeMin, timeMax: win.timeMax };
  const all = await pages(fetchJson, `${BASE}/calendars/${encodeURIComponent(calendarId)}/events`, params, headers, sleep);
  return {
    calendarId,
    accessRole: all[0].accessRole,
    timeZone: all[0].timeZone,
    events: all.flatMap((p) => p.items ?? []) as GEvent[],
    ok: true,
  };
}

export function detectGcloud(exists: (p: string) => boolean = existsSync): string | undefined {
  return [
    "/opt/homebrew/bin/gcloud",
    "/usr/local/bin/gcloud",
    `${homedir()}/google-cloud-sdk/bin/gcloud`,
    "/opt/homebrew/share/google-cloud-sdk/bin/gcloud",
  ].find(exists);
}
