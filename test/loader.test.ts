import { expect, test } from "bun:test";
import { drain, type LoadState, type SyncResult } from "../src/loader";
import { mergeRanges, type Range } from "../src/range";

// Fake sync: each call returns a deferred; the test resolves it. Tracks overlap and calls.
function harness() {
  let loaded: Range[] = [];
  const calls: Range[] = [];
  const waiting: ((r: SyncResult) => void)[] = [];
  let running = 0, maxRunning = 0;
  const st: LoadState = { draining: false, stopped: false, ready: true };
  const sync = (gap: Range) => {
    calls.push(gap); running++; maxRunning = Math.max(maxRunning, running);
    return new Promise<SyncResult>((res) => waiting.push((r) => {
      running--;
      if (r === "ok") loaded = mergeRanges([...loaded, gap]);
      res(r);
    }));
  };
  const run = () => drain(st, () => loaded, sync);
  const settle = async (r: SyncResult) => { waiting.shift()!(r); await new Promise((r) => setTimeout(r, 0)); };
  return { st, calls, run, settle, get loaded() { return loaded; }, get maxRunning() { return maxRunning; }, get open() { return waiting.length; } };
}
const R = (from: string, to: string): Range => ({ from, to });

test("rapid x5 navigation while a sync runs collapses to the newest range; never overlaps", async () => {
  const h = harness();
  h.st.pending = R("2026-12-01", "2026-12-08");
  void h.run();
  for (let i = 1; i <= 5; i++) { h.st.pending = R(`2026-12-${String(8 + i).padStart(2, "0")}`, "2026-12-20"); void h.run(); }
  expect(h.open).toBe(1);
  await h.settle("ok");
  expect(h.calls).toEqual([R("2026-12-01", "2026-12-08"), R("2026-12-13", "2026-12-20")]);
  await h.settle("ok");
  expect(h.maxRunning).toBe(1);
  expect(h.st.pending).toBeUndefined();
  expect(h.loaded).toEqual([R("2026-12-01", "2026-12-08"), R("2026-12-13", "2026-12-20")]);
});

test("only missing parts are fetched, one sync per gap", async () => {
  const h = harness();
  h.st.pending = R("2026-12-10", "2026-12-12");
  const p = h.run(); await h.settle("ok"); await p;
  h.st.pending = R("2026-12-01", "2026-12-20");
  const q = h.run(); await h.settle("ok"); await h.settle("ok"); await q;
  expect(h.calls.slice(1)).toEqual([R("2026-12-01", "2026-12-10"), R("2026-12-12", "2026-12-20")]);
});

test("a failed gap stops the loop and keeps a newer pending request", async () => {
  const h = harness();
  h.st.pending = R("2026-12-01", "2026-12-08");
  const p = h.run();
  const newer = R("2026-12-20", "2026-12-27");
  h.st.pending = newer;
  await h.settle(undefined); await p;
  expect(h.calls).toHaveLength(1);
  expect(h.st.pending).toEqual(newer);
  expect(h.st.draining).toBe(false);
});

test("a failed gap with no newer request leaves nothing pending and skips remaining gaps", async () => {
  const h = harness();
  h.st.pending = R("2026-12-10", "2026-12-12");
  let p = h.run(); await h.settle("ok"); await p;
  h.st.pending = R("2026-12-01", "2026-12-20");
  p = h.run(); await h.settle(undefined); await p;
  expect(h.calls).toHaveLength(2);
  expect(h.st.pending).toBeUndefined();
});

test("partial stops the loop: the next gap is never requested and nothing stays pending", async () => {
  const h = harness();
  h.st.pending = R("2026-12-10", "2026-12-12");
  let p = h.run(); await h.settle("ok"); await p; // loaded now covers the middle: two gaps below
  h.st.pending = R("2026-12-01", "2026-12-20");
  p = h.run(); await h.settle("partial");
  expect(h.calls.slice(1)).toEqual([R("2026-12-01", "2026-12-10")]); // 12-12..12-20 never requested
  expect(h.open).toBe(0);
  await p;
  expect(h.st.pending).toBeUndefined();
  expect(h.st.draining).toBe(false);
});

test("partial with a newer request pending: stops and keeps the newer request", async () => {
  const h = harness();
  h.st.pending = R("2026-12-01", "2026-12-08");
  const p = h.run();
  const newer = R("2026-12-20", "2026-12-27");
  h.st.pending = newer;
  await h.settle("partial");
  expect(h.calls).toHaveLength(1);
  expect(h.open).toBe(0);
  await p;
  expect(h.st.pending).toEqual(newer);
});

test("busy re-queues once and is bounded", async () => {
  const h = harness();
  const need = R("2026-12-01", "2026-12-08");
  h.st.pending = need;
  let p = h.run(); await h.settle("busy"); await p;
  expect(h.st.pending).toEqual(need); // re-queued for the running sync's finally to pick up
  p = h.run(); await h.settle("busy"); await p;
  expect(h.calls).toHaveLength(2); // each drain call makes at most one busy attempt: no tight loop
});

test("stopped (unloaded) state does no work", async () => {
  const h = harness();
  h.st.stopped = true;
  h.st.pending = R("2026-12-01", "2026-12-08");
  await h.run();
  expect(h.calls).toEqual([]);
});

test("before ready (layout restore, store not loaded) requests are held, latest wins; drained once ready", async () => {
  const h = harness();
  h.st.ready = false;
  h.st.pending = R("2026-12-01", "2026-12-08");
  await h.run();
  h.st.pending = R("2026-12-08", "2026-12-15");
  await h.run();
  expect(h.calls).toEqual([]);
  expect(h.st.pending).toEqual(R("2026-12-08", "2026-12-15"));
  h.st.ready = true;
  const p = h.run(); await h.settle("ok"); await p;
  expect(h.calls).toEqual([R("2026-12-08", "2026-12-15")]);
});
