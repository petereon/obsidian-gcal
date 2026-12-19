/** Locale for dates and times shown in views (notes are always ISO); undefined = the app's own. */
export let viewLocale: string | undefined;

/** 12- or 24-hour clock forced for views; undefined = whatever the locale does. */
export let viewHourCycle: "h23" | "h12" | undefined;

/** The macOS 24-hour and 12-hour switches, as `defaults` prints them ("1" = on). */
export const forcedHourCycle = (force24: string, force12: string): "h23" | "h12" | undefined =>
  force24 === "1" ? "h23" : force12 === "1" ? "h12" : undefined;

/** The app's language with the system's region, e.g. English + Slovakia = "en-SK". */
export function regionalLocale(systemLocale: string, language: string): string | undefined {
  const region = (/[@;]rg=([a-z]{2})/i.exec(systemLocale) ?? /^[a-z]{2,3}(?:_[A-Z][a-z]{3})?_([A-Z]{2})\b/.exec(systemLocale))?.[1]?.toUpperCase();
  if (!region) return undefined;
  const lang = language.split("-")[0];
  const wanted = `${lang}-${region}`;
  if (new Intl.DateTimeFormat(wanted).resolvedOptions().locale === wanted) return wanted;
  return lang === "en" && region !== "US" ? "en-GB" : undefined;
}

// The app ignores the macOS region, so ask the system. ponytail: macOS only; elsewhere the app's locale is used.
export function detectViewLocale(): void {
  viewHourCycle = "h23"; // where the system can't be asked, keep 24-hour times
  try {
    if (typeof process === "undefined" || process.platform !== "darwin") return;
    const { execFileSync } = require("child_process");
    const read = (key: string): string => {
      try {
        return execFileSync("defaults", ["read", "-g", key], { encoding: "utf8", timeout: 2000, stdio: ["ignore", "pipe", "ignore"] }).trim();
      } catch {
        return ""; // key not set
      }
    };
    const system = read("AppleLocale");
    if (!system) return;
    viewLocale = regionalLocale(system, navigator.language);
    viewHourCycle = forcedHourCycle(read("AppleICUForce24HourTime"), read("AppleICUForce12HourTime"));
  } catch {
    viewLocale = undefined;
  }
}
