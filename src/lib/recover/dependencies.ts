import type { Model, Types } from "mongoose";
import Decimal from "decimal.js";
import { AppError } from "@/lib/errors/AppError";
import { Account } from "@/models/Account";
import { Voucher } from "@/models/Voucher";
import { Expense } from "@/models/Expense";
import { BankAccount } from "@/models/setupMasters";
import { StockBalance } from "@/models/inventory";
import { PosRegister } from "@/models/pos";
import { Category } from "@/models/Category";
import { Item } from "@/models/Item";
import { Warehouse } from "@/models/Warehouse";
import { Business } from "@/models/Business";
import { SalesInvoice, SalesOrder } from "@/models/salesDocuments";
import { PurchaseInvoice, PurchaseOrder } from "@/models/purchaseDocuments";
import { Contractor, ContractWorker, ContractAttendance, LabourIncentive, LabourPayrollRun } from "@/models/contractLabour";
import {
  Attendance,
  AttendanceRequest,
  Candidate,
  Employee,
  GradeLeaveGroup,
  Holiday,
  JobOpening,
  Shift,
  EmployeeLoan,
  ExpenseClaim,
  FnfSettlement,
  HrAsset,
  LeaveAllocation,
  OtLeaveCredit,
  OtDayMatrix,
  LeaveApplication,
  LeaveGroup,
  PayrollArrear,
  PayrollRun,
  PayrollVariable,
  Payslip,
  WORKING_STATUSES,
} from "@/models/hr";
import { salaryHeadUsage } from "@/lib/hr/salaryHeads";
import { rotationsUsingShift } from "@/lib/hr/shiftRotation";
import { rosterDaysUsingShift } from "@/lib/hr/shiftRoster";

/*
 * What is linked to a record, and so stops it being deleted.
 *
 * One entry per resource key. A resource with no entry here deletes exactly as
 * it did before. The check runs inside deleteResourceRecord, so it covers the
 * list screen, the form, bulk delete and a delete released by an approval.
 * Delete is a soft delete, so what is refused here is the case where hiding the
 * record would leave money, stock or open work behind.
 */

export interface Blocker {
  /** Reads after the count, e.g. "open loan(s) or advance(s)". */
  label: string;
  /** 0 = a statement about the record itself ("is a system account"). */
  count: number;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Doc = any;

/** Records that go or change along with the one being deleted. */
export interface Linked {
  /** Reads after the count, e.g. "worker(s) who work only under this contractor". */
  label: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  model: Model<any>;
  ids: Types.ObjectId[];
  names: string[];
}

export interface Impact {
  /** Reasons the delete is refused. */
  blockers: Blocker[];
  /** Soft-deleted together with the record, and restored with it. `optional` ones only when asked for. */
  cascade: (Linked & { optional?: boolean })[];
  /** Kept, with the deleted record's id removed from `field`; restoring puts it back. */
  detach: (Linked & { field: string })[];
}

interface DeleteRule {
  check: (businessId: Types.ObjectId, doc: Doc, opts: { cascade?: boolean }) => Promise<Blocker[] | Impact>;
  /** What the user can do instead. */
  advice: string;
}

/** Keeps only what was found. */
const found = (list: Blocker[]) => list.filter((b) => b.count > 0);

const nonZero = (v: unknown) => !new Decimal(v === null || v === undefined || v === "" ? "0" : String(v)).isZero();

const account: DeleteRule = {
  advice: "Mark it inactive instead if it should no longer be used.",
  check: async (businessId, doc) => {
    const id = doc._id;
    const [vouchers, expenses, children, banks] = await Promise.all([
      Voucher.countDocuments({ businessId, "lines.accountId": id }),
      Expense.countDocuments({ businessId, $or: [{ expenseAccountId: id }, { paidFromAccountId: id }] }),
      Account.countDocuments({ businessId, parentId: id, deletedAt: null }),
      BankAccount.countDocuments({ businessId, ledgerAccountId: id, deletedAt: null }),
    ]);
    const blockers = found([
      { label: "voucher(s) posted to it", count: vouchers },
      { label: "expense(s) using it", count: expenses },
      { label: "account(s) under it", count: children },
      { label: "bank account(s) linked to it", count: banks },
    ]);
    if (doc.systemRole) blockers.unshift({ label: "it is a system account that automatic postings use", count: 0 });
    if (nonZero(doc.openingBalance)) blockers.push({ label: "it has an opening balance", count: 0 });
    return blockers;
  },
};

const payComponent: DeleteRule = {
  advice: "Clear it from Variable Pay for months not yet paid, or mark the component inactive.",
  check: async (businessId, doc) => {
    const rows = await PayrollVariable.find({ businessId, componentId: doc._id }, { year: 1, month: 1, employeeId: 1 }).lean<Doc[]>();
    if (rows.length === 0) return [];
    // Amounts whose payroll is approved or paid are already in the payslips: the employee's own payslip
    // (payroll may be approved department by department), or a month closed by a run for all departments.
    const [closedSlips, closedRuns] = await Promise.all([
      Payslip.find({ businessId, status: { $in: ["APPROVED", "PAID"] }, employeeId: { $in: rows.map((r) => r.employeeId) } }, { employeeId: 1, year: 1, month: 1 }).lean<Doc[]>(),
      PayrollRun.find({ businessId, status: { $in: ["APPROVED", "PAID"] } }, { year: 1, month: 1, departmentIds: 1 }).lean<Doc[]>(),
    ]);
    const done = new Set(closedSlips.map((r) => `${r.employeeId}:${r.year}-${r.month}`));
    const wholeMonths = new Set(closedRuns.filter((r) => ((r.departmentIds as unknown[] | undefined) ?? []).length === 0).map((r) => `${r.year}-${r.month}`));
    const open = rows.filter((r) => !done.has(`${r.employeeId}:${r.year}-${r.month}`) && !wholeMonths.has(`${r.year}-${r.month}`));
    return found([{ label: "variable pay amount(s) in months not yet approved", count: open.length }]);
  },
};

const leaveType: DeleteRule = {
  advice: "Mark it inactive instead, so it is no longer offered but its history and balances stay.",
  check: async (businessId, doc) => {
    const id = doc._id;
    const [applications, allocations, groups, otCredits, otMatrices] = await Promise.all([
      LeaveApplication.countDocuments({ businessId, leaveTypeId: id, status: { $in: ["PENDING", "APPROVED"] } }),
      LeaveAllocation.countDocuments({ businessId, leaveTypeId: id }),
      LeaveGroup.countDocuments({ businessId, "leaveTypes.leaveTypeId": id, deletedAt: null }),
      OtLeaveCredit.countDocuments({ businessId, leaveTypeId: id, days: { $gt: 0 } }),
      OtDayMatrix.countDocuments({ businessId, leaveTypeId: id, deletedAt: null }),
    ]);
    return found([
      { label: "pending or approved leave request(s)", count: applications },
      { label: "leave balance record(s)", count: allocations },
      { label: "leave group(s) including it", count: groups },
      { label: "month(s) of OT days credited to it", count: otCredits },
      { label: "OT day matrix(es) crediting to it", count: otMatrices },
    ]);
  },
};

const employee: DeleteRule = {
  advice: "For someone leaving, set their exit on the employee record and do Full & Final settlement instead of deleting.",
  check: async (businessId, doc) => {
    const employeeId = doc._id;
    const [payslips, attendance, loans, claims, arrears, fnf, assets, reports, leaves, corrections] = await Promise.all([
      Payslip.countDocuments({ businessId, employeeId }),
      Attendance.countDocuments({ businessId, employeeId }),
      EmployeeLoan.countDocuments({ businessId, employeeId, status: { $in: ["REQUESTED", "ACTIVE"] } }),
      ExpenseClaim.countDocuments({ businessId, employeeId, status: { $in: ["PENDING", "APPROVED"] } }),
      PayrollArrear.countDocuments({ businessId, employeeId, status: "PENDING" }),
      FnfSettlement.countDocuments({ businessId, employeeId, status: { $in: ["DRAFT", "APPROVED"] } }),
      HrAsset.countDocuments({ businessId, employeeId, deletedAt: null, returnedDate: null }),
      Employee.countDocuments({ businessId, reportingManagerId: employeeId, deletedAt: null, employmentStatus: { $in: WORKING_STATUSES } }),
      LeaveApplication.countDocuments({ businessId, employeeId, status: "PENDING" }),
      AttendanceRequest.countDocuments({ businessId, employeeId, status: "PENDING" }),
    ]);
    return found([
      { label: "payslip(s)", count: payslips },
      { label: "day(s) of attendance", count: attendance },
      { label: "open loan(s) or advance(s)", count: loans },
      { label: "unpaid claim(s)", count: claims },
      { label: "unpaid arrear(s)", count: arrears },
      { label: "unfinished full & final settlement(s)", count: fnf },
      { label: "company asset(s) not returned", count: assets },
      { label: "employee(s) reporting to them", count: reports },
      { label: "pending leave request(s)", count: leaves },
      { label: "pending attendance correction(s)", count: corrections },
    ]);
  },
};

const item: DeleteRule = {
  advice: "Move or adjust the stock to zero first, or mark the item inactive.",
  check: async (businessId, doc) =>
    found([{ label: "stock balance(s) not at zero", count: await StockBalance.countDocuments({ businessId, itemId: doc._id, quantity: { $ne: 0 } }) }]),
};

const warehouse: DeleteRule = {
  advice: "Transfer the stock out and close any open POS register first, or mark the warehouse inactive.",
  check: async (businessId, doc) => {
    const [stock, registers] = await Promise.all([
      StockBalance.countDocuments({ businessId, warehouseId: doc._id, quantity: { $ne: 0 } }),
      PosRegister.countDocuments({ businessId, warehouseId: doc._id, status: "OPEN" }),
    ]);
    return found([
      { label: "item stock balance(s) not at zero", count: stock },
      { label: "open POS register(s)", count: registers },
    ]);
  },
};

/* ------------------------------------------------------------------ */
/* Contract labour                                                     */
/* ------------------------------------------------------------------ */

const monthKey = (contractorId: unknown, year: number, month: number) => `${String(contractorId)}-${year}-${month}`;

/** Attendance and incentive rows whose month's wages have not been paid. */
async function unpaidLabour(businessId: Types.ObjectId, filter: Record<string, unknown>): Promise<Blocker[]> {
  const [days, incentives, paid, openRuns] = await Promise.all([
    ContractAttendance.find({ businessId, ...filter }, { contractorId: 1, date: 1 }).lean<Doc[]>(),
    LabourIncentive.find({ businessId, ...filter }, { contractorId: 1, payYear: 1, payMonth: 1 }).lean<Doc[]>(),
    LabourPayrollRun.find({ businessId, status: "PAID" }, { contractorId: 1, year: 1, month: 1 }).lean<Doc[]>(),
    filter.contractorId ? LabourPayrollRun.countDocuments({ businessId, contractorId: filter.contractorId, status: { $in: ["DRAFT", "APPROVED"] } }) : Promise.resolve(0),
  ]);
  const done = new Set(paid.map((r) => monthKey(r.contractorId, r.year, r.month)));
  return found([
    { label: "wage run(s) not yet paid", count: openRuns },
    { label: "attendance day(s) in months whose wages are not paid", count: days.filter((d) => !done.has(monthKey(d.contractorId, d.date.getUTCFullYear(), d.date.getUTCMonth() + 1))).length },
    { label: "incentive amount(s) not yet paid", count: incentives.filter((i) => !done.has(monthKey(i.contractorId, i.payYear, i.payMonth))).length },
  ]);
}

const contractWorker: DeleteRule = {
  advice: "Pay the pending wages first, or mark the worker inactive.",
  check: async (businessId, doc) => unpaidLabour(businessId, { workerId: doc._id }),
};

const contractor: DeleteRule = {
  advice: "Pay the pending wages and move sub-contractors first; remove workers from this contractor, or choose to delete them too.",
  check: async (businessId, doc, opts) => {
    const id = doc._id;
    const [subs, workers, live, money] = await Promise.all([
      Contractor.countDocuments({ businessId, parentContractorId: id, deletedAt: null }),
      ContractWorker.find({ businessId, contractorIds: id, deletedAt: null }, { name: 1, workerCode: 1, contractorIds: 1 }).lean<Doc[]>(),
      Contractor.find({ businessId, deletedAt: null }, { _id: 1 }).lean<Doc[]>(),
      unpaidLabour(businessId, { contractorId: id }),
    ]);
    const alive = new Set(live.map((c) => String(c._id)).filter((c) => c !== String(id)));
    const hasOther = (w: Doc) => (w.contractorIds ?? []).some((c: unknown) => alive.has(String(c)));
    const only = workers.filter((w) => !hasOther(w));
    const shared = workers.filter(hasOther);
    const linked = (list: Doc[]) => ({ ids: list.map((w) => w._id), names: list.map((w) => `${w.workerCode ?? ""} ${w.name ?? ""}`.trim()) });

    const blockers = found([{ label: "sub-contractor(s) working under it", count: subs }, ...money]);
    if (only.length > 0 && !opts.cascade) blockers.push({ label: "worker(s) who work only under this contractor", count: only.length });
    // Workers going with the contractor must be free to go themselves.
    if (only.length > 0 && opts.cascade) {
      const theirs = await unpaidLabour(businessId, { workerId: { $in: only.map((w) => w._id) } });
      blockers.push(...theirs.map((b) => ({ ...b, label: `${b.label} for those workers` })));
    }
    return {
      blockers,
      cascade: only.length ? [{ label: "worker(s) who work only under this contractor", model: ContractWorker, optional: true, ...linked(only) }] : [],
      detach: shared.length ? [{ label: "worker(s) who also work for other contractors", model: ContractWorker, field: "contractorIds", ...linked(shared) }] : [],
    };
  },
};

/* ------------------------------------------------------------------ */
/* HR masters                                                          */
/* ------------------------------------------------------------------ */

const staffUsing = (businessId: Types.ObjectId, field: string, id: unknown) => Employee.countDocuments({ businessId, [field]: id, deletedAt: null });

/** A rule that only counts the live employees pointing at the record. */
const usedByEmployees = (field: string): DeleteRule => ({
  advice: "Move those employees to another one first, or mark it inactive.",
  check: async (businessId, doc) => found([{ label: "employee(s) using it", count: await staffUsing(businessId, field, doc._id) }]),
});

/** A salary structure: employees are paid by it and contractors' wages are split by it. */
const salaryStructure: DeleteRule = {
  advice: "Move those employees and contractors to another structure first, or mark it inactive.",
  check: async (businessId, doc) => {
    const [employees, contractors] = await Promise.all([
      staffUsing(businessId, "salaryStructureId", doc._id),
      Contractor.countDocuments({ businessId, salaryStructureId: doc._id, deletedAt: null }),
    ]);
    return found([
      { label: "employee(s) using it", count: employees },
      { label: "contractor(s) using it", count: contractors },
    ]);
  },
};

/** An added salary head: structures and employees refer to it by code. Payslips keep its name, so they don't block. */
const salaryHead: DeleteRule = {
  advice: "Take it out of those structures and employees first, or mark it inactive.",
  check: async (businessId, doc) => {
    const used = await salaryHeadUsage(businessId, String(doc.code));
    return found([
      { label: "salary structure(s) with it", count: used.structures },
      { label: "employee(s) paid it", count: used.employees },
    ]);
  },
};

const department: DeleteRule = {
  advice: "Move them to another department first, or mark it inactive.",
  check: async (businessId, doc) => {
    const [employees, openings, contractors] = await Promise.all([
      staffUsing(businessId, "departmentId", doc._id),
      JobOpening.countDocuments({ businessId, departmentId: doc._id, deletedAt: null }),
      Contractor.countDocuments({ businessId, departmentId: doc._id, deletedAt: null }),
    ]);
    return found([
      { label: "employee(s) in it", count: employees },
      { label: "job opening(s) for it", count: openings },
      { label: "contractor(s) assigned to it", count: contractors },
    ]);
  },
};

const designation: DeleteRule = {
  advice: "Change their designation first, or mark it inactive.",
  check: async (businessId, doc) =>
    found([
      { label: "employee(s) holding it", count: await staffUsing(businessId, "designationId", doc._id) },
      { label: "job opening(s) for it", count: await JobOpening.countDocuments({ businessId, designationId: doc._id, deletedAt: null }) },
    ]),
};

const grade: DeleteRule = {
  advice: "Move those employees to another grade first, or mark it inactive.",
  check: async (businessId, doc) => {
    const rows = await GradeLeaveGroup.find({ businessId, gradeId: doc._id, deletedAt: null }, { _id: 1 }).lean<Doc[]>();
    return {
      blockers: found([{ label: "employee(s) in this grade", count: await staffUsing(businessId, "gradeId", doc._id) }]),
      cascade: rows.length ? [{ label: "leave group assignment(s) of this grade", model: GradeLeaveGroup, ids: rows.map((r) => r._id), names: [] }] : [],
      detach: [],
    };
  },
};

const shift: DeleteRule = {
  advice: "Assign another shift first (and take it out of shift rotations and the day-wise shift roster), or mark it inactive.",
  check: async (businessId, doc) => {
    const [employees, contractors, workers, rotations, rosterDays] = await Promise.all([
      staffUsing(businessId, "shiftId", doc._id),
      Contractor.countDocuments({ businessId, shiftId: doc._id, deletedAt: null }),
      ContractWorker.countDocuments({ businessId, shiftId: doc._id, deletedAt: null }),
      rotationsUsingShift(businessId, doc._id),
      rosterDaysUsingShift(businessId, doc._id),
    ]);
    const blockers = found([
      { label: "employee(s) on it", count: employees },
      { label: "contractor(s) on it", count: contractors },
      { label: "contract worker(s) on it", count: workers },
      { label: "shift rotation(s) using it", count: rotations },
      { label: "day(s) on the shift roster using it", count: rosterDays },
    ]);
    if (doc.isDefault && (await Shift.countDocuments({ businessId, deletedAt: null, _id: { $ne: doc._id } })) > 0) {
      blockers.unshift({ label: "it is the default shift (make another one default first)", count: 0 });
    }
    return blockers;
  },
};

const holidayCalendar: DeleteRule = {
  advice: "Assign those employees another calendar first.",
  check: async (businessId, doc) => {
    const holidays = await Holiday.find({ businessId, calendarId: doc._id, deletedAt: null }, { name: 1 }).lean<Doc[]>();
    return {
      blockers: found([{ label: "employee(s) following it", count: await staffUsing(businessId, "holidayCalendarId", doc._id) }]),
      cascade: holidays.length ? [{ label: "holiday(s) on this calendar", model: Holiday, ids: holidays.map((h) => h._id), names: holidays.map((h) => h.name) }] : [],
      detach: [],
    };
  },
};

const leaveGroup: DeleteRule = {
  advice: "Assign those grades another leave group first.",
  check: async (businessId, doc) => found([{ label: "grade(s) assigned to it", count: await GradeLeaveGroup.countDocuments({ businessId, leaveGroupId: doc._id, deletedAt: null }) }]),
};

const asset: DeleteRule = {
  advice: "Record its return first.",
  check: async (_businessId, doc) => (doc.assetStatus === "ALLOCATED" ? [{ label: "it is allocated to an employee", count: 0 }] : []),
};

const jobOpening: DeleteRule = {
  advice: "Close the opening or move the candidates on first.",
  check: async (businessId, doc) =>
    found([{ label: "candidate(s) still in progress", count: await Candidate.countDocuments({ businessId, jobOpeningId: doc._id, deletedAt: null, stage: { $nin: ["HIRED", "REJECTED", "WITHDRAWN"] } }) }]),
};

/* ------------------------------------------------------------------ */
/* ERP masters                                                         */
/* ------------------------------------------------------------------ */

const itemsUsing = (field: string, what: string): DeleteRule => ({
  advice: "Move those items to another one first, or mark it inactive.",
  check: async (businessId, doc) => found([{ label: what, count: await Item.countDocuments({ businessId, [field]: doc._id, deletedAt: null }) }]),
});

const category: DeleteRule = {
  advice: "Move the sub-categories and items first, or mark it inactive.",
  check: async (businessId, doc) =>
    found([
      { label: "sub-categories under it", count: await Category.countDocuments({ businessId, parentId: doc._id, deletedAt: null }) },
      { label: "item(s) in it", count: await Item.countDocuments({ businessId, categoryId: doc._id, deletedAt: null }) },
    ]),
};

/** Unfinished orders and unpaid invoices of a customer or vendor. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const party = (field: "customerId" | "vendorId", Invoice: Model<any>, Order: Model<any>): DeleteRule => ({
  advice: "Settle or cancel them first, or mark it inactive.",
  check: async (businessId, doc) => {
    const [drafts, unpaid] = await Promise.all([
      Promise.all([Invoice.countDocuments({ businessId, [field]: doc._id, status: "DRAFT" }), Order.countDocuments({ businessId, [field]: doc._id, status: "DRAFT" })]),
      Invoice.countDocuments({ businessId, [field]: doc._id, status: { $nin: ["DRAFT", "CANCELLED"] }, $expr: { $lt: ["$paidAmount", "$totals.grandTotal"] } }),
    ]);
    return found([
      { label: "unpaid invoice(s)", count: unpaid },
      { label: "draft order(s) or invoice(s)", count: drafts[0] + drafts[1] },
    ]);
  },
});

const branch: DeleteRule = {
  advice: "Move or remove them first, or mark the branch inactive.",
  check: async (businessId, doc) => {
    const [warehouses, employees, business] = await Promise.all([
      Warehouse.countDocuments({ businessId, branchId: doc._id, deletedAt: null }),
      staffUsing(businessId, "branchId", doc._id),
      Business.findById(businessId, { defaultBranchId: 1 }).lean<Doc>(),
    ]);
    const blockers = found([
      { label: "warehouse(s) in it", count: warehouses },
      { label: "employee(s) in it", count: employees },
    ]);
    if (String(business?.defaultBranchId ?? "") === String(doc._id)) blockers.unshift({ label: "it is the default branch", count: 0 });
    return blockers;
  },
};

export const DELETE_RULES: Readonly<Record<string, DeleteRule>> = {
  "hr-contractors": contractor,
  "hr-contract-workers": contractWorker,
  "hr-departments": department,
  "hr-designations": designation,
  "hr-grades": grade,
  "hr-shifts": shift,
  "hr-holiday-calendars": holidayCalendar,
  "hr-leave-groups": leaveGroup,
  "hr-salary-structures": salaryStructure,
  "hr-salary-heads": salaryHead,
  "hr-ot-settings": usedByEmployees("otSettingId"),
  "hr-ot-matrices": usedByEmployees("otMatrixId"),
  "hr-assets": asset,
  "hr-job-openings": jobOpening,
  categories: category,
  brands: itemsUsing("brandId", "item(s) of this brand"),
  units: itemsUsing("unitId", "item(s) measured in it"),
  customers: party("customerId", SalesInvoice, SalesOrder),
  vendors: party("vendorId", PurchaseInvoice, PurchaseOrder),
  branches: branch,
  "chart-of-accounts": account,
  "hr-pay-components": payComponent,
  "hr-leave-types": leaveType,
  "hr-employees": employee,
  items: item,
  warehouses: warehouse,
};

/** Everything a delete would refuse on, take with it or unlink. Empty for a resource with no rule. */
export async function deleteImpact(resource: string, businessId: Types.ObjectId, doc: Doc, opts: { cascade?: boolean } = {}): Promise<Impact> {
  const rule = DELETE_RULES[resource];
  if (!rule) return { blockers: [], cascade: [], detach: [] };
  const result = await rule.check(businessId, doc, opts);
  return Array.isArray(result) ? { blockers: result, cascade: [], detach: [] } : result;
}

export const blockerText = (b: Blocker): string => (b.count > 0 ? `${b.count} ${b.label}` : b.label);
export const adviceFor = (resource: string): string => DELETE_RULES[resource]?.advice ?? "";

/**
 * Refuses the delete, saying what is linked and what to do instead; otherwise
 * returns what is to be deleted and unlinked along with the record (optional
 * cascades only when `cascade` was asked for).
 */
export async function assertDeletable(resource: string, label: string, businessId: Types.ObjectId, doc: Doc, opts: { cascade?: boolean } = {}): Promise<Impact> {
  const impact = await deleteImpact(resource, businessId, doc, opts);
  if (impact.blockers.length > 0) {
    const name = doc.name ?? doc.title ?? doc.employeeCode ?? doc.code ?? "";
    throw AppError.conflict(
      `Can't delete ${label.toLowerCase()}${name ? ` "${name}"` : ""}: ${impact.blockers.map(blockerText).join(", ")}. ${adviceFor(resource)}`,
      "RECORD_IN_USE"
    );
  }
  return { ...impact, cascade: impact.cascade.filter((c) => !c.optional || opts.cascade) };
}
