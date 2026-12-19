// Errors and sync status as text for people (no obsidian import, unit-tested). Every string here is fixed or comes from
// our own error classes (GcalError messages are fixed texts plus a settings value); raw JS, parser, exec or network
// error text never reaches a title or detail.
import { clock } from "./calview";
import { viewLocale } from "./locale";
import { GcalError, LOGIN_CMD } from "./gcal";
import { ymd } from "./range";
import { StoreError } from "./store";

/** action: what the status button does. settings = open this plugin's settings; retry = sync again; login = Google sign-in. */
export type HumanError = { title: string; detail?: string; action?: "settings" | "retry" | "login" | "none" };

/** loading: before the plugin is ready (see main.ts onLayoutReady). lastOkAt: ms epoch of the last "ok" sync this session. */
export type SyncStatus = { phase: "loading" | "idle" | "syncing" | "signin" | "setup" | "error"; lastOkAt?: number; error?: HumanError };

export const SETUP_NEEDED: HumanError = {
  title: "Set up Google Calendar",
  detail: "Set the gcloud path and quota project in the plugin settings.",
  action: "settings",
};

export const BAD_PATH: HumanError = {
  title: "Fix the events file path",
  detail: "Set a valid events file path (.yaml or .yml, relative to the vault) in settings.",
  action: "settings",
};

export const NOT_READY: HumanError = { title: "Still loading", detail: "Google Calendar Events is still loading; try again in a moment.", action: "retry" };

export const CANT_REACH: HumanError = {
  title: "Can't reach Google Calendar",
  detail: "Check your internet connection, then press Sync.",
  action: "retry",
};

const GENERIC: HumanError = {
  title: "Something unexpected went wrong",
  detail: "Nothing was changed. Try again; if it keeps happening, check the developer console (Ctrl/Cmd+Shift+I) and report it.",
  action: "retry",
};

const VAULT: HumanError = {
  title: "Couldn't read or write a file in the vault",
  detail: "Nothing was changed. Check that the events file and its folder can be written, then try again.",
  action: "retry",
};

const GCAL: Record<GcalError["kind"], [string, "settings" | "retry" | "login"]> = {
  login: ["Google sign-in needed", "login"],
  no_gcloud: ["gcloud not found", "settings"],
  api_disabled: ["Google Calendar API is not enabled", "settings"],
  forbidden: ["No permission to use the quota project", "settings"],
  no_project: ["Quota project not found", "settings"],
  not_found: ["A calendar ID in settings was not found", "settings"],
  transient: ["Google Calendar is not responding", "retry"],
  other: ["Google Calendar request failed", "retry"],
};

const UNCHANGED = "Fix the events file; nothing was changed.";
const STORE: Record<Exclude<StoreError["kind"], "yaml">, [string, string]> = {
  shape: ["The events file has an unexpected structure", `It must start with "version: 1" and an "events:" list. ${UNCHANGED}`],
  version: ["The events file has an unsupported version", `Only "version: 1" is supported. ${UNCHANGED}`],
  events: ["The events file has no events list", `"events:" must be a list. ${UNCHANGED}`],
  event: ["An entry in the events file isn't an event", `Each item under "events:" must be a mapping (key: value lines). ${UNCHANGED}`],
  date: ["An event in the events file has an invalid date", `A start, end or original start time could not be read. ${UNCHANGED}`],
};

export function humanError(e: unknown): HumanError {
  if (e instanceof GcalError) {
    const [title, action] = GCAL[e.kind] ?? GCAL.other;
    return { title, detail: e.message, action };
  }
  if (e instanceof StoreError) {
    if (e.kind === "yaml") {
      const at = e.line ? `Problem near line ${e.line}${e.col ? `, column ${e.col}` : ""}. ` : "";
      return { title: "The events file isn't valid YAML", detail: `${at}Fix the file; nothing was changed.`, action: "retry" };
    }
    const [title, detail] = STORE[e.kind];
    return { title, detail, action: "retry" };
  }
  const code = (e as { code?: unknown } | null | undefined)?.code;
  if (typeof code === "string" && /^E[A-Z]+$/.test(code)) return VAULT; // Node fs errno (EACCES, ENOSPC, ...)
  return GENERIC;
}

/** Error from the fetch phase of a sync: anything that is not a GcalError is a network failure (offline, DNS, TLS). */
export const fetchError = (e: unknown): HumanError => (e instanceof GcalError ? humanError(e) : CANT_REACH);

/** Some calendars failed while others synced (so something was written). Title and action come from the first failure;
 *  a non-GcalError there is a network failure, like in the fetch phase. */
export function partialError(failed: { calendarId: string; err?: unknown }[]): HumanError {
  const first = fetchError(failed[0]?.err);
  const title = failed.length === 1 ? first.title : `${failed.length} calendars didn't sync`;
  return { title, detail: `Not synced: ${failed.map((f) => f.calendarId).join(", ")}. ${first.detail ?? ""}`.trim(), action: first.action };
}

export type StatusEvent =
  | { type: "ready"; problem?: HumanError } // plugin finished loading (main.ts onLayoutReady)
  | { type: "setup"; problem: HumanError } // gcloud path / quota project missing or events-file path invalid
  | { type: "configOk" } // settings complete again: leave setup
  | { type: "start" } // a sync began
  | { type: "signin" } // waiting for the user to sign in to Google in the browser
  | { type: "ok"; at: number } // every calendar fetched and written
  | { type: "fail"; error: HumanError }; // full failure, partial failure or unexpected error

/** The single status transition function; lastOkAt survives everything but a newer success. */
export function nextStatus(prev: SyncStatus, ev: StatusEvent): SyncStatus {
  const lastOkAt = prev.lastOkAt;
  switch (ev.type) {
    case "ready": return ev.problem ? { phase: "setup", lastOkAt, error: ev.problem } : { phase: "idle", lastOkAt };
    case "setup": return { phase: "setup", lastOkAt, error: ev.problem };
    case "configOk": return prev.phase === "setup" ? { phase: "idle", lastOkAt } : prev;
    case "start": return { phase: "syncing", lastOkAt };
    case "signin": return { phase: "signin", lastOkAt };
    case "ok": return { phase: "idle", lastOkAt: ev.at };
    case "fail": return { phase: "error", lastOkAt, error: ev.error };
  }
}

export const noticeText = (h: HumanError): string => (h.detail ? `${h.title}. ${h.detail}` : h.title);

/** Splits the login command off an error detail, so it can be shown and copied on its own. */
export function splitCommand(detail: string): { text: string; command?: string } {
  if (!detail.includes(LOGIN_CMD)) return { text: detail };
  return { text: detail.replace(LOGIN_CMD, "").trim(), command: LOGIN_CMD };
}

/** Short toolbar text. Times are local; locale only affects the weekday name. */
export function statusText(s: SyncStatus, now: number, locale: string | undefined = viewLocale): string {
  switch (s.phase) {
    case "loading": return "Loading…";
    case "syncing": return "Syncing…";
    case "signin": return "Waiting for Google sign-in…";
    case "setup": return s.error?.title ?? SETUP_NEEDED.title;
    case "error": return `Sync failed: ${s.error?.title ?? GENERIC.title}`;
  }
  if (s.lastOkAt === undefined) return "Not synced yet";
  const min = Math.floor((now - s.lastOkAt) / 60_000);
  if (min < 1) return "Synced just now";
  if (min < 60) return `Synced ${min} min ago`;
  const at = new Date(s.lastOkAt);
  const time = clock(at.getHours() * 60 + at.getMinutes(), locale);
  if (ymd(at) === ymd(new Date(now))) return `Synced today ${time}`;
  return `Synced ${new Intl.DateTimeFormat(locale, { weekday: "short" }).format(at)} ${time}`;
}

/** What the hidden live region should say, given the key it last announced (start with "ok"); undefined = stay quiet.
 *  Only failures, setup and recovery from them are announced, so quiet polls and navigation fetches say nothing.
 *  manual: the user pressed Sync/Retry, so the result is announced even when it equals the last one. */
export function liveText(prevKey: string, s: SyncStatus, now: number, manual = false): { key: string; text: string } | undefined {
  if (s.phase === "syncing" || s.phase === "loading") return undefined;
  const key = s.phase === "error" || s.phase === "setup" ? `${s.phase}|${s.error?.title ?? ""}` : s.phase === "signin" ? "signin" : "ok";
  return key === prevKey && !manual ? undefined : { key, text: statusText(s, now) };
}

/** What clicking the status does; undefined = plain text. */
export function statusAction(s: SyncStatus): "settings" | "retry" | "login" | undefined {
  if (s.phase === "setup") return "settings";
  if (s.phase === "signin") return "login"; // opens the sign-in page again
  if (s.phase !== "error") return undefined;
  const a = s.error?.action ?? "retry";
  return a === "none" ? undefined : a;
}
