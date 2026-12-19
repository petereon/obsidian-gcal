import { stringify } from "yaml";
import { declined } from "./format";
import { hm } from "./calview";
import { ymd } from "./range";
import { displayTitle, type EventRecord, type GTime } from "./schema";

const startMs = (r: EventRecord): number => {
  const s = r.start as GTime | undefined;
  return Date.parse(s?.dateTime ?? (s?.date ? `${s.date}T00:00` : ""));
};

/** Timed events you are in now, or that start within 10 minutes; the latest start first. */
export function currentMeetings(events: EventRecord[], now: Date): EventRecord[] {
  const t = now.getTime();
  return events
    .filter((r) => {
      const state = r.remote?.state;
      if (state === "cancelled" || state === "missing" || declined(r) || !(r.start as GTime | undefined)?.dateTime) return false;
      return startMs(r) - 10 * 60_000 <= t && t < Date.parse((r.end as GTime | undefined)?.dateTime ?? "");
    })
    .sort((a, b) => startMs(b) - startMs(a));
}

/** Meeting note for an event: file names to try (first free one wins) and the text. Its `event` property links it. */
export function meetingNote(rec: EventRecord): { names: string[]; content: string } {
  const at = startMs(rec);
  const date = Number.isNaN(at) ? "" : ymd(new Date(at));
  const clean = String(displayTitle(rec))
    .replace(/[\\/:*?"<>|#^[\]\p{Cc}]+/gu, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s.]+/, "");
  const title = Array.from(clean).slice(0, 80).join("").trim(); // by character: never half an emoji
  const name = [title, date].filter(Boolean).join(" ") || rec.id;
  const time = date ? hm(new Date(at).getHours() * 60 + new Date(at).getMinutes()).replace(":", "") : "";
  const attendees = (Array.isArray(rec.attendees) ? rec.attendees : [])
    .filter((a: any) => a && !a.self && !a.resource)
    .map((a: any) => String(a.displayName || a.email || ""))
    .filter(Boolean);
  const properties = { event: rec.id, ...(date && { date }), ...(attendees.length && { attendees }) };
  return {
    names: [...new Set([name, [name, time].filter(Boolean).join(" "), `${name} ${rec.id}`])],
    content: `---\n${stringify(properties, { lineWidth: 0 })}---\n\n`,
  };
}

// "this and following" edits give a series a new id with an _R<start> suffix
const series = (r: EventRecord) => r.remote?.recurring_event_id?.replace(/_R\d{8}(T\d{6}Z?)?$/, "");

/** Earlier occurrences of the same recurring event, newest first. */
export function earlierOccurrences(events: EventRecord[], rec: EventRecord): EventRecord[] {
  const key = series(rec);
  if (!key) return [];
  const before = startMs(rec);
  return events
    .filter((r) => series(r) === key && r.remote?.state !== "cancelled" && startMs(r) < before)
    .sort((a, b) => startMs(b) - startMs(a));
}
