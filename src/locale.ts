/** Locale for dates and times shown in views (notes are always ISO); undefined = the app's own. */
export let viewLocale: string | undefined;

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
  try {
    if (typeof process === "undefined" || process.platform !== "darwin") return;
    const { execFileSync } = require("child_process");
    const system = execFileSync("defaults", ["read", "-g", "AppleLocale"], { encoding: "utf8", timeout: 2000 });
    viewLocale = regionalLocale(system.trim(), navigator.language);
  } catch {
    viewLocale = undefined;
  }
}
