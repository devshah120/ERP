/**
 * The entry / exit state machine for one employee and one geofence. Pure:
 * the server runs it over every reading the phone sends, and the phone runs
 * the same rules (lib/features/geofence/domain/detector.dart) only to show
 * its own status; events are made here.
 *
 * GPS wanders, so a reading near the line proves nothing. The rules:
 * - a reading less accurate than `maxAccuracy` is ignored;
 * - inside = on or within the boundary; outside = at least `exitBuffer`
 *   metres beyond it; anything in between (the hysteresis band) keeps the
 *   state as it is;
 * - a change needs `confirmReadings` readings in a row, except a reading that
 *   is certain even allowing for its accuracy (deep inside, far outside);
 * - readings older than the last one applied are ignored (out of order);
 * - the event is dated at the first confirming reading, where it happened.
 */

export type PresenceState = "UNKNOWN" | "INSIDE" | "OUTSIDE";

export interface DetectorRules {
  maxAccuracy: number;
  exitBuffer: number;
  confirmReadings: number;
}

export interface PresenceMemory {
  state: PresenceState;
  pendingState: PresenceState | null;
  pendingCount: number;
  pendingSince: Date | null;
  pendingPoint: { lat: number; lng: number; accuracy: number | null } | null;
  lastSampleAt: Date | null;
  lastDistance: number | null;
  since: Date | null;
}

export interface Reading {
  id: string;
  lat: number;
  lng: number;
  accuracy: number | null;
  at: Date;
  /** Metres to the boundary: negative inside. */
  distance: number;
}

export interface Transition {
  type: "ENTRY" | "EXIT";
  /** The first state the employee was seen in (tracking started inside). */
  initial: boolean;
  at: Date;
  lat: number;
  lng: number;
  accuracy: number | null;
  distance: number;
  /** The reading that confirmed it, for the idempotency key. */
  readingId: string;
}

export const DEFAULT_RULES: DetectorRules = { maxAccuracy: 100, exitBuffer: 25, confirmReadings: 2 };

export function emptyMemory(): PresenceMemory {
  return { state: "UNKNOWN", pendingState: null, pendingCount: 0, pendingSince: null, pendingPoint: null, lastSampleAt: null, lastDistance: null, since: null };
}

/** What one reading says on its own: INSIDE, OUTSIDE, or null (too inaccurate, or in the band). `certain` = true even allowing for its accuracy. */
export function classify(r: Reading, rules: DetectorRules): { state: "INSIDE" | "OUTSIDE"; certain: boolean } | null {
  const acc = r.accuracy ?? rules.maxAccuracy;
  if (acc > rules.maxAccuracy) return null;
  if (r.distance <= 0) return { state: "INSIDE", certain: r.distance + acc <= 0 };
  if (r.distance >= rules.exitBuffer) return { state: "OUTSIDE", certain: r.distance - acc >= rules.exitBuffer };
  return null;
}

/** Applies one reading. Returns the new memory and the transition it confirmed, if any. */
export function step(mem: PresenceMemory, r: Reading, rules: DetectorRules): { memory: PresenceMemory; transition: Transition | null } {
  if (mem.lastSampleAt && r.at.getTime() <= mem.lastSampleAt.getTime()) return { memory: mem, transition: null };
  const next: PresenceMemory = { ...mem, lastSampleAt: r.at, lastDistance: r.distance };
  const c = classify(r, rules);
  if (!c) return { memory: next, transition: null };

  if (c.state === mem.state) {
    return { memory: { ...next, pendingState: null, pendingCount: 0, pendingSince: null, pendingPoint: null }, transition: null };
  }

  const continuing = mem.pendingState === c.state;
  const count = continuing ? mem.pendingCount + 1 : 1;
  const since = continuing && mem.pendingSince ? mem.pendingSince : r.at;
  const point = continuing && mem.pendingPoint ? mem.pendingPoint : { lat: r.lat, lng: r.lng, accuracy: r.accuracy };
  const needed = Math.max(1, Math.min(5, Math.round(rules.confirmReadings)));

  if (count < needed && !c.certain) {
    return { memory: { ...next, pendingState: c.state, pendingCount: count, pendingSince: since, pendingPoint: point }, transition: null };
  }

  const confirmed: PresenceMemory = { ...next, state: c.state, since, pendingState: null, pendingCount: 0, pendingSince: null, pendingPoint: null };
  // Tracking starting outside is just where they are; starting inside counts as an arrival.
  if (mem.state === "UNKNOWN" && c.state === "OUTSIDE") return { memory: confirmed, transition: null };
  return {
    memory: confirmed,
    transition: {
      type: c.state === "INSIDE" ? "ENTRY" : "EXIT",
      initial: mem.state === "UNKNOWN",
      at: since,
      lat: point.lat,
      lng: point.lng,
      accuracy: point.accuracy,
      distance: r.distance,
      readingId: r.id,
    },
  };
}

/** Runs a batch (already in time order) through the machine. */
export function run(mem: PresenceMemory, readings: Reading[], rules: DetectorRules): { memory: PresenceMemory; transitions: Transition[] } {
  let m = mem;
  const transitions: Transition[] = [];
  for (const r of readings) {
    const res = step(m, r, rules);
    m = res.memory;
    if (res.transition) transitions.push(res.transition);
  }
  return { memory: m, transitions };
}
