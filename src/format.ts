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

/** `locale` defaults to the system locale; tests pass "en-US" for determinism. */
export function whenText(rec: EventRecord, locale?: string): string {
  const day = new Intl.DateTimeFormat(locale, { weekday: "short", month: "short", day: "numeric" });
  const time = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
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
