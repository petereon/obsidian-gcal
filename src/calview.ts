// Pure helpers for the calendar view (no obsidian import, unit-tested).
import type { Occurrence } from "./layout";
import { viewHourCycle, viewLocale } from "./locale";
import { addDays, parseYmd, type Range, ymd } from "./range";

/** Allow-list for description links: http(s) and mailto only. Anything else (javascript:, data:, relative, //host) is dropped. */
export const safeHref = (href: string): boolean => /^(https?:\/\/|mailto:)/i.test(href.trim());

/** Elements removed from a sanitized description, whatever sanitizeHTMLToDom left. */
export const STRIP_TAGS = ["img", "picture", "source", "video", "audio", "track", "iframe", "frame", "frameset", "object", "embed", "applet",
  "script", "noscript", "template", "style", "link", "meta", "base", "form", "input", "button", "select", "textarea", "svg", "math", "map", "area"];

const KEEP_ATTRS = new Set(["title", "colspan", "rowspan", "alt"]);

/** Allow-list for attributes of a sanitized description element: `href` on `<a>` with a safe URL, plus a few inert ones. */
export function keepAttr(tag: string, name: string, value: string): boolean {
  const n = name.toLowerCase();
  if (n === "href") return tag.toLowerCase() === "a" && safeHref(value);
  return KEEP_ATTRS.has(n);
}

/**
 * The range to ask the loader for: `visible`, reaching back 35 days before `day`, the selected recurring meeting's (a
 * monthly one's previous occurrence lies outside the view's ± 14 days). The loader keeps only the newest request, so
 * every request carries it. Dropped once the view is well past the meeting, so a far jump does not fetch the months between.
 */
export function lookBackRange(visible: Range, day: string | undefined): Range {
  if (!day || visible.from > addDays(day, 42)) return visible;
  const back = addDays(day, -35);
  return back < visible.from ? { from: back, to: visible.to } : visible;
}

/** To the 1st of the previous or next month. */
export function shiftMonth(day: string, dir: 1 | -1): string {
  const d = parseYmd(day);
  return ymd(new Date(d.getFullYear(), d.getMonth() + dir, 1));
}

/** "December 2026" */
export const monthTitle = (day: string, locale: string | undefined = viewLocale): string =>
  new Intl.DateTimeFormat(locale, { month: "long", year: "numeric" }).format(parseYmd(day));
/** "Wednesday, December 16" */
export const dayTitle = (day: string, locale: string | undefined = viewLocale): string =>
  new Intl.DateTimeFormat(locale, { weekday: "long", month: "long", day: "numeric" }).format(parseYmd(day));

/** "45 minutes", "1 hour", "2 hours 30 minutes" */
export function duration(min: number): string {
  const part = (n: number, unit: string) => (n ? `${n} ${unit}${n === 1 ? "" : "s"}` : "");
  return [part(Math.floor(min / 60), "hour"), part(min % 60, "minute")].filter(Boolean).join(" ") || "0 minutes";
}

/**
 * A day cell's dots (true = open tasks). Up to four fit its width; past that, three and a "+", open ones first so
 * a day that owes something never looks settled.
 */
export const dayDots = (open: boolean[]): { dots: boolean[]; more: boolean } =>
  open.length <= 4 ? { dots: open, more: false } : { dots: [...open].sort((a, b) => Number(b) - Number(a)).slice(0, 3), more: true };

/**
 * Which meeting the day page opens by itself. Today: of those running now, the one owing most (then the latest to start),
 * else the next to start. Otherwise, or when the day is over: the first that still has open tasks.
 */
export function autoOpen(items: { o: Occurrence; owed: number }[], now: Date): string | undefined {
  const today = ymd(now), m = now.getHours() * 60 + now.getMinutes();
  const timed = items.filter(({ o }) => !o.allDay && o.day === today);
  const running = timed.filter(({ o }) => o.startMin <= m && m < o.endMin).sort((a, b) => a.owed - b.owed || a.o.startMin - b.o.startMin).pop();
  const next = timed.filter(({ o }) => o.startMin > m).sort((a, b) => a.o.startMin - b.o.startMin || b.owed - a.owed)[0];
  return (running ?? next ?? items.find((i) => i.owed > 0))?.o.rec.id;
}

export type TaskState = "none" | "open" | "done";
export const taskState = (tasks: { task: { done: boolean } }[]): TaskState =>
  !tasks.length ? "none" : tasks.every((t) => t.task.done) ? "done" : "open";

/** The occurrence ended before `now` (local wall clock). */
export function isPast(o: Occurrence, now: Date): boolean {
  const today = ymd(now);
  return o.day < today || (o.day === today && o.endMin <= now.getHours() * 60 + now.getMinutes());
}

const pad = (n: number) => String(n).padStart(2, "0");
export const hm = (min: number): string => `${pad(Math.floor(min / 60))}:${pad(min % 60)}`;
/** A time of day for display, in the user's locale (`hm` is the fixed 24-hour form). */
export const clock = (min: number, locale: string | undefined = viewLocale): string =>
  new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", hourCycle: viewHourCycle }).format(new Date(2000, 0, 1, 0, min));
