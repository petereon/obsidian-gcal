import { addDays, parseYmd, ymd, type Range } from "./range";
import type { EventRecord, GTime } from "./schema";

export type Occurrence = {
  rec: EventRecord; day: string; allDay: boolean;
  startMin: number; endMin: number; // minutes from local 00:00 of `day`; 0..1440, endMin > startMin
  continuesBefore: boolean; continuesAfter: boolean;
};

const MIN = 60_000;
const wallMin = (d: Date) => d.getHours() * 60 + d.getMinutes();
export const byDayOrder = (a: Occurrence, b: Occurrence) =>
  Number(b.allDay) - Number(a.allDay) || a.startMin - b.startMin || String(a.rec.id).localeCompare(String(b.rec.id));

function expand(rec: EventRecord, r: Range, out: Occurrence[]): void {
  if (!rec || typeof rec !== "object" || (rec.remote as { state?: unknown } | null)?.state === "cancelled") return;
  const s = rec.start as GTime | undefined, e = rec.end as GTime | undefined;
  if (typeof s?.date === "string") {
    parseYmd(s.date); // throws on junk → record skipped
    let end = addDays(s.date, 1);
    try { if (typeof e?.date === "string" && parseYmd(e.date) && e.date > s.date) end = e.date; } catch { /* junk end → one day */ }
    for (let d = s.date < r.from ? r.from : s.date; d < end && d < r.to; d = addDays(d, 1))
      out.push({ rec, day: d, allDay: true, startMin: 0, endMin: 1440, continuesBefore: d > s.date, continuesAfter: addDays(d, 1) < end });
    return;
  }
  if (typeof s?.dateTime !== "string") return;
  const start = new Date(s.dateTime);
  if (Number.isNaN(start.getTime())) return;
  let stop = new Date(typeof e?.dateTime === "string" ? e.dateTime : NaN);
  const first = ymd(start);
  // synthesized minimum: never spill past start's local midnight
  if (!(stop > start)) stop = new Date(Math.min(start.getTime() + 30 * MIN, parseYmd(addDays(first, 1)).getTime()));
  for (let d = first < r.from ? r.from : first; d < r.to; d = addDays(d, 1)) {
    const dayStart = parseYmd(d), next = parseYmd(addDays(d, 1));
    if (stop <= dayStart) break;
    if (start >= next) continue;
    const startMin = start > dayStart ? wallMin(start) : 0;
    let endMin = stop < next ? wallMin(stop) : 1440;
    if (endMin <= startMin) endMin = Math.min(1440, startMin + 30); // DST fall-back wall-clock overlap
    out.push({ rec, day: d, allDay: false, startMin, endMin, continuesBefore: start < dayStart, continuesAfter: stop > next });
  }
}

export function occurrences(events: EventRecord[], r: Range): Occurrence[] {
  const out: Occurrence[] = [];
  for (const rec of Array.isArray(events) ? events : []) {
    try { expand(rec, r, out); } catch { /* unparsable record: skip */ }
  }
  return out;
}

/** One cell per day of `r`, its occurrences all-day first, then by start. */
export function monthCells(occs: Occurrence[], r: Range): { day: string; items: Occurrence[] }[] {
  const cells: { day: string; items: Occurrence[] }[] = [];
  for (let d = r.from; d < r.to; d = addDays(d, 1)) cells.push({ day: d, items: occs.filter((o) => o.day === d).sort(byDayOrder) });
  return cells;
}

const PALETTE = ["--color-blue", "--color-red", "--color-orange", "--color-yellow", "--color-green", "--color-cyan", "--color-purple", "--color-pink"];

export const calendarColor = (rec: EventRecord): string => {
  if (!rec?.remote) return "--color-green";
  let h = 0;
  for (const c of String(rec.remote.calendar_id ?? "")) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return PALETTE[h % PALETTE.length];
};
