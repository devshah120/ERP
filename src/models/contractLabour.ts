import { Schema, model, models, type Model } from "mongoose";
import { defineMasterModel } from "./shared/masterSchema";
import { GENDERS_HR, PAYROLL_STATUSES, SALARY_PAYMENT_MODES } from "./hr";

/**
 * Contract labour (HRMS): labour contractors, the workers they supply and the
 * workers' daily attendance with overtime. Contractors and workers are masters
 * on the generic resource framework; attendance has its own service
 * (src/lib/hr/contractLabour.ts).
 *
 * Every collection is tenant-scoped by businessId.
 */

export const CONTRACT_STATUSES = ["ACTIVE", "SUSPENDED", "ENDED"] as const;
export const SKILL_CATEGORIES = ["UNSKILLED", "SEMI_SKILLED", "SKILLED", "HIGHLY_SKILLED"] as const;
export const OVERTIME_RATE_TYPES = ["MULTIPLIER", "FIXED"] as const;
/**
 * When a paid weekly off / holiday is withheld (src/lib/hr/labourSandwich.ts): NONE never; BOTH_SIDES when the
 * worker did not work on the working day before it and the one after; EITHER_SIDE when they missed either.
 */
export const LABOUR_SANDWICH_RULES = ["NONE", "BOTH_SIDES", "EITHER_SIDE"] as const;

const money = { type: Schema.Types.Decimal128, default: "0" };

/**
 * A labour contractor, with the same profile an employee has (contact, IDs,
 * bank, placement) plus the contract and wage terms. `parentContractorId`
 * makes them a sub-contractor, which builds the contractor tree.
 */
export const Contractor = defineMasterModel(
  "Contractor",
  {
    contractorCode: { type: String, required: true, trim: true, uppercase: true },
    name: { type: String, required: true, trim: true },
    firmName: { type: String, trim: true },
    gender: { type: String, enum: [...GENDERS_HR, ""], default: "" },
    dateOfBirth: { type: Date, default: null },
    fatherOrSpouseName: { type: String, trim: true },
    phone: { type: String, trim: true },
    email: { type: String, trim: true, lowercase: true },
    emergencyContactName: { type: String, trim: true },
    emergencyContactPhone: { type: String, trim: true },
    currentAddress: { type: String, trim: true },
    permanentAddress: { type: String, trim: true },

    /** The contractor this one works under; null = engaged directly. */
    parentContractorId: { type: Schema.Types.ObjectId, ref: "Contractor", default: null },
    /** The company's own person in charge of this contractor. */
    supervisorEmployeeId: { type: Schema.Types.ObjectId, ref: "Employee", default: null },
    departmentId: { type: Schema.Types.ObjectId, ref: "HrDepartment", default: null },
    /** Shift whose hours set a full day for overtime; workers may have their own. */
    shiftId: { type: Schema.Types.ObjectId, ref: "Shift", default: null },
    /** Splits the workers' day wages into heads (basic, DA, HRA…) on the wage slip; null = not split. */
    salaryStructureId: { type: Schema.Types.ObjectId, ref: "SalaryStructure", default: null },
    branchId: { type: Schema.Types.ObjectId, ref: "Branch", default: null },
    workLocation: { type: String, trim: true },
    contractStatus: { type: String, enum: CONTRACT_STATUSES, default: "ACTIVE" },
    contractStartDate: { type: Date, default: null },
    contractEndDate: { type: Date, default: null },
    labourLicenceNumber: { type: String, trim: true },
    licenceValidUpto: { type: Date, default: null },
    /** Most workers the licence allows; 0 = not limited. */
    maxWorkers: { type: Number, default: 0, min: 0 },

    panNumber: { type: String, trim: true, uppercase: true },
    aadhaarNumber: { type: String, trim: true },
    gstin: { type: String, trim: true, uppercase: true },
    pfCode: { type: String, trim: true, uppercase: true },
    esiCode: { type: String, trim: true },

    paymentMode: { type: String, enum: SALARY_PAYMENT_MODES, default: "BANK" },
    bankName: { type: String, trim: true },
    bankAccountNumber: { type: String, trim: true },
    ifscCode: { type: String, trim: true, uppercase: true },

    /** Day wage for workers who have none of their own. */
    defaultDailyWage: money,
    /** MULTIPLIER: hourly wage × overtimeMultiplier. FIXED: overtimeRatePerHour. */
    overtimeRateType: { type: String, enum: OVERTIME_RATE_TYPES, default: "MULTIPLIER" },
    overtimeMultiplier: { type: Number, default: 2, min: 0 },
    overtimeRatePerHour: money,
    /** Overtime shorter than this many minutes in a day is not paid. */
    minOvertimeMinutes: { type: Number, default: 0, min: 0 },
    /** Weekly offs / holidays paid a day wage to workers who worked in the month (off: only days worked are paid). */
    weeklyOffPaid: { type: Boolean, default: false },
    holidayPaid: { type: Boolean, default: false },
    /** The sandwich rule for those paid off days (LABOUR_SANDWICH_RULES). */
    sandwichRule: { type: String, enum: LABOUR_SANDWICH_RULES, default: "NONE" },

    notes: { type: String, trim: true },
  },
  { uniqueField: "contractorCode", indexes: [{ parentContractorId: 1 }, { contractStatus: 1 }] }
);

/** A contract worker. One worker can be supplied by several contractors. */
export const ContractWorker = defineMasterModel(
  "ContractWorker",
  {
    workerCode: { type: String, required: true, trim: true, uppercase: true },
    name: { type: String, required: true, trim: true },
    phone: { type: String, trim: true },
    emergencyPhone: { type: String, trim: true },
    contractorIds: { type: [{ type: Schema.Types.ObjectId, ref: "Contractor" }], default: [] },

    gender: { type: String, enum: [...GENDERS_HR, ""], default: "" },
    /** For the statutory registers (Form 12). */
    fatherOrSpouseName: { type: String, trim: true },
    dateOfBirth: { type: Date, default: null },
    address: { type: String, trim: true },
    aadhaarNumber: { type: String, trim: true },
    skillCategory: { type: String, enum: [...SKILL_CATEGORIES, ""], default: "" },
    dateOfJoining: { type: Date, default: null },
    dateOfExit: { type: Date, default: null },
    shiftId: { type: Schema.Types.ObjectId, ref: "Shift", default: null },
    /** 0 = the contractor's default day wage. */
    dailyWage: money,
    /** 0 = worked out from the contractor's overtime terms. */
    overtimeRatePerHour: money,
    notes: { type: String, trim: true },
  },
  { uniqueField: "workerCode", indexes: [{ contractorIds: 1 }] }
);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function defineModel(name: string, schema: Schema): Model<any> {
  return models[name] ?? model(name, schema);
}

export const CONTRACT_ATTENDANCE_STATUSES = ["PRESENT", "ABSENT", "HALF_DAY", "WEEKLY_OFF", "HOLIDAY"] as const;

/**
 * One row per worker per day (UTC midnight, as in HR attendance), booked to
 * the contractor they worked for that day.
 */
const contractAttendanceSchema = new Schema(
  {
    businessId: { type: Schema.Types.ObjectId, ref: "Business", required: true },
    workerId: { type: Schema.Types.ObjectId, ref: "ContractWorker", required: true },
    contractorId: { type: Schema.Types.ObjectId, ref: "Contractor", required: true },
    date: { type: Date, required: true },
    status: { type: String, enum: CONTRACT_ATTENDANCE_STATUSES, required: true },
    /** "HH:mm" local times. */
    checkIn: { type: String, default: "" },
    checkOut: { type: String, default: "" },
    workedMinutes: { type: Number, default: 0 },
    overtimeMinutes: { type: Number, default: 0 },
    /** True when the overtime was typed in rather than worked out from the times. */
    overtimeManual: { type: Boolean, default: false },
    notes: { type: String, trim: true, default: "" },
    createdBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
    updatedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
  },
  { timestamps: true }
);
contractAttendanceSchema.index({ businessId: 1, workerId: 1, date: 1 }, { unique: true });
contractAttendanceSchema.index({ businessId: 1, date: 1, contractorId: 1 });
export const ContractAttendance = defineModel("ContractAttendance", contractAttendanceSchema);

/* ------------------------------------------------------------------ */
/* Labour incentive                                                    */
/* ------------------------------------------------------------------ */

export const LABOUR_INCENTIVE_PERIODS = ["MONTH", "CALENDAR_YEAR", "FINANCIAL_YEAR"] as const;
export const LABOUR_INCENTIVE_BASES = ["DAYS", "PERCENT"] as const;
/** `payoutMonth` besides 1–12: with the wages of the period's last month, or the month after it. */
export const PAYOUT_SAME_MONTH = 0;
export const PAYOUT_NEXT_MONTH = 13;

/**
 * The contract workers' incentive matrix: work this many days in a month (or
 * year) and get this many extra days' wages, e.g. 30 days → 1 day. Paid with
 * the labour wages of the payout month.
 */
export const LabourIncentiveMatrix = defineMasterModel(
  "LabourIncentiveMatrix",
  {
    code: { type: String, required: true, trim: true, uppercase: true },
    name: { type: String, required: true, trim: true },
    period: { type: String, enum: LABOUR_INCENTIVE_PERIODS, default: "MONTH" },
    /** DAYS: slabs are days worked. PERCENT: slabs are % of the days in the period (100 = every day, February too). */
    basis: { type: String, enum: LABOUR_INCENTIVE_BASES, default: "DAYS" },
    slabs: {
      type: [
        new Schema(
          {
            minValue: { type: Number, required: true, min: 0 },
            /** Extra days' wages. */
            incentiveDays: { type: Number, required: true, min: 0 },
          },
          { _id: false }
        ),
      ],
      default: [],
    },
    /** Only these contractors' workers; empty = every contractor. */
    contractorIds: { type: [{ type: Schema.Types.ObjectId, ref: "Contractor" }], default: [] },
    /** Present days always count, half days as half. */
    countWeeklyOff: { type: Boolean, default: false },
    countHoliday: { type: Boolean, default: false },
    /** PAYOUT_SAME_MONTH, PAYOUT_NEXT_MONTH, or the calendar month (1–12) that comes next. */
    payoutMonth: { type: Number, default: PAYOUT_SAME_MONTH, min: 0, max: 13 },
    description: { type: String, trim: true },
  },
  { uniqueField: "code" }
);

/** One worker's incentive under one contractor for one period, added to the wages of `payYear`/`payMonth`. */
const labourIncentiveSchema = new Schema(
  {
    businessId: { type: Schema.Types.ObjectId, ref: "Business", required: true },
    matrixId: { type: Schema.Types.ObjectId, ref: "LabourIncentiveMatrix", required: true },
    workerId: { type: Schema.Types.ObjectId, ref: "ContractWorker", required: true },
    contractorId: { type: Schema.Types.ObjectId, ref: "Contractor", required: true },
    /** The days that earned it (UTC midnight). */
    periodStart: { type: Date, required: true },
    periodEnd: { type: Date, required: true },
    payYear: { type: Number, required: true },
    payMonth: { type: Number, required: true, min: 1, max: 12 },
    daysCounted: { type: Number, required: true },
    incentiveDays: { type: Number, required: true },
    dayWage: { type: Schema.Types.Decimal128, required: true },
    amount: { type: Schema.Types.Decimal128, required: true },
    note: { type: String, trim: true, default: "" },
    createdBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
    updatedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
  },
  { timestamps: true }
);
// A period is paid once per matrix: adding it again (even to another month) moves it.
labourIncentiveSchema.index({ businessId: 1, matrixId: 1, periodStart: 1, workerId: 1, contractorId: 1 }, { unique: true });
labourIncentiveSchema.index({ businessId: 1, payYear: 1, payMonth: 1 });
export const LabourIncentive = defineModel("LabourIncentive", labourIncentiveSchema);

/* ------------------------------------------------------------------ */
/* Labour payroll                                                      */
/* ------------------------------------------------------------------ */

/**
 * One contractor's wages for a month: DRAFT -> APPROVED (locks the month's
 * attendance and incentive for that contractor) -> PAID. A cancelled run frees
 * the month for a fresh one.
 */
const labourPayrollRunSchema = new Schema(
  {
    businessId: { type: Schema.Types.ObjectId, ref: "Business", required: true },
    runNumber: { type: String, required: true },
    year: { type: Number, required: true },
    month: { type: Number, required: true, min: 1, max: 12 },
    contractorId: { type: Schema.Types.ObjectId, ref: "Contractor", required: true },
    /** Who is paid, as on the day it was calculated. */
    contractor: {
      code: String,
      name: String,
      firmName: String,
      panNumber: String,
      paymentMode: String,
      bankName: String,
      bankAccountNumber: String,
      ifscCode: String,
    },
    /** The structure the wages were split by, as it was when calculated (null = not split). */
    salaryStructureId: { type: Schema.Types.ObjectId, ref: "SalaryStructure", default: null },
    salaryStructure: { code: String, name: String, updatedAt: Date },
    /** Why the wages could not be split by the structure (e.g. its fixed heads exceed a worker's wages). */
    headsProblem: { type: String, default: "" },
    status: { type: String, enum: PAYROLL_STATUSES, default: "DRAFT" },
    workerCount: { type: Number, default: 0 },
    payableDays: { type: Number, default: 0 },
    overtimeMinutes: { type: Number, default: 0 },
    incentiveDays: { type: Number, default: 0 },
    totalWages: money,
    totalOvertime: money,
    totalIncentive: money,
    totalGross: money,
    totalDeductions: money,
    totalNet: money,
    approvedByUserId: { type: Schema.Types.ObjectId, ref: "User", default: null },
    approvedAt: { type: Date, default: null },
    paidAt: { type: Date, default: null },
    paymentMode: { type: String, default: "" },
    paymentReference: { type: String, trim: true, default: "" },
    cancelledAt: { type: Date, default: null },
    cancelReason: { type: String, trim: true, default: "" },
    createdBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
    updatedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
  },
  { timestamps: true }
);
labourPayrollRunSchema.index({ businessId: 1, runNumber: 1 }, { unique: true });
// One live run per contractor per month.
labourPayrollRunSchema.index(
  { businessId: 1, year: 1, month: 1, contractorId: 1 },
  { unique: true, partialFilterExpression: { status: { $in: ["DRAFT", "APPROVED", "PAID"] } } }
);
export const LabourPayrollRun = defineModel("LabourPayrollRun", labourPayrollRunSchema);

/** One worker's wages in a labour payroll run: day wages, overtime and incentive, less what is recovered. */
const labourWageSlipSchema = new Schema(
  {
    businessId: { type: Schema.Types.ObjectId, ref: "Business", required: true },
    runId: { type: Schema.Types.ObjectId, ref: "LabourPayrollRun", required: true },
    workerId: { type: Schema.Types.ObjectId, ref: "ContractWorker", required: true },
    worker: { code: String, name: String },
    presentDays: { type: Number, default: 0 },
    /** Weekly offs / holidays paid by the contractor's terms (in payableDays). */
    paidOffDays: { type: Number, default: 0 },
    halfDays: { type: Number, default: 0 },
    absentDays: { type: Number, default: 0 },
    payableDays: { type: Number, default: 0 },
    dailyWage: money,
    wages: money,
    /** The wages split by the contractor's salary structure; empty when not split. They add up to `wages`. */
    heads: [{ _id: false, code: String, name: String, amount: money }],
    overtimeDays: { type: Number, default: 0 },
    overtimeMinutes: { type: Number, default: 0 },
    overtimeRate: money,
    overtimeAmount: money,
    incentiveDays: { type: Number, default: 0 },
    incentiveAmount: money,
    gross: money,
    /** Advance, canteen, damage… typed in on the draft and kept when it is recalculated. */
    deduction: money,
    deductionNote: { type: String, trim: true, default: "" },
    netPay: money,
  },
  { timestamps: true }
);
labourWageSlipSchema.index({ businessId: 1, runId: 1, workerId: 1 }, { unique: true });
export const LabourWageSlip = defineModel("LabourWageSlip", labourWageSlipSchema);
