import { type EventRecord, type GTime, instant } from "./schema";

// ms since epoch of an event start; all-day "date:YYYY-MM-DD" is midnight UTC (as in store.ts); undefined if absent/invalid.
function startMs(r: EventRecord): number | undefined {
  try {
    const i = instant(r.start as GTime | undefined);
    if (i === undefined) return undefined;
    const t = Date.parse(i.startsWith("date:") ? `${i.slice(5)}T00:00:00.000Z` : i);
    return Number.isNaN(t) ? undefined : t;
  } catch {
    return undefined;
  }
}

const text = (v: unknown) => (typeof v === "string" ? v : "");

/** Every query token must occur (case-insensitive) in summary or location; nearest start to `now` first, ties by id, no-start last. */
export function rankEvents(records: EventRecord[], query: string, now: Date): EventRecord[] {
  const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
  const t0 = now.getTime();
  return records
    .filter((r) => {
      const hay = `${text(r.summary)}\n${text(r.location)}`.toLowerCase();
      return tokens.every((t) => hay.includes(t));
    })
    .map((r) => ({ r, d: startMs(r) }))
    .sort((a, b) => {
      if (a.d === undefined || b.d === undefined) {
        if (a.d !== b.d) return a.d === undefined ? 1 : -1;
      } else if (Math.abs(a.d - t0) !== Math.abs(b.d - t0)) return Math.abs(a.d - t0) - Math.abs(b.d - t0);
      return a.r.id < b.r.id ? -1 : a.r.id > b.r.id ? 1 : 0;
    })
    .map((x) => x.r);
}
