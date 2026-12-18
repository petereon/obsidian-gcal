export type GTime = { date?: string; dateTime?: string; timeZone?: string };
export type GEvent = {
  id: string; status: string; start?: GTime; end?: GTime;
  iCalUID?: string; etag?: string; summary?: string; [k: string]: unknown;
};

export interface Remote {
  source: "google_calendar";
  calendar_id: string;
  id: string;
  ical_uid: string;
  etag: string;
  sequence: number;
  html_link?: string;
  created?: string;
  updated?: string;
  recurring_event_id: string | null;
  original_start_time: GTime | null;
  access_role?: string;
  calendar_time_zone?: string;
  first_seen_at: string;
  synced_at: string;
  state: "active" | "cancelled" | "missing";
  also_in: { calendar_id: string; id: string; etag: string }[];
}

export interface Reschedule {
  at: string;
  from: { start?: GTime; end?: GTime };
  to: { start?: GTime; end?: GTime };
}

export interface EventRecord {
  id: string;
  ids: string[];
  tags: string[];
  notes: string;
  reschedules: Reschedule[];
  remote: Remote | null;
  [bodyField: string]: unknown;
}

export interface Store { version: 1; events: EventRecord[] }

const ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";

export function newId(taken: Set<string>): string {
  for (;;) {
    const bytes = crypto.getRandomValues(new Uint8Array(8));
    const id = "evt-" + Array.from(bytes, (b) => ALPHABET[b & 31]).join("");
    if (!taken.has(id)) return id;
  }
}

export function instant(t?: GTime): string | undefined {
  if (t?.dateTime) return new Date(t.dateTime).toISOString();
  if (t?.date) return `date:${t.date}`;
  return undefined;
}

// Housekeeping fields that move out of the body (kind is dropped outright).
const HOUSEKEEPING = ["kind", "id", "etag", "iCalUID", "htmlLink", "sequence", "created", "updated", "recurringEventId", "originalStartTime"];

export function splitGoogleEvent(
  g: GEvent,
  ctx: { calendarId: string; accessRole?: string; calendarTimeZone?: string; now: string },
): { body: Record<string, unknown>; remote: Remote } {
  const body: Record<string, unknown> = { ...g };
  for (const k of HOUSEKEEPING) delete body[k];
  const remote: Remote = {
    source: "google_calendar",
    calendar_id: ctx.calendarId,
    id: g.id,
    ical_uid: g.iCalUID ?? "",
    etag: g.etag ?? "",
    sequence: (g.sequence as number | undefined) ?? 0,
    recurring_event_id: (g.recurringEventId as string | undefined) ?? null,
    original_start_time: (g.originalStartTime as GTime | undefined) ?? null,
    first_seen_at: ctx.now,
    synced_at: ctx.now,
    state: g.status === "cancelled" ? "cancelled" : "active",
    also_in: [],
  };
  if (g.htmlLink) remote.html_link = g.htmlLink as string;
  if (g.created) remote.created = g.created as string;
  if (g.updated) remote.updated = g.updated as string;
  if (ctx.accessRole) remote.access_role = ctx.accessRole;
  if (ctx.calendarTimeZone) remote.calendar_time_zone = ctx.calendarTimeZone;
  return { body, remote };
}

export function displayTitle(r: EventRecord): string {
  return (r.summary as string | undefined) || "(no title)";
}

export type LocalEventInput = { summary: string; start: string; end?: string; allDay: boolean; location?: string; description?: string };

const pad = (n: number) => String(n).padStart(2, "0");
const ymd = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;

// "YYYY-MM-DD" → UTC midnight; rejects rollovers like 02-30.
function parseDay(s: string | undefined, what: string): Date {
  const d = new Date(`${s}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s ?? "") || Number.isNaN(d.getTime()) || ymd(d) !== s) throw new Error(`Invalid ${what} date (YYYY-MM-DD)`);
  return d;
}

// "YYYY-MM-DDTHH:MM[:SS]" as local wall time; rejects rollovers and DST-gap times.
function parseLocal(s: string | undefined, what: string): Date {
  const d = new Date(s ?? "");
  const wall = (x: Date) => `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}T${pad(x.getHours())}:${pad(x.getMinutes())}`;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(s ?? "") || Number.isNaN(d.getTime()) || wall(d) !== s!.slice(0, 16))
    throw new Error(`Invalid ${what} date/time`);
  return d;
}

// Local wall time + the local offset at that instant, e.g. 2026-12-22T14:00:00+01:00.
function localIso(d: Date): string {
  const off = -d.getTimezoneOffset();
  const sign = off < 0 ? "-" : "+";
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` +
    `${sign}${pad(Math.floor(Math.abs(off) / 60))}:${pad(Math.abs(off) % 60)}`;
}

/** Validates user input (throws Error with a user-facing message) and builds a local-only record. */
export function buildLocalEvent(input: LocalEventInput, taken: Set<string>): EventRecord {
  const summary = input.summary.trim();
  if (!summary) throw new Error("Title is required");
  let start: GTime, end: GTime;
  if (input.allDay) {
    const s = parseDay(input.start, "start");
    const e = input.end ? parseDay(input.end, "end") : s;
    if (e < s) throw new Error("End day must be on or after the start day");
    start = { date: ymd(s) };
    end = { date: ymd(new Date(e.getTime() + 86_400_000)) }; // Google convention: exclusive end
  } else {
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const s = parseLocal(input.start, "start");
    const e = input.end ? parseLocal(input.end, "end") : new Date(s.getTime() + 30 * 60_000);
    if (e <= s) throw new Error("End must be after start");
    start = { dateTime: localIso(s), timeZone };
    end = { dateTime: localIso(e), timeZone };
  }
  const r: EventRecord = { id: newId(taken), ids: [], tags: [], notes: "", reschedules: [], remote: null, summary };
  if (input.description?.trim()) r.description = input.description;
  if (input.location?.trim()) r.location = input.location.trim();
  Object.assign(r, { status: "confirmed", eventType: "default", start, end });
  return r;
}

// Epoch ms of a record's start (all-day → UTC midnight); undefined if absent or unparsable.
function startMs(r: EventRecord): number | undefined {
  const t = r.start as GTime | undefined;
  const ms = t?.dateTime ? Date.parse(t.dateTime) : t?.date ? Date.parse(`${t.date}T00:00:00Z`) : NaN;
  return Number.isNaN(ms) ? undefined : ms;
}

/**
 * Agenda grouping. Timed events by their day in `tz` (default: system zone); all-day by `start.date`
 * (a multi-day all-day event appears on its first day only). Missing/unparsable start → trailing group with day "".
 */
export function groupByDay(records: EventRecord[], tz?: string): { day: string; events: EventRecord[] }[] {
  const fmt = new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" });
  const dayOf = (r: EventRecord): string => {
    const t = r.start as GTime | undefined, ms = startMs(r);
    if (ms === undefined) return "";
    if (!t?.dateTime) return t!.date!;
    const p = Object.fromEntries(fmt.formatToParts(ms).map((x) => [x.type, x.value]));
    return `${p.year}-${p.month}-${p.day}`;
  };
  const groups = new Map<string, EventRecord[]>();
  for (const r of records) {
    const d = dayOf(r);
    groups.set(d, [...(groups.get(d) ?? []), r]);
  }
  // within a day: all-day first, then by start instant, then id
  const key = (r: EventRecord) => [(r.start as GTime | undefined)?.dateTime ? 1 : 0, startMs(r) ?? 0] as const;
  return [...groups]
    .sort(([a], [b]) => (a === "" ? 1 : b === "" ? -1 : a.localeCompare(b)))
    .map(([day, events]) => ({
      day,
      events: events.sort((a, b) => key(a)[0] - key(b)[0] || key(a)[1] - key(b)[1] || a.id.localeCompare(b.id)),
    }));
}
