import { type EventRecord, type GEvent, type GTime, instant, newId, type Remote, splitGoogleEvent, type Store } from "./schema";

export interface FetchedCalendar { calendarId: string; accessRole?: string; primary?: boolean; timeZone?: string; events: GEvent[]; ok: boolean }
export interface Report { added: string[]; rescheduled: string[]; cancelled: string[]; missing: string[]; possibleDuplicates: [string, string][] }
type Opts = { now: string; windowStart: string; windowEnd: string };

export function dedupKey(g: { iCalUID?: string; originalStartTime?: GTime }): string {
  return `${g.iCalUID}|${instant(g.originalStartTime) ?? ""}`;
}

const recordKey = (r: Remote) => dedupKey({ iCalUID: r.ical_uid, originalStartTime: r.original_start_time ?? undefined });
const hasRef = (r: Remote, cal: string, id: string) =>
  (r.calendar_id === cal && r.id === id) || r.also_in.some((a) => a.calendar_id === cal && a.id === id);

export function reconcile(input: Store, fetched: FetchedCalendar[], opts: Opts): { store: Store; report: Report } {
  const store = structuredClone(input);
  const report: Report = { added: [], rescheduled: [], cancelled: [], missing: [], possibleDuplicates: [] };
  const taken = new Set(store.events.flatMap((r) => [r.id, ...r.ids]));
  const primary = new Map(fetched.map((f) => [f.calendarId, !!f.primary]));
  // Canonical preference: owner, then primary calendar, then whoever was seen first (ties keep the incumbent).
  // Google reports primary as owner too, so primary only breaks ties within a role tier.
  const rank = (cal: string, role?: string) => (role === "owner" ? 0 : 2) + (primary.get(cal) ? 0 : 1);
  const seen = new Set<string>(); // record ids matched by any payload this run

  for (const fc of fetched) {
    for (const raw of fc.events) {
      const g = structuredClone(raw); // body objects must not alias the caller's events
      const key = g.iCalUID ? dedupKey(g as { iCalUID?: string; originalStartTime?: GTime }) : undefined; // no UID → never key-match
      // ponytail: linear scan per event, O(events × records); index by ref/key if stores grow past a few thousand.
      const hits = store.events.filter((r) => r.remote && (hasRef(r.remote, fc.calendarId, g.id) || recordKey(r.remote) === key));

      if (g.status === "cancelled") {
        if (!hits.length) continue; // tombstone for an unknown event → skip
        const r = merge(store, hits); seen.add(r.id);
        const cur = r.remote!;
        // Only the canonical copy changes the record; slim payloads leave the body untouched.
        if (cur.calendar_id === fc.calendarId && cur.id === g.id) {
          cur.synced_at = opts.now;
          if (cur.state !== "cancelled") { cur.state = "cancelled"; report.cancelled.push(r.id); }
        }
        continue;
      }

      const { body, remote } = splitGoogleEvent(g, { calendarId: fc.calendarId, accessRole: fc.accessRole, calendarTimeZone: fc.timeZone, now: opts.now });
      if (!hits.length) {
        const id = newId(taken); taken.add(id); seen.add(id);
        store.events.push({ id, ids: [], tags: [], notes: "", reschedules: [], ...body, remote });
        report.added.push(id);
        continue;
      }

      const r = merge(store, hits); seen.add(r.id);
      const cur = r.remote!;
      if (cur.state === "missing") cur.state = "active"; // seen via any copy; cancellation stays canonical-only
      if (cur.calendar_id === fc.calendarId && cur.id === g.id) {
        if (cur.etag === remote.etag) { cur.synced_at = opts.now; cur.state = "active"; }
        else replace(store, r, body, remote, report, opts.now);
      } else if (rank(fc.calendarId, fc.accessRole) < rank(cur.calendar_id, cur.access_role)) {
        // Better copy: promote it, demote the old canonical into also_in.
        cur.also_in = [{ calendar_id: cur.calendar_id, id: cur.id, etag: cur.etag },
          ...cur.also_in.filter((a) => !(a.calendar_id === fc.calendarId && a.id === g.id))];
        replace(store, r, body, remote, report, opts.now);
      } else {
        const a = cur.also_in.find((x) => x.calendar_id === fc.calendarId && x.id === g.id);
        if (a) a.etag = remote.etag;
        else cur.also_in.push({ calendar_id: fc.calendarId, id: g.id, etag: remote.etag });
      }
    }
  }

  const ok = new Set(fetched.filter((f) => f.ok).map((f) => f.calendarId));
  const [from, to] = [Date.parse(opts.windowStart), Date.parse(opts.windowEnd)];
  for (const r of store.events) {
    const rem = r.remote;
    if (!rem || rem.state !== "active" || seen.has(r.id)) continue; // cancelled stays cancelled; missing already reported
    const i = instant(r.start as GTime);
    // all-day → local midnight ("YYYY-MM-DDT00:00" without zone parses as local), like the range window's bounds
    const t = i === undefined ? NaN : Date.parse(i.startsWith("date:") ? `${i.slice(5)}T00:00` : i);
    if (!(t >= from && t < to)) continue; // timeMax is exclusive
    if (![rem.calendar_id, ...rem.also_in.map((a) => a.calendar_id)].every((c) => ok.has(c))) continue;
    rem.state = "missing"; report.missing.push(r.id);
  }

  report.possibleDuplicates = possibleDuplicates(store.events);
  return { store, report };
}

// Same summary and start instant, different dedup key: reported, never merged. Throws RangeError on an unparsable dateTime.
export function possibleDuplicates(events: EventRecord[]): [string, string][] {
  const out: [string, string][] = [];
  const active = events.filter((r) => r.remote?.state === "active" && r.summary !== undefined);
  for (let i = 0; i < active.length; i++)
    for (let j = i + 1; j < active.length; j++) {
      const [a, b] = [active[i], active[j]];
      if (a.summary === b.summary && instant(a.start as GTime) === instant(b.start as GTime) && recordKey(a.remote!) !== recordKey(b.remote!))
        out.push([a.id, b.id]);
    }
  return out;
}

// Fold several records into the earliest-seen one (ties: array order). Losers' IDs stay resolvable via `ids`.
function merge(store: Store, hits: EventRecord[]): EventRecord {
  const [w, ...losers] = [...hits].sort((a, b) => a.remote!.first_seen_at.localeCompare(b.remote!.first_seen_at));
  for (const l of losers) {
    w.ids.push(l.id, ...l.ids);
    w.tags = [...new Set([...w.tags, ...l.tags])];
    w.notes = [w.notes, l.notes].filter(Boolean).join("\n\n");
    w.reschedules.push(...l.reschedules);
    for (const a of [{ calendar_id: l.remote!.calendar_id, id: l.remote!.id, etag: l.remote!.etag }, ...l.remote!.also_in])
      if (!hasRef(w.remote!, a.calendar_id, a.id)) w.remote!.also_in.push(a);
    store.events.splice(store.events.indexOf(l), 1);
  }
  return w;
}

// Overwrite a record from Google; only the envelope and first_seen_at/also_in survive.
function replace(store: Store, r: EventRecord, body: Record<string, unknown>, remote: Remote, report: Report, now: string) {
  const [os, oe, ns, ne] = [r.start, r.end, body.start, body.end] as (GTime | undefined)[];
  if (ns && (instant(os) !== instant(ns) || instant(oe) !== instant(ne))) {
    r.reschedules.push({ at: now, from: { start: os, end: oe }, to: structuredClone({ start: ns, end: ne }) }); // no shared objects → no YAML anchors
    if (!report.rescheduled.includes(r.id)) report.rescheduled.push(r.id);
  }
  const next: EventRecord = {
    ...body, id: r.id, ids: r.ids, tags: r.tags, notes: r.notes, reschedules: r.reschedules,
    remote: { ...remote, first_seen_at: r.remote!.first_seen_at, also_in: r.remote!.also_in },
  };
  if (next.summary === undefined && r.summary !== undefined) next.summary = r.summary;
  store.events[store.events.indexOf(r)] = next;
}
