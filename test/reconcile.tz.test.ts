import { expect, test } from "bun:test";

// Missing detection must agree with the local-midnight range window in every zone, so each zone runs in its own process.
const missingIn = (tz: string): string[] => {
  const p = Bun.spawnSync({ cmd: [process.execPath, `${import.meta.dir}/tz-missing.ts`], env: { ...process.env, TZ: tz } });
  if (p.exitCode !== 0) throw new Error(p.stderr.toString());
  return JSON.parse(p.stdout.toString());
};

for (const tz of ["America/New_York", "Europe/Bratislava", "UTC", "Pacific/Auckland"]) {
  test(`range sync in ${tz}: all-day dates compared at local midnight, timed events by instant`, () => {
    expect(missingIn(tz)).toEqual(["allday-first", "allday-last", "timed-last", "timed-start"]);
  });
}
