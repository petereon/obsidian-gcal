export type Range = { from: string; to: string }; // local dates YYYY-MM-DD, `to` exclusive

const pad = (n: number) => String(n).padStart(2, "0");

export const ymd = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

export const parseYmd = (s: string): Date => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  const d = m ? new Date(+m[1], +m[2] - 1, +m[3]) : null;
  if (!d || ymd(d) !== s) throw new RangeError(`bad date: ${s}`);
  return d;
};

// calendar arithmetic: DST days never skip or repeat a date
export const addDays = (s: string, n: number): string => {
  const d = parseYmd(s);
  return ymd(new Date(d.getFullYear(), d.getMonth(), d.getDate() + n));
};

export const weekStart = (s: string): string => addDays(s, -((parseYmd(s).getDay() + 6) % 7));

export const weekRange = (anchor: string): Range => {
  const from = weekStart(anchor);
  return { from, to: addDays(from, 7) };
};

export const monthGrid = (anchor: string): Range => {
  const first = `${anchor.slice(0, 7)}-01`;
  const d = parseYmd(first);
  const next = ymd(new Date(d.getFullYear(), d.getMonth() + 1, 1));
  return { from: weekStart(first), to: weekRange(addDays(next, -1)).to };
};

export const withMargin = (r: Range, days = 14): Range => ({ from: addDays(r.from, -days), to: addDays(r.to, days) });

export const mergeRanges = (rs: Range[]): Range[] => {
  const out: Range[] = [];
  for (const r of rs.filter((r) => r.from < r.to).sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0))) {
    const last = out[out.length - 1];
    if (last && r.from <= last.to) {
      if (r.to > last.to) last.to = r.to;
    } else out.push({ ...r });
  }
  return out;
};

export const missingParts = (loaded: Range[], need: Range): Range[] => {
  const out: Range[] = [];
  let cur = need.from;
  for (const l of mergeRanges(loaded)) {
    if (l.to <= cur) continue;
    if (l.from >= need.to) break;
    if (l.from > cur) out.push({ from: cur, to: l.from });
    cur = l.to;
  }
  if (cur < need.to) out.push({ from: cur, to: need.to });
  return out;
};

export const rangeInstants = (r: Range): { timeMin: string; timeMax: string } => ({
  timeMin: parseYmd(r.from).toISOString(),
  timeMax: parseYmd(r.to).toISOString(),
});
