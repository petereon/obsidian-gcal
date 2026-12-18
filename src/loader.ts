import { missingParts, type Range } from "./range";

// "ok": written and safe to mark loaded; "busy": another sync was running; "partial": written but a calendar failed;
// undefined: aborted (missing config, auth, store error, ...).
export type SyncResult = "ok" | "busy" | "partial" | undefined;
// ready: layout restored and the events file read once (main.ts onLayoutReady). Until then requests only set `pending`.
export type LoadState = { pending?: Range; draining: boolean; stopped: boolean; ready: boolean };

// Fetches the missing parts of the newest pending range, one sync per gap, never two at once. A request made while it
// runs replaces `pending` (latest wins) and is processed next. Stops on the first non-"ok" result; a newer pending
// request is kept. "busy" re-queues the range once per drain call; the running sync's owner calls drain again.
export async function drain(st: LoadState, loaded: () => Range[], sync: (gap: Range) => Promise<SyncResult>): Promise<void> {
  if (st.draining || !st.ready) return; // not ready: keep `pending` for the drain that onLayoutReady starts
  st.draining = true;
  let requeued = false;
  try {
    while (st.pending && !st.stopped) {
      const needed = st.pending;
      st.pending = undefined;
      for (const gap of missingParts(loaded(), needed)) {
        if (st.pending || st.stopped) break; // a newer range arrived: drop the rest of this one
        const res = await sync(gap);
        if (res === "ok") continue;
        if (res === "busy" && !requeued) {
          requeued = true;
          st.pending ??= needed;
        }
        return;
      }
    }
  } finally {
    st.draining = false;
  }
}
