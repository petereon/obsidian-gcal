import { expect, test } from "bun:test";
import {
  addDays, mergeRanges, missingParts, monthGrid, parseYmd, rangeInstants, weekRange, weekStart, withMargin, ymd,
} from "../src/range";

const days = (r: { from: string; to: string }) => (parseYmd(r.to).getTime() - parseYmd(r.from).getTime()) / 864e5;

test("weekStart: Monday on or before", () => {
  expect(weekStart("2026-12-18")).toBe("2026-12-14");
  expect(weekStart("2026-12-14")).toBe("2026-12-14");
  expect(weekStart("2026-12-20")).toBe("2026-12-14");
});

test("weekRange: 7 days from Monday", () => {
  expect(weekRange("2026-12-18")).toEqual({ from: "2026-12-14", to: "2026-12-21" });
});

test("monthGrid: 5-row, 4-row and 6-row months", () => {
  expect(monthGrid("2026-12-18")).toEqual({ from: "2026-11-30", to: "2027-01-04" });
  expect(monthGrid("2027-02-15")).toEqual({ from: "2027-02-01", to: "2027-03-01" });
  const six = monthGrid("2026-08-10");
  expect(six).toEqual({ from: "2026-07-27", to: "2026-09-07" });
  expect(Math.round(days(six))).toBe(42);
});

test("addDays across DST and negative n", () => {
  expect(addDays("2027-03-27", 1)).toBe("2027-03-28");
  expect(addDays("2027-03-28", 1)).toBe("2027-03-29");
  expect(addDays("2026-10-24", 1)).toBe("2026-10-25");
  expect(addDays("2026-10-25", 1)).toBe("2026-10-26");
  expect(addDays("2026-12-14", -14)).toBe("2026-11-30");
  expect(addDays("2027-01-01", -1)).toBe("2026-12-31");
});

test("400 consecutive days never skip or repeat; weekStart is Monday", () => {
  let prev = "2026-01-01";
  for (let i = 0; i < 400; i++) {
    const next = addDays(prev, 1);
    expect(next > prev).toBe(true);
    expect(ymd(parseYmd(next))).toBe(next);
    expect(parseYmd(weekStart(next)).getDay()).toBe(1);
    prev = next;
  }
});

test("withMargin defaults to 14 days each side", () => {
  expect(withMargin({ from: "2026-12-14", to: "2026-12-21" })).toEqual({ from: "2026-11-30", to: "2027-01-04" });
  expect(withMargin({ from: "2026-12-14", to: "2026-12-21" }, 1)).toEqual({ from: "2026-12-13", to: "2026-12-22" });
});

test("mergeRanges: sorts, merges overlap and touch, drops empty, does not mutate", () => {
  const input = [
    { from: "2026-02-01", to: "2026-02-05" },
    { from: "2026-01-01", to: "2026-01-10" },
    { from: "2026-01-10", to: "2026-01-12" },
    { from: "2026-01-05", to: "2026-01-06" },
    { from: "2026-03-01", to: "2026-03-01" },
    { from: "2026-03-05", to: "2026-03-02" },
  ];
  const copy = structuredClone(input);
  expect(mergeRanges(input)).toEqual([
    { from: "2026-01-01", to: "2026-01-12" },
    { from: "2026-02-01", to: "2026-02-05" },
  ]);
  expect(input).toEqual(copy);
});

test("missingParts", () => {
  const loaded = [{ from: "2026-01-10", to: "2026-01-20" }, { from: "2026-01-25", to: "2026-02-01" }];
  expect(missingParts(loaded, { from: "2026-01-12", to: "2026-01-18" })).toEqual([]);
  const out = { from: "2026-03-01", to: "2026-03-08" };
  expect(missingParts(loaded, out)).toEqual([out]);
  expect(missingParts(loaded, { from: "2026-01-05", to: "2026-01-15" })).toEqual([{ from: "2026-01-05", to: "2026-01-10" }]);
  expect(missingParts(loaded, { from: "2026-01-15", to: "2026-01-30" })).toEqual([{ from: "2026-01-20", to: "2026-01-25" }]);
  expect(missingParts([{ from: "2026-01-10", to: "2026-01-20" }], { from: "2026-01-05", to: "2026-01-25" })).toEqual([
    { from: "2026-01-05", to: "2026-01-10" },
    { from: "2026-01-20", to: "2026-01-25" },
  ]);
  expect(missingParts([], out)).toEqual([out]);
});

test("rangeInstants: local midnights as ISO UTC", () => {
  const r = { from: "2026-12-14", to: "2026-12-21" };
  const { timeMin, timeMax } = rangeInstants(r);
  expect(new Date(timeMin).getTime()).toBe(parseYmd(r.from).getTime());
  expect(new Date(timeMax).getTime()).toBe(parseYmd(r.to).getTime());
  expect(new Date(timeMin) < new Date(timeMax)).toBe(true);
  expect(timeMin).toMatch(/Z$/);
});

test("parseYmd rejects junk", () => {
  expect(() => parseYmd("junk")).toThrow(RangeError);
  expect(() => parseYmd("2026-13-40")).toThrow(RangeError);
});
