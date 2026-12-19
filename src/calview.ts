// Pure helpers for the calendar view (no obsidian import, unit-tested).
import type { Occurrence } from "./layout";
import { viewLocale } from "./locale";
import { monthGrid, parseYmd, type Range, weekRange, ymd } from "./range";

export type Mode = "week" | "month";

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

export const visibleRange = (mode: Mode, anchor: string): Range => (mode === "week" ? weekRange(anchor) : monthGrid(anchor));

/** One week, or to the 1st of the previous/next month. */
export function shiftAnchor(mode: Mode, anchor: string, dir: 1 | -1): string {
  const d = parseYmd(anchor);
  return ymd(mode === "week" ? new Date(d.getFullYear(), d.getMonth(), d.getDate() + 7 * dir) : new Date(d.getFullYear(), d.getMonth() + dir, 1));
}

/** "December 14 – 20, 2026" / "December 2026", in `locale`. */
export function toolbarTitle(mode: Mode, anchor: string, locale: string | undefined = viewLocale): string {
  if (mode === "month") return new Intl.DateTimeFormat(locale, { month: "long", year: "numeric" }).format(parseYmd(anchor));
  const r = weekRange(anchor);
  const last = parseYmd(r.to);
  last.setDate(last.getDate() - 1);
  return new Intl.DateTimeFormat(locale, { month: "long", day: "numeric", year: "numeric" }).formatRange(parseYmd(r.from), last);
}

/** Minute of day to scroll the week grid to: earliest real timed start (not the 00:00 tail of an overnight event), else 07:00. */
export function scrollMinute(occs: Occurrence[]): number {
  const starts = occs.filter((o) => !o.allDay && !o.continuesBefore).map((o) => o.startMin);
  return starts.length ? Math.min(...starts) : 420;
}

/** Now-line position: column index in `week` and fraction of the day, or null when today is not visible. */
export function nowLine(week: Range, now: Date): { col: number; frac: number } | null {
  const today = ymd(now);
  if (today < week.from || today >= week.to) return null;
  const col = Math.round((parseYmd(today).getTime() - parseYmd(week.from).getTime()) / 86_400_000);
  return { col, frac: (now.getHours() * 60 + now.getMinutes()) / 1440 };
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
  new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" }).format(new Date(2000, 0, 1, 0, min));
