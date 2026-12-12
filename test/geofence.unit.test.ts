import { describe, it, expect } from "vitest";
import { haversine, pointInPolygon, signedDistance, shapeProblem, polygonSelfIntersects, polygonAreaCentroid, normalizePolygon, validCoordinate, type LatLng } from "@/lib/geofence/geo";
import { emptyMemory, run, step, type Reading } from "@/lib/geofence/detector";
import { withinSchedule, scheduleLabel } from "@/lib/geofence/schedule";
import { cleanBatch } from "@/lib/geofence/tracking";
import { pairVisits } from "@/lib/geofence/reports";

// Ahmedabad: a 100 m circle and a ~200 m square around the same office.
const office = { lat: 23.0225, lng: 72.5714 };
const circle = { type: "CIRCLE" as const, latitude: office.lat, longitude: office.lng, radius: 100 };
const d = 0.0009; // ≈ 100 m of latitude
const square: LatLng[] = [
  { lat: office.lat - d, lng: office.lng - d },
  { lat: office.lat - d, lng: office.lng + d },
  { lat: office.lat + d, lng: office.lng + d },
  { lat: office.lat + d, lng: office.lng - d },
];
const polygon = { type: "POLYGON" as const, polygon: square };
/** A point `m` metres north of the office. */
const north = (m: number): LatLng => ({ lat: office.lat + m / 111_195, lng: office.lng });

describe("geometry", () => {
  it("measures great-circle distance (haversine)", () => {
    // Ahmedabad → Mumbai ≈ 441 km.
    expect(haversine(office, { lat: 19.076, lng: 72.8777 }) / 1000).toBeCloseTo(441, -1);
    expect(haversine(office, north(100))).toBeCloseTo(100, 0);
  });

  it("gives a signed distance to a circle boundary", () => {
    expect(signedDistance(circle, office)).toBeCloseTo(-100, 0);
    expect(signedDistance(circle, north(150))).toBeCloseTo(50, 0);
  });

  it("tests points in a polygon and their distance to the edge", () => {
    expect(pointInPolygon(office, square)).toBe(true);
    expect(pointInPolygon(north(200), square)).toBe(false);
    // Nearest edges are east / west: 0.0009° of longitude × cos(23°) ≈ 92 m.
    expect(signedDistance(polygon, office)).toBeCloseTo(-92, 0);
    expect(signedDistance(polygon, north(150))).toBeCloseTo(50, -1);
    // Concave "L": the notch is outside.
    const L: LatLng[] = [
      { lat: 0.001, lng: 0.001 },
      { lat: 0.001, lng: 0.003 },
      { lat: 0.002, lng: 0.003 },
      { lat: 0.002, lng: 0.002 },
      { lat: 0.003, lng: 0.002 },
      { lat: 0.003, lng: 0.001 },
    ];
    expect(pointInPolygon({ lat: 0.0015, lng: 0.0025 }, L)).toBe(true);
    expect(pointInPolygon({ lat: 0.0025, lng: 0.0025 }, L)).toBe(false);
  });

  it("validates shapes", () => {
    expect(shapeProblem(circle)).toBeNull();
    expect(shapeProblem({ ...circle, radius: 5 })).toMatch(/at least/);
    expect(shapeProblem(polygon)).toBeNull();
    expect(shapeProblem({ type: "POLYGON", polygon: square.slice(0, 2) })).toMatch(/3 points/);
    const bowtie = [square[0], square[2], square[1], square[3]];
    expect(polygonSelfIntersects(bowtie)).toBe(true);
    expect(shapeProblem({ type: "POLYGON", polygon: bowtie })).toMatch(/cross/);
    expect(polygonAreaCentroid(square).centroid.lat).toBeCloseTo(office.lat, 5);
    expect(normalizePolygon([...square, square[0]])).toHaveLength(4);
    expect(validCoordinate({ lat: 0, lng: 0 })).toBe(false);
    expect(validCoordinate({ lat: 91, lng: 0 })).toBe(false);
  });
});

const rules = { maxAccuracy: 100, exitBuffer: 25, confirmReadings: 2 };
let n = 0;
const reading = (distance: number, minute: number, accuracy = 20): Reading => ({ id: `r-${++n}`, lat: 0, lng: 0, accuracy, distance, at: new Date(Date.UTC(2026, 11, 1, 9, minute)) });

describe("entry / exit detector", () => {
  it("confirms an entry after two readings inside, dated at the first", () => {
    let m = run(emptyMemory(), [reading(500, 0)], rules).memory;
    expect(m.state).toBe("OUTSIDE");
    const first = reading(-10, 5);
    let res = step(m, first, rules);
    expect(res.transition).toBeNull();
    m = res.memory;
    res = step(m, reading(-12, 6), rules);
    expect(res.transition).toMatchObject({ type: "ENTRY", initial: false, at: first.at });
    expect(res.memory.state).toBe("INSIDE");
  });

  it("ignores GPS jitter around the boundary (hysteresis band)", () => {
    const { memory, transitions } = run(emptyMemory(), [reading(-40, 0, 10), reading(5, 1), reading(-2, 2), reading(15, 3), reading(-1, 4), reading(20, 5)], rules);
    expect(memory.state).toBe("INSIDE");
    // Only the initial arrival (tracking started inside, certain).
    expect(transitions.map((t) => t.type)).toEqual(["ENTRY"]);
    expect(transitions[0].initial).toBe(true);
  });

  it("does not count inaccurate readings", () => {
    const { memory, transitions } = run(emptyMemory(), [reading(-50, 0, 500), reading(-50, 1, 300)], rules);
    expect(memory.state).toBe("UNKNOWN");
    expect(transitions).toHaveLength(0);
  });

  it("takes a single certain reading, and resets a change that wasn't confirmed", () => {
    let m = run(emptyMemory(), [reading(-80, 0, 10)], rules).memory;
    expect(m.state).toBe("INSIDE");
    m = step(m, reading(30, 1, 20), rules).memory; // probably outside: pending
    expect(m.pendingState).toBe("OUTSIDE");
    m = step(m, reading(-30, 2, 20), rules).memory; // back inside: pending cleared
    expect(m.pendingState).toBeNull();
    const res = step(m, reading(400, 3, 20), rules); // far outside, certain
    expect(res.transition?.type).toBe("EXIT");
  });

  it("ignores readings older than the last applied (out of order)", () => {
    const m = run(emptyMemory(), [reading(-80, 30, 10)], rules).memory;
    const res = step(m, reading(500, 10, 10), rules);
    expect(res.memory).toBe(m);
    expect(res.transition).toBeNull();
  });
});

describe("working hours", () => {
  const sched = { days: [1, 2, 3, 4, 5], start: "09:00", end: "18:00" };
  it("reads the schedule in the workspace's zone", () => {
    // Tue 1 Dec 2026, 10:00 IST = 04:30 UTC.
    expect(withinSchedule(sched, new Date("2026-12-01T04:30:00Z"), "Asia/Kolkata")).toBe(true);
    expect(withinSchedule(sched, new Date("2026-12-01T13:00:00Z"), "Asia/Kolkata")).toBe(false); // 18:30
    expect(withinSchedule(sched, new Date("2026-12-06T04:30:00Z"), "Asia/Kolkata")).toBe(false); // Sunday
    expect(withinSchedule(null, new Date(), "Asia/Kolkata")).toBe(true);
    expect(scheduleLabel(sched)).toBe("Mon–Fri · 09:00–18:00");
  });
  it("handles overnight windows", () => {
    const night = { days: [1], start: "22:00", end: "06:00" };
    expect(withinSchedule(night, new Date("2026-11-30T17:30:00Z"), "Asia/Kolkata")).toBe(true); // Mon 23:00
    expect(withinSchedule(night, new Date("2026-11-30T23:30:00Z"), "Asia/Kolkata")).toBe(true); // Tue 05:00
    expect(withinSchedule(night, new Date("2026-12-01T23:30:00Z"), "Asia/Kolkata")).toBe(false); // Wed 05:00
  });
});

describe("sync batch checks", () => {
  const now = new Date("2026-12-01T10:00:00Z");
  const s = (id: string, at: string, extra: Record<string, unknown> = {}) => ({ id, lat: office.lat, lng: office.lng, accuracy: 10, recordedAt: new Date(at), ...extra });

  it("corrects readings for a wrong phone clock", () => {
    // The phone is two hours ahead: sentAt and the reading are both shifted.
    const res = cleanBatch({ sentAt: new Date("2026-12-01T12:00:00Z"), samples: [s("aaaaaaaa", "2026-12-01T11:55:00Z")] }, now, { maxOfflineHours: 72 }, null);
    expect(res.skewMs).toBe(2 * 3600_000);
    expect(res.accepted[0].at.toISOString()).toBe("2026-12-01T09:55:00.000Z");
  });

  it("refuses future, stale, mocked, impossible and repeated readings, and sorts the rest", () => {
    const res = cleanBatch(
      {
        sentAt: now,
        samples: [
          s("bbbbbbbb", "2026-12-01T09:50:00Z"),
          s("aaaaaaaa", "2026-12-01T09:40:00Z"),
          s("aaaaaaaa", "2026-12-01T09:40:00Z"),
          s("cccccccc", "2026-12-01T11:00:00Z"),
          s("dddddddd", "2026-11-20T09:00:00Z"),
          s("eeeeeeee", "2026-12-01T09:45:00Z", { mocked: true }),
          s("ffffffff", "2026-12-01T09:51:00Z", { lat: 19.076, lng: 72.8777 }), // Mumbai a minute later
          s("gggggggg", "2026-12-01T09:52:00Z", { lat: 0, lng: 0 }),
        ],
      },
      now,
      { maxOfflineHours: 72 },
      null
    );
    expect(res.accepted.map((a) => a.id)).toEqual(["aaaaaaaa", "bbbbbbbb"]);
    expect(Object.fromEntries(res.rejected.map((r) => [r.id, r.reason]))).toEqual({
      aaaaaaaa: "DUPLICATE_IN_BATCH",
      cccccccc: "FUTURE_TIME",
      dddddddd: "TOO_OLD",
      eeeeeeee: "MOCK_LOCATION",
      ffffffff: "IMPOSSIBLE_JUMP",
      gggggggg: "INVALID_COORDINATE",
    });
  });
});

describe("time inside", () => {
  const ev = (type: "ENTRY" | "EXIT", at: string, geofenceId = "g1") => ({ employeeId: "e1", geofenceId, branchId: null, type, at: new Date(at) });
  it("pairs entries with exits and never invents a duration", () => {
    const { visits, unpaired } = pairVisits([
      ev("EXIT", "2026-12-01T08:00:00Z"), // exit with no entry
      ev("ENTRY", "2026-12-01T09:00:00Z"),
      ev("EXIT", "2026-12-01T12:30:00Z"),
      ev("ENTRY", "2026-12-01T13:00:00Z"),
      ev("ENTRY", "2026-12-01T14:00:00Z"), // the exit between was lost
      ev("EXIT", "2026-12-01T18:00:00Z"),
      ev("ENTRY", "2026-12-01T09:30:00Z", "g2"), // overlapping geofence, still inside
    ]);
    expect(visits.map((v) => v.minutes)).toEqual([210, 240]);
    expect(unpaired).toHaveLength(3);
  });
});
