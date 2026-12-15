/**
 * Shift Rotation is now day-wise (the grid at /hr/shifts/roster): the old
 * pattern rotations (shift 1–4 in turn, changing every N days) are gone.
 *
 * Each live, ACTIVE rotation is written out as roster days (one row per
 * employee per day, collection `shiftrosterdays`) with the shift the pattern
 * gave that day, so attendance, late marks and payroll read the same shift as
 * before:
 * - the day is that shift's weekly off → a WO day;
 * - otherwise → that shift.
 * Where two rotations overlap, the one starting later wins (as before). A day
 * already set on the roster keeps its shift / WO; a day with only a location
 * gets the rotation's shift and keeps the location. Days outside the
 * employee's time on the rolls are skipped. An open-ended rotation (or one
 * ending later) is written up to the end of the next financial year (31 March).
 *
 * Every rotation is then soft-deleted (inactive ones too, without writing
 * days), approval requests for the old "hr-shift-rotation" document still
 * waiting are cancelled, and its approval scheme moves to "hr-shift-roster"
 * where the workspace has none there yet. Safe to run again: converted rotations are deleted,
 * and days already on the roster are never overwritten.
 */
import { MongoClient } from "mongodb";

if (!process.env.MONGODB_URI) {
  console.error("MONGODB_URI is not set");
  process.exit(1);
}

const DAY_MS = 86_400_000;
const WEEKDAYS = ["SUNDAY", "MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY"];
const SLOTS = ["shift1Id", "shift2Id", "shift3Id", "shift4Id"];

const toDay = (d) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));

/** 31 March of the financial year after the current one. */
function horizon(now = new Date()) {
  const fyEndYear = now.getUTCMonth() >= 3 ? now.getUTCFullYear() + 1 : now.getUTCFullYear();
  return new Date(Date.UTC(fyEndYear + 1, 2, 31));
}

/** Same as rotationIndex() in the old calendar.ts: the cycle counted from the start date. */
function rotationIndex(from, everyDays, count, d) {
  const days = Math.round((d.getTime() - from.getTime()) / DAY_MS);
  const period = Math.floor(days / Math.max(1, everyDays));
  return ((period % count) + count) % count;
}

const client = new MongoClient(process.env.MONGODB_URI);
try {
  await client.connect();
  const db = client.db();
  const rotationsCol = db.collection("shiftrotations");
  const rosterCol = db.collection("shiftrosterdays");
  const end = horizon();
  const now = new Date();

  const live = await rotationsCol.find({ deletedAt: null }).toArray();
  if (live.length === 0) console.log("No shift rotations left: nothing to convert.");

  // Per business and employee, latest start first (the order the old calendar used).
  const groups = new Map();
  for (const r of live) {
    const key = `${r.businessId}:${r.employeeId}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }

  let written = 0;
  let filled = 0;
  for (const rows of groups.values()) {
    const { businessId, employeeId } = rows[0];
    const active = rows
      .filter((r) => r.status === "ACTIVE" && r.fromDate)
      .sort((a, b) => b.fromDate - a.fromDate || (b.createdAt ?? 0) - (a.createdAt ?? 0));

    const emp = await db.collection("employees").findOne({ _id: employeeId, businessId, deletedAt: null }, { projection: { dateOfJoining: 1, dateOfExit: 1 } });
    if (emp && active.length > 0) {
      const shiftIds = active.flatMap((r) => SLOTS.map((f) => r[f]).filter(Boolean));
      const shifts = await db.collection("shifts").find({ businessId, deletedAt: null, _id: { $in: shiftIds } }).toArray();
      const shiftById = new Map(shifts.map((s) => [String(s._id), s]));
      const spans = active
        .map((r) => ({
          from: toDay(r.fromDate),
          to: r.toDate ? toDay(r.toDate) : null,
          everyDays: Math.max(1, Math.floor(Number(r.rotateEveryDays) || 1)),
          // A deleted shift drops out of the cycle, as it did in the old calendar.
          shifts: SLOTS.map((f) => r[f]).filter(Boolean).map((id) => shiftById.get(String(id))).filter(Boolean),
          createdBy: r.createdBy ?? null,
        }))
        .filter((s) => s.shifts.length > 0);

      if (spans.length > 0) {
        const joined = emp.dateOfJoining ? toDay(emp.dateOfJoining) : null;
        const exited = emp.dateOfExit ? toDay(emp.dateOfExit) : null;
        let first = new Date(Math.min(...spans.map((s) => s.from.getTime())));
        let last = new Date(Math.min(end.getTime(), Math.max(...spans.map((s) => (s.to ?? end).getTime()))));
        if (joined && joined > first) first = joined;
        if (exited && exited < last) last = exited;

        const existing = new Map();
        if (first <= last) {
          const have = await rosterCol.find({ businessId, employeeId, date: { $gte: first, $lte: last } }).toArray();
          for (const h of have) existing.set(toDay(h.date).getTime(), h);
        }

        const ops = [];
        for (let t = first.getTime(); t <= last.getTime(); t += DAY_MS) {
          const day = new Date(t);
          const span = spans.find((s) => s.from <= day && (!s.to || day <= s.to));
          if (!span) continue;
          const shift = span.shifts[rotationIndex(span.from, span.everyDays, span.shifts.length, day)];
          const off = [shift.weeklyOff1, shift.weeklyOff2].filter(Boolean).includes(WEEKDAYS[day.getUTCDay()]);
          const value = { shiftId: off ? null : shift._id, weeklyOff: off };
          const had = existing.get(t);
          if (had) {
            // A day already set on the roster outranked the rotation: keep it.
            if (had.shiftId || had.weeklyOff) continue;
            ops.push({ updateOne: { filter: { _id: had._id }, update: { $set: { ...value, updatedAt: now } } } });
            filled++;
            continue;
          }
          ops.push({
            updateOne: {
              filter: { businessId, employeeId, date: day },
              update: {
                $setOnInsert: { businessId, employeeId, date: day, ...value, workLocation: "", createdBy: span.createdBy, updatedBy: span.createdBy, createdAt: now, updatedAt: now },
              },
              upsert: true,
            },
          });
          written++;
        }
        for (let i = 0; i < ops.length; i += 1000) await rosterCol.bulkWrite(ops.slice(i, i + 1000), { ordered: false });
      }
    }

    // Only once this employee's days are written, so a failed run converts the rest next time.
    await rotationsCol.updateMany({ _id: { $in: rows.map((r) => r._id) }, deletedAt: null }, { $set: { deletedAt: now, updatedAt: now } });
  }
  if (live.length > 0) console.log(`Converted ${live.length} shift rotation(s): ${written} roster day(s) added, ${filled} location-only day(s) given the rotation's shift.`);

  const cancelled = await db.collection("approvalrequests").updateMany(
    { document: "hr-shift-rotation", status: { $in: ["PENDING", "SENT_BACK"] } },
    {
      $set: {
        status: "CANCELLED",
        closedReason: "Shift Rotation is now day-wise (Shift Rotation grid); send the change again from there.",
        decidedAt: now,
        currentApproverUserIds: [],
        currentGroupId: null,
        currentRoleId: null,
      },
    }
  );
  if (cancelled.modifiedCount) console.log(`Cancelled ${cancelled.modifiedCount} waiting shift rotation approval request(s).`);

  // A workspace that had rotation changes approved keeps that on the day-wise grid (unless it already has a scheme there).
  const schemes = db.collection("approvalschemes");
  let moved = 0;
  for (const s of await schemes.find({ document: "hr-shift-rotation" }).toArray()) {
    if (await schemes.findOne({ businessId: s.businessId, document: "hr-shift-roster" }, { projection: { _id: 1 } })) continue;
    await schemes.updateOne({ _id: s._id }, { $set: { document: "hr-shift-roster", updatedAt: now } });
    moved++;
  }
  if (moved) console.log(`Moved ${moved} shift rotation approval scheme(s) to the day-wise Shift Rotation.`);
} finally {
  await client.close();
}
