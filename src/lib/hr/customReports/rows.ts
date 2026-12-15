import Decimal from "decimal.js";
import { Types } from "mongoose";
import { AppError } from "@/lib/errors/AppError";
import type { AuthContext } from "@/lib/auth/context";
import {
  Employee,
  HrDepartment,
  Designation,
  HrGrade,
  HolidayCalendar,
  Holiday,
  Shift,
  OvertimeSetting,
  SalaryStructure,
  LeaveType,
  Attendance,
  LeaveApplication,
  EmployeeLoan,
  ExpenseClaim,
  AssetAllocation,
  HrAsset,
  Payslip,
  PayrollRun,
  PayrollVariable,
  PayComponent,
  WORKING_STATUSES,
} from "@/models/hr";
import { Branch } from "@/models/Branch";
import { Contractor, ContractWorker, ContractAttendance, LabourIncentive, LabourIncentiveMatrix, LabourPayrollRun, LabourWageSlip } from "@/models/contractLabour";
import { loadCalendar, eachDay, monthRange, dayKey, toDay } from "@/lib/hr/calendar";
import { summarizeMonth, countingStart, leadAttendance, withLead } from "@/lib/hr/attendance";
import { monthPenalties } from "@/lib/hr/attendancePenalties";
import { monthRules } from "@/lib/hr/attendancePolicy";
import { balancesFor, type LeaveBalance } from "@/lib/hr/leave";
import { overtimeReport, type OvertimeRow } from "@/lib/hr/contractLabour";
import type { AnyDoc } from "@/lib/hr/common";
import { dec, payslipLines, type AttMonthRec, type Lookups, type RepaymentRec, type RowCtx } from "./fields";
import { monthKey, type ResolvedPeriod, type YM } from "./types";

/*
 * Turns the report's grain into rows and joins every source the report uses
 * onto them. Each row stands for exactly one employee (or employee-month, or
 * record), so combining modules never repeats a row.
 */

/** More rows than this before filters, and the report asks for a narrower period. */
export const MAX_RAW_ROWS = 150_000;

export interface Env {
  ctx: AuthContext;
  businessId: Types.ObjectId;
  period: ResolvedPeriod;
  today: Date;
  includeExited: boolean;
  /** Branches the user is limited to; null = every branch. */
  branches: Set<string> | null;
}

/** "base" = per person; "month" = per person per month; otherwise the record source. */
export type Grain = { kind: "base"; dims: string[] } | { kind: "month"; dims: string[] } | { kind: "record"; source: string };

const idOf = (v: unknown) => (v ? String(v) : "");
const ymOf = (d: unknown): YM | null => {
  if (!d) return null;
  const x = new Date(String(d instanceof Date ? d.toISOString() : d));
  return Number.isNaN(x.getTime()) ? null : { year: x.getUTCFullYear(), month: x.getUTCMonth() + 1 };
};
const ymNum = (m: YM) => m.year * 12 + m.month - 1;

function guard(count: number) {
  if (count > MAX_RAW_ROWS) {
    throw AppError.badRequest(`This report would read ${count.toLocaleString("en-IN")} rows, more than the ${MAX_RAW_ROWS.toLocaleString("en-IN")} it can handle at once. Choose a shorter period or add filters.`, "REPORT_TOO_LARGE");
  }
}

function dateRange(p: ResolvedPeriod, field: string): Record<string, unknown> {
  if (!p.from || !p.to) return {};
  return { [field]: { $gte: p.from, $lte: p.to } };
}

/** Months of the period, refusing an open-ended period where months are needed. */
export function periodMonths(p: ResolvedPeriod, what: string): YM[] {
  if (!p.months) throw AppError.badRequest(`${what} is worked out month by month: choose a period instead of "All dates".`, "PERIOD_REQUIRED");
  return p.months;
}

async function namesOf(lookups: Map<string, string>, kind: string, rows: AnyDoc[], label: (r: AnyDoc) => string) {
  for (const r of rows) lookups.set(`${kind}:${String(r._id)}`, label(r));
}

/* ------------------------------------------------------------------ */
/* Employee reports                                                    */
/* ------------------------------------------------------------------ */

const working = (e: AnyDoc, today: Date) => (WORKING_STATUSES as readonly string[]).includes(e.employmentStatus) && (!e.dateOfExit || toDay(e.dateOfExit) >= today) && !e.deletedAt;

function employedIn(e: AnyDoc, start: Date, end: Date) {
  if (e.deletedAt || !e.dateOfJoining || toDay(e.dateOfJoining) > end) return false;
  if (e.dateOfExit) return toDay(e.dateOfExit) >= start;
  return (WORKING_STATUSES as readonly string[]).includes(e.employmentStatus);
}

export async function employeeRows(env: Env, used: Set<string>, grain: Grain, keep: (r: RowCtx, L: Lookups) => boolean): Promise<{ rows: RowCtx[]; lookups: Lookups }> {
  const b = env.businessId;
  const [emps, depts, desigs, grades, calendars, branches, ots, structures, shifts, leaveTypes, runs] = await Promise.all([
    Employee.find({ businessId: b }).lean<AnyDoc[]>(),
    HrDepartment.find({ businessId: b }, { code: 1, name: 1, costCenter: 1 }).lean<AnyDoc[]>(),
    Designation.find({ businessId: b }, { name: 1 }).lean<AnyDoc[]>(),
    HrGrade.find({ businessId: b }, { name: 1 }).lean<AnyDoc[]>(),
    HolidayCalendar.find({ businessId: b }, { name: 1 }).lean<AnyDoc[]>(),
    Branch.find({ businessId: b }, { name: 1 }).lean<AnyDoc[]>(),
    OvertimeSetting.find({ businessId: b }, { name: 1 }).lean<AnyDoc[]>(),
    SalaryStructure.find({ businessId: b }, { name: 1 }).lean<AnyDoc[]>(),
    Shift.find({ businessId: b }).lean<AnyDoc[]>(),
    LeaveType.find({ businessId: b }, { code: 1, name: 1 }).lean<AnyDoc[]>(),
    used.has("claim") ? PayrollRun.find({ businessId: b }, { runNumber: 1 }).lean<AnyDoc[]>() : Promise.resolve([] as AnyDoc[]),
  ]);
  const names = new Map<string, string>();
  await Promise.all([
    namesOf(names, "dept", depts, (r) => r.name),
    namesOf(names, "desig", desigs, (r) => r.name),
    namesOf(names, "grade", grades, (r) => r.name),
    namesOf(names, "calendar", calendars, (r) => r.name),
    namesOf(names, "branch", branches, (r) => r.name),
    namesOf(names, "ot", ots, (r) => r.name),
    namesOf(names, "structure", structures, (r) => r.name),
    namesOf(names, "leaveType", leaveTypes, (r) => `${r.name}`),
    namesOf(names, "run", runs, (r) => r.runNumber),
  ]);
  const lookups: Lookups = {
    today: env.today,
    names,
    shifts: new Map(shifts.map((s) => [String(s._id), s])),
    departments: new Map(depts.map((d) => [String(d._id), d])),
    employees: new Map(emps.map((e) => [String(e._id), { code: e.employeeCode, name: e.name }])),
    contractors: new Map(),
    leaveYear: (env.period.to ?? env.today).getUTCFullYear(),
  };

  // Who the user may see (branch) and who passes the employee-only filters.
  const byId = new Map(emps.map((e) => [String(e._id), e]));
  const inScope = (e: AnyDoc | undefined) => Boolean(e) && (!env.branches || env.branches.has(idOf(e!.branchId))) && keep({ emp: e }, lookups);
  const scoped = emps.filter((e) => inScope(e));
  const scopedIds = new Set(scoped.map((e) => String(e._id)));
  const scopedObjIds = scoped.map((e) => e._id as Types.ObjectId);
  const live = (empId: unknown) => scopedIds.has(idOf(empId));

  let rows: RowCtx[] = [];

  if (grain.kind === "base") {
    rows = scoped.filter((e) => !e.deletedAt && (env.includeExited || working(e, env.today))).map((e) => ({ emp: e }));
  } else if (grain.kind === "month") {
    const months = periodMonths(env.period, "This report");
    const keys = new Map<string, RowCtx>();
    for (const m of months) {
      const { start, end } = monthRange(m.year, m.month);
      for (const e of scoped) if (employedIn(e, start, end)) keys.set(`${e._id}:${monthKey(m)}`, { emp: e, month: m });
    }
    // Anyone paid in a month shows in it, even if they have left since.
    if (used.has("payslip") || used.has("variable")) {
      const monthOr = months.map((m) => ({ year: m.year, month: m.month }));
      const [slips, vars] = await Promise.all([
        used.has("payslip") ? Payslip.find({ businessId: b, employeeId: { $in: scopedObjIds }, $or: monthOr, status: { $ne: "CANCELLED" } }, { employeeId: 1, year: 1, month: 1 }).lean<AnyDoc[]>() : [],
        used.has("variable") ? PayrollVariable.find({ businessId: b, employeeId: { $in: scopedObjIds }, $or: monthOr }, { employeeId: 1, year: 1, month: 1 }).lean<AnyDoc[]>() : [],
      ]);
      for (const s of [...slips, ...vars]) {
        const m = { year: s.year, month: s.month };
        const k = `${s.employeeId}:${monthKey(m)}`;
        if (!keys.has(k) && byId.has(String(s.employeeId))) keys.set(k, { emp: byId.get(String(s.employeeId)), month: m });
      }
    }
    rows = [...keys.values()];
  } else {
    rows = await employeeRecords(env, grain.source, scopedObjIds, live, byId);
  }
  guard(rows.length);

  await attachEmployeeSources(env, used, rows, lookups);
  return { rows, lookups };
}

async function employeeRecords(env: Env, source: string, ids: Types.ObjectId[], live: (id: unknown) => boolean, byId: Map<string, AnyDoc>): Promise<RowCtx[]> {
  const b = env.businessId;
  const p = env.period;
  const withEmp = (docs: AnyDoc[], key: string, date: (d: AnyDoc) => unknown): RowCtx[] =>
    docs.filter((d) => live(d.employeeId)).map((d) => ({ emp: byId.get(String(d.employeeId)) ?? null, month: ymOf(date(d)), [key]: d }));

  switch (source) {
    case "attDay": {
      if (!p.from) throw AppError.badRequest("Daily attendance needs a period: choose one instead of \"All dates\".", "PERIOD_REQUIRED");
      const count = await Attendance.countDocuments({ businessId: b, employeeId: { $in: ids }, ...dateRange(p, "date") });
      guard(count);
      const docs = await Attendance.find({ businessId: b, employeeId: { $in: ids }, ...dateRange(p, "date") }).lean<AnyDoc[]>();
      return withEmp(docs, "att", (d) => d.date);
    }
    case "leaveApp": {
      const overlap = p.from && p.to ? { fromDate: { $lte: p.to }, toDate: { $gte: p.from } } : {};
      const docs = await LeaveApplication.find({ businessId: b, employeeId: { $in: ids }, ...overlap }).lean<AnyDoc[]>();
      return withEmp(docs, "leave", (d) => d.fromDate);
    }
    case "loan": {
      const docs = await EmployeeLoan.find({ businessId: b, employeeId: { $in: ids }, ...dateRange(p, "issueDate") }).lean<AnyDoc[]>();
      return withEmp(docs, "loan", (d) => d.issueDate);
    }
    case "repay": {
      const loans = await EmployeeLoan.find({ businessId: b, employeeId: { $in: ids }, "repayments.0": { $exists: true } }).lean<AnyDoc[]>();
      const [lo, hi] = p.months ? [ymNum(p.months[0]), ymNum(p.months[p.months.length - 1])] : [-Infinity, Infinity];
      const out: RowCtx[] = [];
      for (const loan of loans) {
        if (!live(loan.employeeId)) continue;
        for (const r of (loan.repayments ?? []) as AnyDoc[]) {
          const month = r.year && r.month ? { year: Number(r.year), month: Number(r.month) } : ymOf(r.at);
          if (p.from && p.to) {
            if (month && (ymNum(month) < lo || ymNum(month) > hi)) continue;
            if (!month && r.at && (new Date(r.at) < p.from || new Date(r.at) > p.to)) continue;
          }
          const via = r.payrollRunId ? "Payroll" : r.fnfSettlementId ? "F&F settlement" : (r.claimIds ?? []).length > 0 ? "Claims set off" : "Manual";
          const repay: RepaymentRec = { loan, month, at: r.at ?? null, amount: r.amount, note: r.note ?? "", via };
          out.push({ emp: byId.get(String(loan.employeeId)) ?? null, month, loan, repay });
        }
      }
      return out;
    }
    case "claim": {
      const docs = await ExpenseClaim.find({ businessId: b, employeeId: { $in: ids }, ...dateRange(p, "claimDate") }, { "attachment.data": 0 }).lean<AnyDoc[]>();
      return withEmp(docs, "claim", (d) => d.claimDate);
    }
    case "alloc": {
      const overlap = p.from && p.to ? { allocatedOn: { $lte: p.to }, $or: [{ returnedOn: null }, { returnedOn: { $gte: p.from } }] } : {};
      const docs = await AssetAllocation.find({ businessId: b, employeeId: { $in: ids }, ...overlap }).lean<AnyDoc[]>();
      const assets = await HrAsset.find({ businessId: b, _id: { $in: docs.map((d) => d.assetId) } }).lean<AnyDoc[]>();
      const byAsset = new Map(assets.map((a) => [String(a._id), a]));
      for (const d of docs) d.asset = byAsset.get(String(d.assetId)) ?? null;
      return withEmp(docs, "alloc", (d) => d.allocatedOn);
    }
    case "asset": {
      const docs = await HrAsset.find({ businessId: b, deletedAt: null }).lean<AnyDoc[]>();
      // Unassigned assets stay; assets held by someone the user can't see are left out.
      return docs.filter((a) => !a.employeeId || live(a.employeeId)).map((a) => ({ emp: a.employeeId ? byId.get(String(a.employeeId)) ?? null : null, month: null, asset: a }));
    }
    case "holiday": {
      const docs = await Holiday.find({ businessId: b, deletedAt: null, ...dateRange(p, "date") }).sort({ date: 1 }).lean<AnyDoc[]>();
      return docs.map((h) => ({ month: ymOf(h.date), holiday: h }));
    }
    default:
      throw AppError.badRequest("Unknown record list", "BAD_SOURCE");
  }
}

async function attachEmployeeSources(env: Env, used: Set<string>, rows: RowCtx[], L: Lookups) {
  const b = env.businessId;
  const withEmp = rows.filter((r) => r.emp);
  const empIds = [...new Set(withEmp.map((r) => String(r.emp._id)))].map((id) => new Types.ObjectId(id));
  const monthsUsed = new Map<string, YM>();
  for (const r of withEmp) if (r.month) monthsUsed.set(monthKey(r.month), r.month);
  const monthOr = [...monthsUsed.values()].map((m) => ({ year: m.year, month: m.month }));
  const key = (r: RowCtx) => (r.emp && r.month ? `${r.emp._id}:${monthKey(r.month)}` : "");

  if (used.has("attMonth") && monthOr.length > 0) {
    const out = new Map<string, AttMonthRec>();
    const rules = await monthRules(b);
    for (const m of monthsUsed.values()) {
      const { start, end } = monthRange(m.year, m.month);
      const emps = [...new Map(withEmp.filter((r) => r.month && monthKey(r.month) === monthKey(m)).map((r) => [String(r.emp._id), r.emp])).values()];
      if (emps.length === 0) continue;
      const days = eachDay(start, end);
      const [cal, records, penalties, lead] = await Promise.all([
        loadCalendar(b, countingStart(start, rules), end),
        Attendance.find({ businessId: b, employeeId: { $in: emps.map((e) => e._id) }, date: { $gte: start, $lte: end } }).lean<AnyDoc[]>(),
        monthPenalties(b, emps, m.year, m.month),
        leadAttendance(b, emps.map((e) => e._id), start, rules),
      ]);
      const byEmp = new Map<string, Map<string, AnyDoc>>();
      for (const rec of records) {
        const k = String(rec.employeeId);
        if (!byEmp.has(k)) byEmp.set(k, new Map());
        byEmp.get(k)!.set(dayKey(toDay(rec.date)), rec);
      }
      for (const e of emps) {
        const recs = byEmp.get(String(e._id)) ?? new Map<string, AnyDoc>();
        const { summary } = summarizeMonth(e, cal, days, withLead(lead, e._id, recs), penalties.get(String(e._id))?.lopDays ?? 0, rules);
        const t = { workedMinutes: 0, lateMinutes: 0, earlyDays: 0, earlyMinutes: 0, overtimeMinutes: 0 };
        for (const rec of recs.values()) {
          t.workedMinutes += Number(rec.workedMinutes ?? 0);
          t.lateMinutes += Number(rec.lateMinutes ?? 0);
          t.overtimeMinutes += Number(rec.overtimeMinutes ?? 0);
          if (Number(rec.earlyMinutes ?? 0) > 0) {
            t.earlyDays += 1;
            t.earlyMinutes += Number(rec.earlyMinutes);
          }
        }
        out.set(`${e._id}:${monthKey(m)}`, { summary, daysInMonth: days.length, ...t });
      }
    }
    for (const r of rows) r.attMonth = out.get(key(r)) ?? null;
  }

  if (used.has("payslip") && monthOr.length > 0) {
    const slips = await Payslip.find({ businessId: b, employeeId: { $in: empIds }, $or: monthOr, status: { $ne: "CANCELLED" } }).lean<AnyDoc[]>();
    const runs = await PayrollRun.find({ businessId: b, _id: { $in: [...new Set(slips.map((s) => String(s.payrollRunId)))] } }).lean<AnyDoc[]>();
    const liveRuns = new Map(runs.filter((r) => r.status !== "CANCELLED").map((r) => [String(r._id), r]));
    const out = new Map<string, AnyDoc>();
    for (const s of slips) {
      const run = liveRuns.get(String(s.payrollRunId));
      if (!run) continue;
      out.set(`${s.employeeId}:${monthKey({ year: s.year, month: s.month })}`, { ...s, run, lines: payslipLines(s) });
    }
    for (const r of rows) r.payslip = out.get(key(r)) ?? null;
  }

  if (used.has("variable") && monthOr.length > 0) {
    const [vars, comps] = await Promise.all([
      PayrollVariable.find({ businessId: b, employeeId: { $in: empIds }, $or: monthOr }).lean<AnyDoc[]>(),
      PayComponent.find({ businessId: b }, { code: 1 }).lean<AnyDoc[]>(),
    ]);
    const codeOf = new Map(comps.map((c) => [String(c._id), String(c.code)]));
    const out = new Map<string, Map<string, Decimal>>();
    for (const v of vars) {
      const k = `${v.employeeId}:${monthKey({ year: v.year, month: v.month })}`;
      const c = codeOf.get(String(v.componentId));
      if (!c) continue;
      const m = out.get(k) ?? new Map<string, Decimal>();
      m.set(c, (m.get(c) ?? new Decimal(0)).plus(dec(v.amount)));
      out.set(k, m);
    }
    for (const r of rows) r.variables = r.emp && r.month ? out.get(key(r)) ?? new Map() : null;
  }

  if (used.has("leaveBal") && empIds.length > 0) {
    const bal = await balancesFor(b, empIds, L.leaveYear);
    const out = new Map<string, Map<string, LeaveBalance>>();
    for (const [id, list] of bal) out.set(id, new Map(list.map((x) => [x.leaveTypeId, x])));
    for (const r of rows) r.leaveBal = r.emp ? out.get(String(r.emp._id)) ?? new Map() : null;
  }

  if (used.has("loanTot") && empIds.length > 0) {
    const loans = await EmployeeLoan.find({ businessId: b, employeeId: { $in: empIds }, status: "ACTIVE" }, { employeeId: 1, amount: 1, repaidAmount: 1 }).lean<AnyDoc[]>();
    const out = new Map<string, { count: number; issued: Decimal; outstanding: Decimal }>();
    for (const l of loans) {
      const t = out.get(String(l.employeeId)) ?? { count: 0, issued: new Decimal(0), outstanding: new Decimal(0) };
      t.count += 1;
      t.issued = t.issued.plus(dec(l.amount));
      t.outstanding = t.outstanding.plus(Decimal.max(dec(l.amount).minus(dec(l.repaidAmount)), 0));
      out.set(String(l.employeeId), t);
    }
    for (const r of rows) r.loanTot = r.emp ? out.get(String(r.emp._id)) ?? { count: 0, issued: new Decimal(0), outstanding: new Decimal(0) } : null;
  }

  if (used.has("assetsHeld") && empIds.length > 0) {
    const allocs = await AssetAllocation.find({ businessId: b, employeeId: { $in: empIds }, status: "ALLOCATED" }, { employeeId: 1, assetId: 1 }).lean<AnyDoc[]>();
    const assets = await HrAsset.find({ businessId: b, _id: { $in: allocs.map((a) => a.assetId) } }, { value: 1 }).lean<AnyDoc[]>();
    const valueOf = new Map(assets.map((a) => [String(a._id), dec(a.value)]));
    const out = new Map<string, { count: number; value: Decimal }>();
    for (const a of allocs) {
      const t = out.get(String(a.employeeId)) ?? { count: 0, value: new Decimal(0) };
      t.count += 1;
      t.value = t.value.plus(valueOf.get(String(a.assetId)) ?? 0);
      out.set(String(a.employeeId), t);
    }
    for (const r of rows) r.assetsHeld = r.emp ? out.get(String(r.emp._id)) ?? { count: 0, value: new Decimal(0) } : null;
  }
}

/* ------------------------------------------------------------------ */
/* Contractor reports                                                  */
/* ------------------------------------------------------------------ */

export async function contractorRows(
  env: Env,
  used: Set<string>,
  grain: Grain,
  keepContractor: (r: RowCtx, L: Lookups) => boolean,
  keepWorker: (r: RowCtx, L: Lookups) => boolean
): Promise<{ rows: RowCtx[]; lookups: Lookups }> {
  const b = env.businessId;
  const [contractors, workers, shifts, depts, branches, matrices] = await Promise.all([
    Contractor.find({ businessId: b }).lean<AnyDoc[]>(),
    ContractWorker.find({ businessId: b }).lean<AnyDoc[]>(),
    Shift.find({ businessId: b }).lean<AnyDoc[]>(),
    HrDepartment.find({ businessId: b }, { code: 1, name: 1, costCenter: 1 }).lean<AnyDoc[]>(),
    Branch.find({ businessId: b }, { name: 1 }).lean<AnyDoc[]>(),
    LabourIncentiveMatrix.find({ businessId: b }, { name: 1 }).lean<AnyDoc[]>(),
  ]);
  const supervisors = await Employee.find({ businessId: b, _id: { $in: contractors.map((c) => c.supervisorEmployeeId).filter(Boolean) } }, { employeeCode: 1, name: 1 }).lean<AnyDoc[]>();
  const names = new Map<string, string>();
  await Promise.all([namesOf(names, "dept", depts, (r) => r.name), namesOf(names, "branch", branches, (r) => r.name), namesOf(names, "matrix", matrices, (r) => r.name)]);

  // Current workers per contractor, for "Workers (now)".
  const workerCount = new Map<string, number>();
  for (const w of workers) if (!w.deletedAt && w.status === "ACTIVE") for (const c of (w.contractorIds ?? []) as unknown[]) workerCount.set(String(c), (workerCount.get(String(c)) ?? 0) + 1);
  for (const c of contractors) c._workerCount = workerCount.get(String(c._id)) ?? 0;

  const lookups: Lookups = {
    today: env.today,
    names,
    shifts: new Map(shifts.map((s) => [String(s._id), s])),
    departments: new Map(depts.map((d) => [String(d._id), d])),
    employees: new Map(supervisors.map((e) => [String(e._id), { code: e.employeeCode, name: e.name }])),
    contractors: new Map(contractors.map((c) => [String(c._id), c])),
    leaveYear: (env.period.to ?? env.today).getUTCFullYear(),
  };

  const cById = lookups.contractors;
  const wById = new Map(workers.map((w) => [String(w._id), w]));
  const cOk = new Set(contractors.filter((c) => (!env.branches || env.branches.has(idOf(c.branchId))) && keepContractor({ contractor: c }, lookups)).map((c) => String(c._id)));
  const wOk = new Set(workers.filter((w) => keepWorker({ worker: w }, lookups)).map((w) => String(w._id)));
  const activeC = (c: AnyDoc) => !c.deletedAt && (env.includeExited || c.status === "ACTIVE");
  const activeW = (w: AnyDoc) => !w.deletedAt && (env.includeExited || (w.status === "ACTIVE" && (!w.dateOfExit || toDay(w.dateOfExit) >= env.today)));
  // A branch-limited user sees a worker through a contractor of their branches.
  const workerVisible = (w: AnyDoc) => !env.branches || ((w.contractorIds ?? []) as unknown[]).some((id) => cOk.has(String(id)));

  const dims = grain.kind === "record" ? [] : grain.dims;
  let rows: RowCtx[] = [];

  if (grain.kind === "base" && dims.length === 1 && dims[0] === "C") {
    rows = contractors.filter((c) => cOk.has(String(c._id)) && activeC(c)).map((c) => ({ contractor: c }));
  } else if (grain.kind === "base" && dims.length === 1 && dims[0] === "W") {
    rows = workers.filter((w) => wOk.has(String(w._id)) && activeW(w) && workerVisible(w)).map((w) => ({ worker: w }));
  } else if (grain.kind === "base") {
    for (const w of workers) {
      if (!wOk.has(String(w._id)) || !activeW(w)) continue;
      const ids = ((w.contractorIds ?? []) as unknown[]).map(String).filter((id) => cById.has(id) && !cById.get(id)!.deletedAt);
      const mine = ids.filter((id) => cOk.has(id) && activeC(cById.get(id)!));
      if (mine.length > 0) for (const id of mine) rows.push({ worker: w, contractor: cById.get(id) });
      else if (ids.length === 0 && !env.branches) rows.push({ worker: w, contractor: null });
    }
  } else if (grain.kind === "month") {
    const months = periodMonths(env.period, "This report");
    const keys = new Map<string, RowCtx>();
    const add = (wId: string, cId: string, m: YM) => {
      if (!cOk.has(cId) || !wOk.has(wId) || !wById.has(wId) || !cById.has(cId)) return null;
      const k = `${wId}:${cId}:${monthKey(m)}`;
      if (!keys.has(k)) keys.set(k, { worker: wById.get(wId), contractor: cById.get(cId), month: m });
      return keys.get(k)!;
    };
    for (const m of months) {
      const report = await overtimeReport(env.ctx, m.year, m.month);
      for (const o of report.rows as OvertimeRow[]) {
        const row = add(o.workerId, o.contractorId, m);
        if (row) row.labour = o;
      }
    }
    if (used.has("slip")) {
      const runs = await LabourPayrollRun.find({ businessId: b, status: { $ne: "CANCELLED" }, $or: months.map((m) => ({ year: m.year, month: m.month })) }).lean<AnyDoc[]>();
      const slips = await LabourWageSlip.find({ businessId: b, runId: { $in: runs.map((r) => r._id) } }).lean<AnyDoc[]>();
      const runById = new Map(runs.map((r) => [String(r._id), r]));
      for (const s of slips) {
        const run = runById.get(String(s.runId));
        if (!run) continue;
        const row = add(String(s.workerId), String(run.contractorId), { year: run.year, month: run.month });
        if (row) row.slip = { ...s, run };
      }
    }
    rows = [...keys.values()];
    for (const r of rows) {
      if (r.labour === undefined) r.labour = null;
      if (r.slip === undefined) r.slip = null;
    }
  } else if (grain.source === "cAtt") {
    const p = env.period;
    if (!p.from) throw AppError.badRequest("Labour attendance needs a period: choose one instead of \"All dates\".", "PERIOD_REQUIRED");
    const match = { businessId: b, contractorId: { $in: [...cOk].map((id) => new Types.ObjectId(id)) }, ...dateRange(p, "date") };
    guard(await ContractAttendance.countDocuments(match));
    const docs = await ContractAttendance.find(match).lean<AnyDoc[]>();
    rows = docs.filter((d) => wOk.has(String(d.workerId))).map((d) => ({ worker: wById.get(String(d.workerId)) ?? null, contractor: cById.get(String(d.contractorId)) ?? null, month: ymOf(d.date), cAtt: d }));
  } else if (grain.source === "lInc") {
    const p = env.period;
    const months = p.months ? { $or: p.months.map((m) => ({ payYear: m.year, payMonth: m.month })) } : {};
    const docs = await LabourIncentive.find({ businessId: b, contractorId: { $in: [...cOk].map((id) => new Types.ObjectId(id)) }, ...months }).lean<AnyDoc[]>();
    rows = docs.filter((d) => wOk.has(String(d.workerId))).map((d) => ({ worker: wById.get(String(d.workerId)) ?? null, contractor: cById.get(String(d.contractorId)) ?? null, month: { year: d.payYear, month: d.payMonth }, lInc: d }));
  } else {
    throw AppError.badRequest("Unknown record list", "BAD_SOURCE");
  }
  guard(rows.length);

  // Monthly wages and slips next to record rows (by the record's month).
  if (grain.kind === "record" && (used.has("labour") || used.has("slip"))) {
    const months = new Map<string, YM>();
    for (const r of rows) if (r.month) months.set(monthKey(r.month), r.month);
    const labour = new Map<string, OvertimeRow>();
    const slips = new Map<string, AnyDoc>();
    for (const m of months.values()) {
      if (used.has("labour")) for (const o of (await overtimeReport(env.ctx, m.year, m.month)).rows as OvertimeRow[]) labour.set(`${o.workerId}:${o.contractorId}:${monthKey(m)}`, o);
    }
    if (used.has("slip") && months.size > 0) {
      const runs = await LabourPayrollRun.find({ businessId: b, status: { $ne: "CANCELLED" }, $or: [...months.values()].map((m) => ({ year: m.year, month: m.month })) }).lean<AnyDoc[]>();
      const runById = new Map(runs.map((r) => [String(r._id), r]));
      for (const s of await LabourWageSlip.find({ businessId: b, runId: { $in: runs.map((r) => r._id) } }).lean<AnyDoc[]>()) {
        const run = runById.get(String(s.runId));
        if (run) slips.set(`${s.workerId}:${run.contractorId}:${monthKey({ year: run.year, month: run.month })}`, { ...s, run });
      }
    }
    for (const r of rows) {
      const k = r.worker && r.contractor && r.month ? `${r.worker._id}:${r.contractor._id}:${monthKey(r.month)}` : "";
      r.labour = labour.get(k) ?? null;
      r.slip = slips.get(k) ?? null;
    }
  }

  return { rows, lookups };
}
