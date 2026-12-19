import { viewHourCycle, viewLocale } from "./locale";
import { addDays, parseYmd } from "./range";
import type { EventRecord, GTime } from "./schema";

export function person(p: unknown): string {
  if (typeof p === "string") return p;
  if (!p || typeof p !== "object" || Array.isArray(p)) return "";
  const { displayName: n, email: e } = p as { displayName?: unknown; email?: unknown };
  const name = typeof n === "string" ? n : "", email = typeof e === "string" ? e : "";
  return name && email ? `${name} <${email}>` : name || email;
}

export const descriptionKind = (s: string): "html" | "text" =>
  /<\/?[a-z][a-z0-9-]*(\s[^<>]*)?\/?>/i.test(s) ? "html" : "text";

export const textToLines = (s: string): string[] => s.split(/\r?\n/);

/** True when this calendar's own attendee entry (`self`) declined. */
export const declined = (rec: EventRecord): boolean =>
  Array.isArray(rec?.attendees) && rec.attendees.some((a: any) => a?.self === true && a?.responseStatus === "declined");

const ZOOM_HOST = /(^|\.)(zoom\.us|zoom\.com|zoomgov\.com)$/;
const ZOOM_MEETING = /^\/(j|my|w|wc|s|meeting)\//; // not the "find your local number" and other help links

/** Video meeting links of an event, Zoom first: conference data, hangoutLink, and Zoom URLs in location or description. */
export function joinLinks(rec: EventRecord): { url: string; label: string }[] {
  const found = new Map<string, { url: string; label: string }>();
  const add = (raw: unknown, fromText = false) => {
    if (typeof raw !== "string") return;
    let u: URL;
    try { u = new URL(raw); } catch { return; }
    if (u.protocol !== "https:") return;
    const zoom = ZOOM_HOST.test(u.hostname);
    if (fromText && !(zoom && ZOOM_MEETING.test(u.pathname))) return;
    const key = zoom ? u.pathname : u.href; // one Zoom meeting = one button; keep the variant carrying a password
    const had = found.get(key);
    if (had && (new URL(had.url).search || !u.search)) return;
    found.set(key, { url: u.href, label: zoom ? "Join Zoom" : u.hostname === "meet.google.com" ? "Join Google Meet" : "Join meeting" });
  };
  const points = (rec?.conferenceData as { entryPoints?: unknown } | null | undefined)?.entryPoints;
  if (Array.isArray(points)) for (const p of points) if (p?.entryPointType === "video") add(p.uri);
  add(rec?.hangoutLink);
  for (const text of [rec?.location, rec?.description]) {
    if (typeof text !== "string") continue;
    for (const [m] of text.matchAll(/https:\/\/[^\s"'<>]+/g))
      add(m.split(/&(?:lt|gt|quot|nbsp);/)[0].replace(/&amp;/g, "&").replace(/[.,;:!?)\]]+$/, ""), true);
  }
  return [...found.values()].sort((a, b) => Number(b.label === "Join Zoom") - Number(a.label === "Join Zoom"));
}

/** Name of an event block for its tooltip and screen readers: title, when, and the states otherwise shown only by styling. */
export function eventLabel(rec: EventRecord, name: string, tasks: "none" | "open" | "done", locale?: string): string {
  return [
    name,
    whenText(rec, locale ?? viewLocale),
    declined(rec) && "declined",
    !rec.remote ? "local event" : rec.remote.state === "missing" && "removed from Google Calendar",
    tasks === "open" ? "open tasks" : tasks === "done" && "tasks done",
  ].filter(Boolean).join(", ");
}

/** `locale` defaults to the user's regional one; tests pass it for determinism. */
export function whenText(rec: EventRecord, locale: string | undefined = viewLocale): string {
  const day = new Intl.DateTimeFormat(locale, { weekday: "short", month: "short", day: "numeric" });
  const time = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", hourCycle: viewHourCycle });
  const s = rec?.start as GTime | undefined, e = rec?.end as GTime | undefined;
  try {
    if (typeof s?.date === "string") {
      const first = parseYmd(s.date);
      let last = s.date;
      try { if (typeof e?.date === "string" && parseYmd(e.date) && e.date > s.date) last = addDays(e.date, -1); } catch { /* one day */ }
      return last === s.date ? day.format(first) : `${day.format(first)} – ${day.format(parseYmd(last))}`;
    }
    if (typeof s?.dateTime !== "string") return "(no time)";
    const a = new Date(s.dateTime);
    if (Number.isNaN(a.getTime())) return "(no time)";
    const head = `${day.format(a)}, ${time.format(a)}`;
    const b = new Date(typeof e?.dateTime === "string" ? e.dateTime : NaN);
    if (Number.isNaN(b.getTime())) return head;
    return a.toDateString() === b.toDateString() ? `${head} – ${time.format(b)}` : `${head} – ${day.format(b)}, ${time.format(b)}`;
  } catch {
    return "(no time)";
  }
}
