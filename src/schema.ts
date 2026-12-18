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
