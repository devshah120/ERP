/**
 * How many requests the screen is waiting on, for the top loading bar (components/ui/TopLoader).
 * apiFetch counts itself; a download or upload made with plain fetch wraps its whole run in
 * `trackActivity()` so the bar stays up until the file is read, not just until headers arrive.
 * Background polling (notices, the session re-check) passes `background` and is never counted.
 */

type Listener = (inFlight: number) => void;

let inFlight = 0;
const listeners = new Set<Listener>();

function emit() {
  for (const fn of listeners) fn(inFlight);
}

/** Counts one request until the returned function is called (calling it again does nothing). */
export function beginActivity(): () => void {
  inFlight += 1;
  emit();
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    inFlight = Math.max(0, inFlight - 1);
    emit();
  };
}

/** Runs `work` with the loading bar showing. */
export async function trackActivity<T>(work: () => Promise<T>): Promise<T> {
  const end = beginActivity();
  try {
    return await work();
  } finally {
    end();
  }
}

/** Called with the number of requests in flight whenever it changes; returns the unsubscribe. */
export function subscribeActivity(fn: Listener): () => void {
  listeners.add(fn);
  fn(inFlight);
  return () => {
    listeners.delete(fn);
  };
}

/* ---- Screen holds: something with nothing to show yet (the workspace, a screen's code) ---- */

type HoldListener = (label: string | null) => void;

const holds: string[] = [];
const holdListeners = new Set<HoldListener>();

function emitHolds() {
  const label = holds.length ? holds[holds.length - 1] : null;
  for (const fn of holdListeners) fn(label);
}

/** Shows the centred logo loader with `label` until the returned function is called. */
export function holdScreenLoader(label: string): () => void {
  holds.push(label);
  emitHolds();
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    const i = holds.lastIndexOf(label);
    if (i >= 0) holds.splice(i, 1);
    emitHolds();
  };
}

/** Called with the label of the latest hold (null when none) whenever it changes; returns the unsubscribe. */
export function subscribeHolds(fn: HoldListener): () => void {
  holdListeners.add(fn);
  fn(holds.length ? holds[holds.length - 1] : null);
  return () => {
    holdListeners.delete(fn);
  };
}
