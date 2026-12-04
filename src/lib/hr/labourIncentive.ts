import { Types } from "mongoose";
import Decimal from "decimal.js";
import { z } from "zod";
import { AppError } from "@/lib/errors/AppError";
import { recordAudit } from "@/lib/services/auditService";
import { toDecimal128 } from "@/lib/documents/decimal128";
import { holdForApproval } from "@/lib/approvals/service";
import { Contractor, ContractWorker, ContractAttendance, LabourIncentive, LabourIncentiveMatrix, PAYOUT_NEXT_MONTH, PAYOUT_SAME_MONTH } from "@/models/contractLabour";
import type { AuthContext } from "@/lib/auth/context";
import { dayKey, monthRange } from "./calendar";
import { incentiveDaysFor, reportPeriod } from "./incentive";
import { labourLockKey, labourLocks } from "./labourLocks";
import type { ApprovedRun } from "./attendance";
import { monthLabel, type AnyDoc } from "./common";

/*
 * Labour incentive: contract workers who work enough days in a month (or
 * year) earn extra days' wages, e.g. 30 days → 1 day. The matrix holds the
 * slabs and the payroll month; adding it writes LabourIncentive rows that the
 * month's labour wages (overtimeReport) include. Days are counted per worker
 * per contractor, as wages are.
 */

const ZERO = new Decimal(0);
const d = (v: unknown) => new Decimal(v === null || v === undefined || v === "" ? "0" : String(v));

/* ------------------------------------------------------------------ */
/* Pure rules                                                          */
/* ------------------------------------------------------------------ */

/** The days a matrix counts: the month, or the calendar / financial year starting in `year`. */
export function labourIncentivePeriod(period: string, year: number, month: number) {
  if (period !== "MONTH") return reportPeriod(year, period === "FINANCIAL_YEAR");
  const { start, end } = monthRange(year, month);
  return { start, end, label: monthLabel(month, year) };
}

/** The wages month a matrix pays a period in: its last month, the next one, or the first `payoutMonth` from its last month on. */
export function labourPayout(payoutMonth: number, periodEnd: Date): { year: number; month: number } {
  const year = periodEnd.getUTCFullYear();
  const month = periodEnd.getUTCMonth() + 1;
  if (payoutMonth === PAYOUT_SAME_MONTH) return { year, month };
  if (payoutMonth === PAYOUT_NEXT_MONTH) return month === 12 ? { year: year + 1, month: 1 } : { year, month: month + 1 };
  return { year: payoutMonth >= month ? year : year + 1, month: payoutMonth };
}

export interface LabourDays {
  present: number;
  half: number;
  weeklyOff: number;
  holiday: number;
}

/** Days that count towards the slab: present, half days as half, and weekly offs / holidays if the matrix says so. */
export function labourDaysCounted(a: LabourDays, m: { countWeeklyOff?: boolean; countHoliday?: boolean }): number {
  let days = new Decimal(a.present).plus(new Decimal(a.half).dividedBy(2));
  if (m.countWeeklyOff) days = days.plus(a.weeklyOff);
  if (m.countHoliday) days = days.plus(a.holiday);
  return days.toNumber();
}

/* ------------------------------------------------------------------ */
/* Calculation                                                         */
/* ------------------------------------------------------------------ */

const id = z.string().trim().regex(/^[a-f\d]{24}$/i, "Choose an incentive matrix");
const optionalId = z.string().trim().regex(/^([a-f\d]{24})?$/i, "Choose a valid contractor").optional();

export const labourIncentiveQuery = z
  .object({
    matrixId: id,
    year: z.coerce.number().int().min(2000).max(2100),
    /** The month counted; ignored by a yearly matrix. */
    month: z.coerce.number().int().min(1).max(12).default(1),
    /** The wages month to pay in, when not the matrix's own. */
    payYear: z.coerce.number().int().min(2000).max(2101).optional(),
    payMonth: z.coerce.number().int().min(1).max(12).optional(),
    contractorId: optionalId,
  })
  .refine((v) => (v.payYear === undefined) === (v.payMonth === undefined), { path: ["payMonth"], message: "Choose the payroll month and year" });

export const labourIncentivePostSchema = labourIncentiveQuery.and(z.object({ /** Takes the period's incentive out of the wages again. */ remove: z.boolean().optional().default(false) }));

type Query = z.infer<typeof labourIncentiveQuery>;

/** Each worker's days for the period, the slab reached, the extra wages, and whether they are already in a month's wages. */
export async function labourIncentive(ctx: AuthContext, q: Query) {
  const m = await LabourIncentiveMatrix.findOne({ _id: q.matrixId, businessId: ctx.businessId, deletedAt: null }).lean<AnyDoc>();
  if (!m) throw AppError.notFound("Labour incentive matrix not found");
  const p = labourIncentivePeriod(m.period, q.year, q.month);
  const ownPayout = labourPayout(Number(m.payoutMonth ?? PAYOUT_SAME_MONTH), p.end);
  const payout = q.payYear && q.payMonth ? { year: q.payYear, month: q.payMonth } : ownPayout;
  if (monthRange(payout.year, payout.month).end < p.end) {
    throw AppError.badRequest(`The incentive for ${p.label} can't be paid in ${monthLabel(payout.month, payout.year)}, before the period ends.`, "PAYOUT_BEFORE_PERIOD");
  }

  const only = (m.contractorIds ?? []).map(String) as string[];
  const contractorFilter = q.contractorId ? (only.length === 0 || only.includes(q.contractorId) ? [q.contractorId] : []) : only;
  const scoped = q.contractorId || only.length > 0 ? { contractorId: { $in: contractorFilter.map((c) => new Types.ObjectId(c)) } } : {};

  const [groups, posted] = await Promise.all([
    ContractAttendance.aggregate<{ _id: { w: Types.ObjectId; c: Types.ObjectId; s: string }; n: number }>([
      { $match: { businessId: ctx.businessId, date: { $gte: p.start, $lte: p.end }, ...scoped } },
      { $group: { _id: { w: "$workerId", c: "$contractorId", s: "$status" }, n: { $sum: 1 } } },
    ]),
    // Everything posted for the period, also for contractors since taken off the matrix, so it can be removed.
    LabourIncentive.find({ businessId: ctx.businessId, matrixId: m._id, periodStart: p.start, ...(q.contractorId ? { contractorId: new Types.ObjectId(q.contractorId) } : {}) }).lean<AnyDoc[]>(),
  ]);
  const byKey = new Map<string, LabourDays>();
  const acc = (key: string) => byKey.get(key) ?? byKey.set(key, { present: 0, half: 0, weeklyOff: 0, holiday: 0 }).get(key)!;
  for (const g of groups) {
    const a = acc(`${g._id.w}:${g._id.c}`);
    if (g._id.s === "PRESENT") a.present = g.n;
    else if (g._id.s === "HALF_DAY") a.half = g.n;
    else if (g._id.s === "WEEKLY_OFF") a.weeklyOff = g.n;
    else if (g._id.s === "HOLIDAY") a.holiday = g.n;
  }
  const postedBy = new Map(posted.map((r) => [`${r.workerId}:${r.contractorId}`, r]));
  for (const key of postedBy.keys()) acc(key);

  const keys = [...byKey.keys()].map((k) => k.split(":"));
  const [workers, contractors, locks] = await Promise.all([
    ContractWorker.find({ businessId: ctx.businessId, _id: { $in: [...new Set(keys.map((k) => k[0]))] } }, { workerCode: 1, name: 1, dailyWage: 1 }).lean<AnyDoc[]>(),
    Contractor.find({ businessId: ctx.businessId, _id: { $in: [...new Set(keys.map((k) => k[1]))] } }, { name: 1, defaultDailyWage: 1 }).lean<AnyDoc[]>(),
    labourLocks(ctx.businessId, [payout, ...posted.map((r) => ({ year: r.payYear as number, month: r.payMonth as number }))]),
  ]);
  const wBy = new Map(workers.map((w) => [String(w._id), w]));
  const cBy = new Map(contractors.map((c) => [String(c._id), c]));
  const slabs = [...(m.slabs ?? [])].map((s: AnyDoc) => ({ minValue: Number(s.minValue), incentiveDays: Number(s.incentiveDays) })).sort((a, b) => a.minValue - b.minValue);
  const periodDays = Math.round((p.end.getTime() - p.start.getTime()) / 86_400_000) + 1;

  const rows = [];
  let total = ZERO;
  for (const [key, a] of byKey) {
    const [wId, cId] = key.split(":");
    const w = wBy.get(wId);
    const c = cBy.get(cId);
    if (!w || !c) continue;
    const days = labourDaysCounted(a, m);
    const percent = new Decimal(days).times(100).dividedBy(periodDays).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    const { incentiveDays, slab } = incentiveDaysFor(slabs, m.basis === "PERCENT" ? percent.toNumber() : days);
    const dayWage = d(w.dailyWage).gt(0) ? d(w.dailyWage) : d(c.defaultDailyWage);
    const amount = dayWage.times(incentiveDays).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    total = total.plus(amount);
    const was = postedBy.get(key);
    // Approved wages can't gain or lose an incentive: neither the month it would go to nor the one it is in.
    const lock = locks.get(labourLockKey(cId, payout.year, payout.month)) ?? (was ? locks.get(labourLockKey(cId, was.payYear, was.payMonth)) : undefined);
    rows.push({
      workerId: wId,
      workerCode: w.workerCode as string,
      name: w.name as string,
      contractorId: cId,
      contractor: c.name as string,
      presentDays: a.present,
      halfDays: a.half,
      weeklyOffs: a.weeklyOff,
      holidays: a.holiday,
      daysCounted: days,
      percent: percent.toFixed(1),
      slab,
      incentiveDays,
      dayWage: dayWage.toFixed(2),
      amount: amount.toFixed(2),
      posted: was ? { amount: d(was.amount).toFixed(2), year: was.payYear as number, month: was.payMonth as number, label: monthLabel(was.payMonth, was.payYear) } : null,
      /** The approved labour payroll that freezes this incentive, if any. */
      lockedBy: lock?.runNumber ?? null,
    });
  }
  rows.sort((x, y) => x.contractor.localeCompare(y.contractor) || x.workerCode.localeCompare(y.workerCode));

  const open = rows.filter((r) => !r.lockedBy && d(r.amount).gt(0));
  return {
    matrix: { id: String(m._id), name: m.name as string, period: m.period as string, basis: m.basis as string, slabs },
    period: { label: p.label, start: dayKey(p.start), end: dayKey(p.end), days: periodDays },
    payout: { ...payout, label: monthLabel(payout.month, payout.year) },
    rows,
    totals: {
      workers: new Set(rows.map((r) => r.workerId)).size,
      payable: rows.filter((r) => d(r.amount).gt(0)).length,
      amount: total.toFixed(2),
      posted: posted.reduce((t, r) => t.plus(d(r.amount)), ZERO).toFixed(2),
      /** What "Add to wages" would write now: the rest is in approved labour payrolls. */
      open: open.length,
      openAmount: open.reduce((t, r) => t.plus(r.amount), ZERO).toFixed(2),
      openPosted: rows.filter((r) => !r.lockedBy && r.posted).length,
      locked: rows.filter((r) => r.lockedBy && (r.posted || d(r.amount).gt(0))).length,
      noWage: rows.filter((r) => r.incentiveDays > 0 && d(r.dayWage).lte(0)).length,
    },
  };
}

/**
 * Adds the incentive to the payout month's labour wages, replacing what was
 * added for the period before (also when that was another month), or takes it
 * out again with `remove`. Contractors whose wages are already approved are
 * left as they are.
 */
export async function postLabourIncentive(ctx: AuthContext, input: z.infer<typeof labourIncentivePostSchema>, opts: ApprovedRun = {}) {
  const { remove, ...q } = input;
  const result = await labourIncentive(ctx, q);
  const open = result.rows.filter((r) => !r.lockedBy);
  const due = remove ? [] : open.filter((r) => d(r.amount).gt(0));
  const drop = open.filter((r) => r.posted && !due.includes(r));
  if (due.length === 0 && drop.length === 0) {
    const locked = result.rows.find((r) => r.lockedBy && (r.posted || d(r.amount).gt(0)));
    if (locked) throw AppError.badRequest(`${locked.contractor}'s labour payroll (${locked.lockedBy}) is already approved, so its incentive is locked.`, "PAYROLL_LOCKED");
    throw AppError.badRequest(remove ? `No incentive has been added for ${result.period.label}.` : `Nobody reaches a slab in ${result.period.label}.`, "NOTHING_TO_POST");
  }
  const amount = due.reduce((t, r) => t.plus(r.amount), ZERO).toFixed(2);

  if (!opts.approved) {
    const held = await holdForApproval(ctx, {
      document: "hr-labour-incentive",
      targetKey: `labour-incentive:${result.matrix.id}:${result.period.start}`,
      summary: remove
        ? `Remove ${result.matrix.name} for ${result.period.label}: ${drop.length} worker(s)`
        : `${result.matrix.name} for ${result.period.label}: ${due.length} worker(s), ${amount} in ${result.payout.label} wages`,
      details: [
        { label: "Incentive matrix", value: result.matrix.name },
        { label: "Days worked in", value: result.period.label },
        { label: "Paid with", value: `${result.payout.label} labour wages` },
        { label: "Workers", value: String(remove ? drop.length : due.length) },
        { label: "Total", value: amount },
      ],
      amount,
      payload: input,
    });
    if (held) return held;
  }

  const filterOf = (r: (typeof result.rows)[number]) => ({
    businessId: ctx.businessId,
    matrixId: new Types.ObjectId(result.matrix.id),
    periodStart: new Date(`${result.period.start}T00:00:00Z`),
    workerId: new Types.ObjectId(r.workerId),
    contractorId: new Types.ObjectId(r.contractorId),
  });
  await LabourIncentive.bulkWrite([
    ...due.map((r) => ({
      updateOne: {
        filter: filterOf(r),
        update: {
          $set: {
            periodEnd: new Date(`${result.period.end}T00:00:00Z`),
            payYear: result.payout.year,
            payMonth: result.payout.month,
            daysCounted: r.daysCounted,
            incentiveDays: r.incentiveDays,
            dayWage: toDecimal128(new Decimal(r.dayWage)),
            amount: toDecimal128(new Decimal(r.amount)),
            note: `${result.matrix.name} ${result.period.label}: ${r.daysCounted} day(s) worked, ${r.incentiveDays} extra`,
            updatedBy: ctx.userId,
          },
          $setOnInsert: { createdBy: ctx.userId },
        },
        upsert: true,
      },
    })),
    ...drop.map((r) => ({ deleteOne: { filter: filterOf(r) } })),
  ]);
  await recordAudit({
    businessId: ctx.businessId,
    userId: ctx.userId,
    action: "UPDATE",
    module: "hr.contract-labour",
    documentType: "LabourIncentive",
    newValue: { incentive: result.matrix.name, period: result.period.label, payout: result.payout.label, added: due.length, removed: drop.length, amount },
    reason: remove ? "Labour incentive removed from wages" : "Labour incentive added to wages",
  });
  return { added: due.length, removed: drop.length, amount, payout: result.payout.label };
}

/* ------------------------------------------------------------------ */
/* Check for the labour payroll                                        */
/* ------------------------------------------------------------------ */

/**
 * Incentive that belongs to a wages month by its matrix but is not in those
 * wages (never added, or the days, wage or slabs changed since). Wages that
 * are already approved are left out.
 */
export async function incentiveNotInWages(ctx: AuthContext, year: number, month: number) {
  const matrices = await LabourIncentiveMatrix.find({ businessId: ctx.businessId, deletedAt: null, status: "ACTIVE" }, { name: 1, period: 1, payoutMonth: 1 }).sort({ name: 1 }).lean<AnyDoc[]>();
  const out = [];
  for (const m of matrices) {
    // Periods that could pay in this month: the last twelve months, or the last years.
    const candidates =
      m.period === "MONTH"
        ? Array.from({ length: 12 }, (_, i) => {
            const on = new Date(Date.UTC(year, month - 1 - i, 1));
            return { year: on.getUTCFullYear(), month: on.getUTCMonth() + 1 };
          })
        : [year, year - 1, year - 2].map((y) => ({ year: y, month: 1 }));
    for (const c of candidates) {
      const pay = labourPayout(Number(m.payoutMonth ?? PAYOUT_SAME_MONTH), labourIncentivePeriod(m.period, c.year, c.month).end);
      if (pay.year !== year || pay.month !== month) continue;
      const r = await labourIncentive(ctx, { matrixId: String(m._id), ...c });
      const open = r.rows.filter((x) => !x.lockedBy);
      const here = (x: (typeof open)[number]) => x.posted?.year === year && x.posted.month === month;
      const missing = open.filter((x) => !x.posted && d(x.amount).gt(0));
      const changed = open.filter((x) => here(x) && x.posted!.amount !== x.amount);
      if (missing.length === 0 && changed.length === 0) continue;
      out.push({
        matrixId: String(m._id),
        matrix: m.name as string,
        year: c.year,
        month: c.month,
        period: r.period.label,
        missing: missing.length,
        missingAmount: missing.reduce((t, x) => t.plus(x.amount), ZERO).toFixed(2),
        changed: changed.length,
        /** Put in another month on purpose: adding the period again would move them here. */
        elsewhere: open.filter((x) => x.posted && !here(x)).length,
      });
    }
  }
  return out;
}
