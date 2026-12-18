import { parse, stringify } from "yaml";
import { instant, type EventRecord, type Store } from "./schema";

// kind: what is wrong, for humanize.ts; line/col: the YAML parser's position (1-based) when it has one.
export class StoreError extends Error {
  constructor(public kind: "yaml" | "shape" | "version" | "events" | "event" | "date", message: string, public line?: number, public col?: number) {
    super(message);
  }
}

export function parseStore(text: string): Store {
  if (!text.trim()) return { version: 1, events: [] };
  let doc: any;
  try {
    doc = parse(text);
  } catch (e) {
    const pos = (e as { linePos?: { line: number; col: number }[] }).linePos?.[0];
    throw new StoreError("yaml", `Invalid YAML: ${(e as Error).message}`, pos?.line, pos?.col);
  }
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) throw new StoreError("shape", "Store must be a mapping");
  if (doc.version !== 1) throw new StoreError("version", `Unsupported store version: ${String(doc.version)}`);
  if (!Array.isArray(doc.events)) throw new StoreError("events", "`events` must be a list");
  const events = doc.events.map((e: unknown): EventRecord => {
    if (!e || typeof e !== "object" || Array.isArray(e)) throw new StoreError("event", "Each event must be a mapping");
    // defaults listed first so envelope keys keep a canonical order (id, ids, tags, ...)
    const r = e as Partial<EventRecord>;
    const out = { id: r.id, ids: [], tags: [], notes: "", reschedules: [], remote: null, ...r } as EventRecord;
    // Present-but-wrong envelope values (e.g. `ids:` with no value) would crash reconcile; reset them.
    for (const k of ["ids", "tags", "reschedules"] as const) if (!Array.isArray(out[k])) out[k] = [];
    if (typeof out.notes !== "string") out.notes = "";
    if (out.remote === undefined) out.remote = null;
    if (out.remote && typeof out.remote === "object" && !Array.isArray(out.remote)) {
      if (!Array.isArray(out.remote.also_in)) out.remote.also_in = [];
      if (typeof out.remote.first_seen_at !== "string") out.remote.first_seen_at = "";
    }
    return out;
  });
  return { version: 1, events };
}

// All-day instants are "date:YYYY-MM-DD"; map to midnight UTC so they order against timed ones.
function sortKey(r: EventRecord): string {
  const i = instant(r.start as any);
  if (i === undefined) return "\uffff"; // no start: last
  return i.startsWith("date:") ? `${i.slice(5)}T00:00:00.000Z` : i;
}

const LEADING_COMMENT = /^(?:#[^\n]*(?:\n|$))+/;

export function serializeStore(store: Store, previousText?: string): string {
  const events = [...store.events].sort((a, b) => {
    const ka = sortKey(a), kb = sortKey(b);
    return ka < kb ? -1 : ka > kb ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  const body = stringify({ version: 1, events }, { lineWidth: 0, aliasDuplicateObjects: false });
  const comment = previousText?.match(LEADING_COMMENT)?.[0] ?? "";
  return comment && !comment.endsWith("\n") ? `${comment}\n${body}` : comment + body;
}
