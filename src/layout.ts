import { addDays, parseYmd, ymd, type Range } from "./range";
import type { EventRecord, GTime } from "./schema";

export type Occurrence = {
  rec: EventRecord; day: string; allDay: boolean;
  startMin: number; endMin: number; // minutes from local 00:00 of `day`; 0..1440, endMin > startMin
  continuesBefore: boolean; continuesAfter: boolean;
};
export type Placed = Occurrence & { col: number; cols: number };

const MIN = 60_000;
const wallMin = (d: Date) => d.getHours() * 60 + d.getMinutes();
const byId = (a: Occurrence, b: Occurrence) => String(a.rec.id).localeCompare(String(b.rec.id));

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

export function packDay(occs: Occurrence[]): Placed[] {
  const sorted = occs.filter((o) => !o.allDay).sort((a, b) => a.startMin - b.startMin || byId(a, b));
  const out: Placed[] = [];
  let cluster: Placed[] = [], colEnds: number[] = [], clusterEnd = -1;
  const flush = () => { for (const p of cluster) p.cols = colEnds.length; cluster = []; colEnds = []; };
  for (const o of sorted) {
    if (o.startMin >= clusterEnd) flush();
    let col = colEnds.findIndex((end) => end <= o.startMin);
    if (col < 0) col = colEnds.push(0) - 1;
    colEnds[col] = o.endMin;
    clusterEnd = Math.max(clusterEnd, o.endMin);
    const p = { ...o, col, cols: 1 };
    cluster.push(p);
    out.push(p);
  }
  flush();
  return out;
}

export function monthCells(occs: Occurrence[], r: Range, maxPerCell: number): { day: string; items: Occurrence[]; more: number }[] {
  const cells: { day: string; items: Occurrence[]; more: number }[] = [];
  for (let d = r.from; d < r.to; d = addDays(d, 1)) {
    const all = occs.filter((o) => o.day === d)
      .sort((a, b) => Number(b.allDay) - Number(a.allDay) || a.startMin - b.startMin || byId(a, b));
    cells.push({ day: d, items: all.slice(0, maxPerCell), more: Math.max(0, all.length - maxPerCell) });
  }
  return cells;
}

export function weekAllDay(occs: Occurrence[], week: Range):
  { rec: EventRecord; startCol: number; span: number; continuesBefore: boolean; continuesAfter: boolean; row: number }[] {
  const cols = new Map<string, number>();
  for (let d = week.from, i = 0; d < week.to; d = addDays(d, 1), i++) cols.set(d, i);
  const bars = new Map<EventRecord, { first: Occurrence; last: Occurrence }>();
  for (const o of occs) {
    if (!o.allDay || !cols.has(o.day)) continue;
    const b = bars.get(o.rec);
    if (!b) bars.set(o.rec, { first: o, last: o });
    else { if (o.day < b.first.day) b.first = o; if (o.day > b.last.day) b.last = o; }
  }
  const list = [...bars].map(([rec, { first, last }]) => {
    const startCol = cols.get(first.day)!;
    return { rec, startCol, span: cols.get(last.day)! - startCol + 1, continuesBefore: first.continuesBefore, continuesAfter: last.continuesAfter, row: 0 };
  }).sort((a, b) => a.startCol - b.startCol || b.span - a.span || String(a.rec.id).localeCompare(String(b.rec.id)));
  const rowEnds: number[] = [];
  for (const b of list) {
    let row = rowEnds.findIndex((end) => end <= b.startCol);
    if (row < 0) row = rowEnds.push(0) - 1;
    rowEnds[row] = b.startCol + b.span;
    b.row = row;
  }
  return list;
}

const PALETTE = ["--color-blue", "--color-red", "--color-orange", "--color-yellow", "--color-green", "--color-cyan", "--color-purple", "--color-pink"];

export const calendarColor = (rec: EventRecord): string => {
  if (!rec?.remote) return "--color-green";
  let h = 0;
  for (const c of String(rec.remote.calendar_id ?? "")) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return PALETTE[h % PALETTE.length];
};
