import { fetchCalendar, GcalError, listCalendars, type FetchJson } from "./gcal";
import { reconcile, type FetchedCalendar, type Report } from "./reconcile";
import { displayTitle, type Store } from "./schema";
import { rangeInstants, type Range } from "./range";
import { parseStore, serializeStore, StoreError } from "./store";

type Opts = { now: string; windowStart: string; windowEnd: string };
type Sleep = (ms: number) => Promise<void>;

export function syncText(oldText: string, fetched: FetchedCalendar[], opts: Opts): { text: string; report: Report } {
  const store = parseStore(oldText);
  try {
    const { store: next, report } = reconcile(store, fetched, opts);
    return { text: serializeStore(next, oldText), report };
  } catch (e) {
    // instant() throws RangeError on an unparsable dateTime; surface it as a store problem so nothing is written.
    if (e instanceof RangeError) throw new StoreError("date", "An event has an invalid date/time (start, end or originalStartTime)");
    throw e;
  }
}

export function formatReport(r: Report, titleOf: (id: string) => string): string {
  const resched = r.rescheduled.length ? ` (${r.rescheduled.map(titleOf).join(", ")})` : "";
  const dups = r.possibleDuplicates.length ? `, ${r.possibleDuplicates.length} possible duplicates` : "";
  return `+${r.added.length} new, ${r.rescheduled.length} rescheduled${resched}, ${r.cancelled.length} cancelled, ${r.missing.length} missing${dups}`;
}

// Silent runs (startup, interval) stay quiet unless something changed; standing possible duplicates do not count.
export const hasChanges = (r: Report) => !!(r.added.length || r.rescheduled.length || r.cancelled.length || r.missing.length);

// Settings minutes → setInterval delay. NaN, negative or non-numeric = off (0). Clamped: a delay over 2^31-1 ms makes setInterval fire at once.
export const intervalMs = (minutes: number) =>
  Number.isFinite(minutes) && minutes > 0 ? Math.min(minutes * 60_000, 2_147_483_647) : 0;

// Fetch and reconcile window of one range: local midnight of `from` to local midnight of the exclusive `to`.
export const windowForRange = (r: Range): { timeMin: string; timeMax: string } => rangeInstants(r);

// One-time settings migration. Data saved before settingsVersion 2 had a default interval of 0 (off): move it to 5.
// A version-2 value of 0 is the user's choice and stays. Non-object data yields {} so the defaults apply.
export function migrateSettings(data: unknown): { data: Record<string, unknown>; changed: boolean } {
  if (!data || typeof data !== "object" || Array.isArray(data)) return { data: {}, changed: false };
  const d = { ...(data as Record<string, unknown>) };
  if (d.settingsVersion !== undefined) return { data: d, changed: false };
  if (!d.syncIntervalMinutes) d.syncIntervalMinutes = 5;
  d.settingsVersion = 2;
  return { data: d, changed: true };
}

// id (and every merged id) → display title. `ids` may be non-array in hand-edited YAML.
export function titleIndex(store: Store): Map<string, string> {
  const m = new Map<string, string>();
  for (const r of store.events) {
    const t = displayTitle(r);
    for (const id of [r.id, ...(Array.isArray(r.ids) ? r.ids : [])]) m.set(id, t);
  }
  return m;
}

// listCalendars errors propagate (caller aborts); per-calendar errors become ok:false + notify(human text, the error).
export async function fetchAll(
  fetchJson: FetchJson,
  headers: Record<string, string>,
  calendarIds: string[],
  win: { timeMin: string; timeMax: string },
  notify: (msg: string, err: unknown, calendarId: string) => void,
  sleep?: Sleep,
): Promise<FetchedCalendar[]> {
  const list = await listCalendars(fetchJson, headers, sleep);
  const primaryId = list.find((c) => c.primary)?.id;
  const ids = [...new Set(calendarIds.map((id) => (id === "primary" && primaryId ? primaryId : id)))];
  const out: FetchedCalendar[] = [];
  for (const id of ids) {
    try {
      const fc = await fetchCalendar(fetchJson, headers, id, win, sleep);
      const entry = list.find((c) => c.id === id);
      out.push({ ...fc, primary: !!entry?.primary, accessRole: entry?.accessRole ?? fc.accessRole });
    } catch (e) {
      // Never echo raw error text: it may carry request headers.
      notify(e instanceof GcalError ? e.message : `Could not fetch calendar ${id}`, e, id);
      out.push({ calendarId: id, events: [], ok: false });
    }
  }
  return out;
}

// Events-file path from settings, or undefined unless it is a vault-relative .yaml/.yml path with no
// empty, "." or ".." segment and no backslash. Nothing is normalised: a bad path is rejected, never rewritten.
export function validYamlPath(p: string): string | undefined {
  const segs = p.split("/");
  if (p.includes("\\") || segs.some((s) => !s.trim() || s === "." || s === "..")) return undefined;
  return /\.ya?ml$/i.test(p) ? p : undefined;
}
