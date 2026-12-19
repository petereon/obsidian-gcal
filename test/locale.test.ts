import { expect, test } from "bun:test";
import { forcedHourCycle, regionalLocale } from "../src/locale";

test("regionalLocale: the app language with the system's region", () => {
  expect(regionalLocale("en_US@rg=gbzzzz", "en-US")).toBe("en-GB");
  // en-SK where the runtime knows it, else the closest European English
  expect(["en-SK", "en-GB"]).toContain(regionalLocale("en_US@rg=skzzzz", "en-US")!);
  expect(regionalLocale("en_US", "en-GB")).toBe("en-US");
  expect(regionalLocale("sk_SK", "sk")).toBe("sk-SK");
  expect(regionalLocale("", "en-US")).toBeUndefined();
  expect(regionalLocale("garbage", "en-US")).toBeUndefined();
});

test("forcedHourCycle: the macOS 24-hour and 12-hour switches win over the region", () => {
  expect(forcedHourCycle("1", "")).toBe("h23");
  expect(forcedHourCycle("", "1")).toBe("h12");
  expect(forcedHourCycle("0", "0")).toBeUndefined();
  expect(forcedHourCycle("", "")).toBeUndefined();
});
