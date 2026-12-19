import { z } from "zod";
import type { Types } from "mongoose";
import { moneyStringSchema } from "@/lib/validation/money";
import { phoneSchema, optionalPhoneSchema } from "@/lib/validation/phone";
import { AppError } from "@/lib/errors/AppError";
import { Business } from "@/models/Business";
import { recordFormWrite } from "@/lib/hr/history";
import { linkedUserFrom, checkUserLink, linkUser } from "@/lib/hr/employeeLogin";
import { ensureAttendanceReasons } from "@/lib/hr/regularization";
import { keepSingleDefault } from "@/lib/hr/holidayCalendars";
import { shiftHours } from "@/lib/hr/shiftHours";
import { syncLegacyAssets, assertStatusChange } from "@/lib/hr/assets";
import { migrateLegacyGradeGroups, assertGradeGroupAllowed } from "@/lib/hr/leaveGroups";
import { assertContractorParent, assertWorkerContractors, dropDeletedContractors } from "@/lib/hr/contractLabour";
import { prepareEmployeeSalary } from "@/lib/hr/payrollSettings";
import { structureProblems, normalizeExtraHeads, HEAD_CODE_PATTERN, type StructureLine } from "@/lib/hr/salaryStructureMath";
import { assertStructureHeads, assertHeadCode, assertNotHeadCode } from "@/lib/hr/salaryHeads";
import { Contractor, ContractWorker, LabourIncentiveMatrix, CONTRACT_STATUSES, SKILL_CATEGORIES, OVERTIME_RATE_TYPES, LABOUR_SANDWICH_RULES, LABOUR_INCENTIVE_PERIODS, LABOUR_INCENTIVE_BASES, PAYOUT_SAME_MONTH, PAYOUT_NEXT_MONTH } from "@/models/contractLabour";
import {
  HrDepartment,
  Designation,
  HrGrade,
  Shift,
  Holiday,
  HolidayCalendar,
  LeaveType,
  LeaveGroup,
  GradeLeaveGroup,
  AttendanceReason,
  Announcement,
  Employee,
  OvertimeSetting,
  OtDayMatrix,
  OT_APPLICABLE_AS,
  OT_MATRIX_PERIODS,
  JobOpening,
  Candidate,
  HrAsset,
  Appraisal,
  WEEKDAYS,
  GENDERS_HR,
  MARITAL_STATUSES,
  EMPLOYMENT_TYPES,
  EMPLOYMENT_STATUSES,
  WORKING_STATUSES,
  SALARY_PAYMENT_MODES,
  HOLIDAY_TYPES,
  CANDIDATE_STAGES,
  OPENING_STATUSES,
  ASSET_CONDITIONS,
  ASSET_STATUSES,
  APPRAISAL_STAGES,
  PayComponent,
  PAY_COMPONENT_KINDS,
  IncentiveMatrix,
  INCENTIVE_PERIODS,
  INCENTIVE_BASES,
  INCENTIVE_SALARY_BASES,
  SalaryStructure,
  SalaryHead,
  STRUCTURE_CALC_TYPES,
  PtSlab,
  TaxDeclaration,
  TAX_REGIMES,
} from "@/models/hr";
import { LetterTemplate } from "@/models/letters";
import { HrFine, FINE_TYPES } from "@/models/fines";
import { LETTER_TYPES } from "@/lib/hr/letterFields";
import { sanitizeLetterHtml, htmlText } from "@/lib/hr/letterHtml";
import type { ResourceDefinition } from "./types";
import { STATUS, permissionsFor, documentConverter, optionalRef, optionalDate, requiredDate } from "./helpers";

/**
 * HRMS masters on the generic resource framework: list, search, filters,
 * create/edit/soft-delete, Excel export and import, all tenant-scoped and
 * audited by the shared handlers. Keys start with "hr-" so the product gate
 * (src/lib/products.ts) recognises them as HRMS.
 */

const status = z.enum(STATUS).default("ACTIVE");
const notes = z.string().trim().max(1000).optional();
const optionalText = (max = 200) => z.string().trim().max(max).optional();
const optionalEmail = z.string().trim().toLowerCase().email().optional().or(z.literal(""));
const money = moneyStringSchema.default("0");
const time = z.string().trim().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use 24-hour HH:mm, e.g. 09:30");
/** A reference that must be chosen. */
const idRef = (message: string) => z.string({ error: message }).trim().regex(/^[a-f\d]{24}$/i, message);
const optionalCode = z.string().trim().toUpperCase().max(30).optional().or(z.literal(""));
/** Added salary heads as typed: blank rows dropped, one row per code, zero amounts left out. */
const extraHeadsInput = z
  .array(
    z.object({
      code: z.string().trim().toUpperCase().max(12).optional().default(""),
      amount: z.union([z.string(), z.number()]).transform((v) => String(v).trim()).refine((v) => v === "" || /^\d+(\.\d{1,2})?$/.test(v), "Enter an amount").optional(),
    })
  )
  .max(30)
  .transform((rows) => normalizeExtraHeads(rows).map((h) => ({ code: h.code, amount: h.amount.toFixed(2) })));

function define(
  key: string,
  label: string,
  def: Omit<ResourceDefinition, "key" | "label" | "permissions" | "createSchema" | "updateSchema"> & {
    fields: z.ZodRawShape;
    refine?: (v: Record<string, unknown>, ctx: z.RefinementCtx) => void;
  }
): ResourceDefinition {
  const { fields, refine, ...rest } = def;
  const base = z.object(fields);
  return {
    key,
    label,
    permissions: permissionsFor(key),
    createSchema: refine ? base.superRefine(refine as never) : base,
    updateSchema: base.partial(),
    ...rest,
  };
}

/** A yyyy-mm-dd date that must be given; a blank one gets only the "enter it" message. */
/** Jobs held before joining; rows without a company name are dropped. */
const experienceInput = z
  .array(
    z.object({
      company: z.string().trim().max(150).optional().default(""),
      designation: optionalText(120),
      fromDate: optionalDate,
      toDate: optionalDate,
      reasonForLeaving: optionalText(300),
    })
  )
  .max(30)
  .transform((rows) => rows.filter((r) => r.company !== ""))
  .superRefine((rows, c) => {
    rows.forEach((r, i) => {
      if (r.fromDate && r.toDate && Date.parse(r.toDate) < Date.parse(r.fromDate)) c.addIssue({ code: "custom", path: [i, "toDate"], message: "Before the from date" });
    });
  });
/** Degrees, diplomas and certificates; rows without a qualification name are dropped. */
const qualificationsInput = z
  .array(
    z.object({
      qualification: z.string().trim().max(120).optional().default(""),
      specialization: optionalText(120),
      institution: optionalText(200),
      yearOfPassing: z.string().trim().regex(/^(\d{4})?$/, "Year like 2018").optional(),
      grade: optionalText(30),
    })
  )
  .max(30)
  .transform((rows) => rows.filter((r) => r.qualification !== ""));


function dateOrder(fromKey: string, toKey: string, message: string) {
  return (v: Record<string, unknown>, ctx: z.RefinementCtx) => {
    const from = v[fromKey] ? Date.parse(String(v[fromKey])) : NaN;
    const to = v[toKey] ? Date.parse(String(v[toKey])) : NaN;
    if (!Number.isNaN(from) && !Number.isNaN(to) && to < from) ctx.addIssue({ code: "custom", path: [toKey], message });
  };
}

/* ------------------------------------------------------------------ */
/* Organisation                                                        */
/* ------------------------------------------------------------------ */

const departments = define("hr-departments", "Department", {
  model: HrDepartment,
  autoCode: { field: "code", prefix: "DEP", entityType: "HR_DEPARTMENT" },
  fields: {
    code: optionalCode,
    name: z.string().trim().min(2).max(150),
    headEmployeeId: optionalRef,
    costCenter: optionalText(60),
    description: optionalText(500),
    status,
  },
  searchFields: ["name", "code", "costCenter"],
  filterFields: { code: "code", name: "name" },
  sortableFields: ["code", "name", "createdAt"],
  defaultSort: "name",
  defaultSortDir: "asc",
  toDocument: documentConverter({ refs: ["headEmployeeId"] }),
});

const designations = define("hr-designations", "Designation", {
  model: Designation,
  autoCode: { field: "code", prefix: "DSG", entityType: "HR_DESIGNATION" },
  fields: {
    code: optionalCode,
    name: z.string().trim().min(2).max(150),
    description: optionalText(500),
    status,
  },
  searchFields: ["name", "code"],
  filterFields: { code: "code", name: "name" },
  sortableFields: ["code", "name", "createdAt"],
  defaultSort: "name",
  defaultSortDir: "asc",
});

/** Grades (own permissions; roles saved before got them from the designation ones, see LEGACY_GRANTS). */
const grades: ResourceDefinition = {
  ...define("hr-grades", "Grade", {
    model: HrGrade,
    fields: {
      code: z.string().trim().toUpperCase().min(1, "Enter a code").max(10),
      name: z.string().trim().min(1).max(100),
      description: optionalText(500),
      status,
    },
    searchFields: ["code", "name"],
    filterFields: { code: "code", name: "name" },
    sortableFields: ["code", "name", "createdAt"],
    defaultSort: "code",
    defaultSortDir: "asc",
  }),
  permissions: permissionsFor("hr-grades"),
};

const shifts = define("hr-shifts", "Shift", {
  model: Shift,
  fields: {
    name: z.string().trim().min(2).max(100),
    startTime: time.default("09:30"),
    endTime: time.default("18:30"),
    graceMinutes: z.coerce.number().int().min(0).max(240).default(15),
    // Worked out from the times on save (see toDocument); any value sent is ignored.
    halfDayHours: z.coerce.number().min(0).max(24).optional(),
    fullDayHours: z.coerce.number().min(0).max(24).optional(),
    weeklyOff1: z.enum([...WEEKDAYS, ""]).default("SUNDAY"),
    weeklyOff2: z.enum([...WEEKDAYS, ""]).default(""),
    isDefault: z.coerce.boolean().default(false),
    notes,
    status,
  },
  searchFields: ["name"],
  filterFields: { name: "name" },
  sortableFields: ["name", "startTime", "createdAt"],
  defaultSort: "name",
  defaultSortDir: "asc",
  // Shifts saved before the hours came from the times are brought in line when the list is opened.
  beforeList: async (businessId) => {
    const rows = await Shift.find({ businessId, deletedAt: null }, { startTime: 1, endTime: 1, fullDayHours: 1, halfDayHours: 1 }).lean<{ _id: unknown; startTime: string; endTime: string; fullDayHours: number; halfDayHours: number }[]>();
    const ops = rows
      .map((r) => ({ r, h: shiftHours(r.startTime, r.endTime, { fullDayHours: r.fullDayHours, halfDayHours: r.halfDayHours }) }))
      .filter(({ r, h }) => h.fullDayHours !== r.fullDayHours || h.halfDayHours !== r.halfDayHours)
      .map(({ r, h }) => ({ updateOne: { filter: { _id: r._id, businessId }, update: { $set: h } } }));
    if (ops.length > 0) await Shift.bulkWrite(ops);
  },
  toDocument: (input) => {
    const { fullDayHours: _full, halfDayHours: _half, ...rest } = input;
    void _full;
    void _half;
    // The form always sends both times; a full day is start to end, a half day half of it.
    return rest.startTime && rest.endTime ? { ...rest, ...shiftHours(String(rest.startTime), String(rest.endTime)) } : rest;
  },
});

const holidays = define("hr-holidays", "Holiday", {
  model: Holiday,
  fields: {
    name: z.string().trim().min(2).max(150),
    date: requiredDate,
    holidayType: z.enum(HOLIDAY_TYPES).default("PUBLIC"),
    calendarId: optionalRef,
    description: optionalText(500),
    status,
  },
  searchFields: ["name", "description"],
  filterFields: { name: "name", holidayType: "holidayType", calendarId: "calendarId" },
  sortableFields: ["date", "name", "createdAt"],
  defaultSort: "date",
  defaultSortDir: "asc",
  toDocument: documentConverter({ dates: ["date"], refs: ["calendarId"] }),
});

/** Holiday calendars, with their own permissions. */
const holidayCalendars: ResourceDefinition = {
  ...define("hr-holiday-calendars", "Holiday calendar", {
    model: HolidayCalendar,
    autoCode: { field: "code", prefix: "HC", entityType: "HR_HOLIDAY_CALENDAR" },
    fields: {
      code: optionalCode,
      name: z.string().trim().min(2).max(100),
      isDefault: z.coerce.boolean().default(false),
      description: optionalText(500),
      status,
    },
    searchFields: ["name", "code"],
    filterFields: { code: "code", name: "name" },
    sortableFields: ["code", "name", "createdAt"],
    defaultSort: "name",
    defaultSortDir: "asc",
    afterWrite: async (ctx, _kind, doc) => keepSingleDefault(ctx.businessId, doc),
  }),
  permissions: permissionsFor("hr-holiday-calendars"),
};

const leaveTypes = define("hr-leave-types", "Leave type", {
  model: LeaveType,
  fields: {
    code: z.string().trim().toUpperCase().min(1).max(10),
    name: z.string().trim().min(2).max(100),
    annualQuota: z.coerce.number().min(0).max(365).default(0),
    isPaid: z.coerce.boolean().default(true),
    allowHalfDay: z.coerce.boolean().default(true),
    carryForward: z.coerce.boolean().default(false),
    maxCarryForward: z.coerce.number().min(0).max(365).default(0),
    prorateForJoiners: z.coerce.boolean().default(true),
    encashable: z.coerce.boolean().default(false),
    allowNegative: z.coerce.boolean().default(false),
    description: optionalText(500),
    status,
  },
  searchFields: ["name", "code"],
  filterFields: { code: "code", name: "name" },
  sortableFields: ["code", "name", "annualQuota", "createdAt"],
  defaultSort: "code",
  defaultSortDir: "asc",
});

const leaveGroupLine = z.object({
  leaveTypeId: z.string().trim().regex(/^[a-f\d]{24}$/i, "Choose a leave type"),
  annualQuota: z.coerce.number().min(0, "Days can't be negative").max(365),
});

/** Leave groups, with their own permissions. */
const leaveGroups: ResourceDefinition = {
  ...define("hr-leave-groups", "Leave group", {
    model: LeaveGroup,
    autoCode: { field: "code", prefix: "LG", entityType: "HR_LEAVE_GROUP" },
    fields: {
      code: optionalCode,
      name: z.string().trim().min(2).max(100),
      // Checked on the array itself so edits are held to it too (refine runs on create only).
      leaveTypes: z
        .array(leaveGroupLine)
        .max(50)
        .default([])
        .superRefine((lines, ctx) => {
          const seen = new Set<string>();
          lines.forEach((line, i) => {
            if (seen.has(line.leaveTypeId)) ctx.addIssue({ code: "custom", path: [i, "leaveTypeId"], message: "This leave type is already in the group" });
            seen.add(line.leaveTypeId);
          });
        }),
      description: optionalText(500),
      status,
    },
    searchFields: ["code", "name"],
    filterFields: { code: "code", name: "name" },
    sortableFields: ["code", "name", "createdAt"],
    defaultSort: "name",
    defaultSortDir: "asc",
    toDocument: documentConverter({ lines: { leaveTypes: { refs: ["leaveTypeId"] } } }),
  }),
  permissions: permissionsFor("hr-leave-groups"),
};

/** "Assign Leave Group to Grade", with its own permissions. */
const gradeLeaveGroups: ResourceDefinition = {
  ...define("hr-grade-leave-groups", "Leave group assignment", {
    model: GradeLeaveGroup,
    fields: {
      leaveGroupId: idRef("Choose a leave group"),
      gradeId: idRef("Choose a grade"),
      notes: optionalText(300),
      status,
    },
    searchFields: ["notes"],
    filterFields: {},
    refFilters: {
      leaveGroup: { path: "leaveGroupId", model: LeaveGroup, field: "name" },
      grade: { path: "gradeId", model: HrGrade, field: "name" },
    },
    sortableFields: ["createdAt"],
    defaultSort: "createdAt",
    defaultSortDir: "asc",
    beforeList: migrateLegacyGradeGroups,
    validateCreate: async (ctx, _side, input) => assertGradeGroupAllowed(ctx, input.gradeId, input.leaveGroupId),
    validateUpdate: async (ctx, _side, before, input) =>
      assertGradeGroupAllowed(ctx, input.gradeId && String(input.gradeId) !== String(before.gradeId) ? input.gradeId : null, input.leaveGroupId, before._id),
    toDocument: documentConverter({ refs: ["gradeId", "leaveGroupId"] }),
  }),
  permissions: permissionsFor("hr-grade-leave-groups"),
};

/** Reasons for attendance correction requests, with their own permissions (self-service reads them through /api/hr/self). */
const attendanceReasons: ResourceDefinition = {
  ...define("hr-attendance-reasons", "Attendance reason", {
    model: AttendanceReason,
    fields: {
      name: z.string().trim().min(2).max(100),
      description: optionalText(300),
      status,
    },
    searchFields: ["name"],
    filterFields: { name: "name", reasonType: "reasonType" },
    sortableFields: ["name", "reasonType", "createdAt"],
    defaultSort: "name",
    defaultSortDir: "asc",
    beforeList: ensureAttendanceReasons,
  }),
  permissions: permissionsFor("hr-attendance-reasons"),
};

/** Overtime rules ("Assign OT Settings" on the employee form), with their own permissions. */
const otSettings: ResourceDefinition = {
  ...define("hr-ot-settings", "OT setting", {
    model: OvertimeSetting,
    fields: {
      name: z.string().trim().min(2).max(100),
      rateMultiplier: z
        .string({ error: "Enter the OT rate" })
        .trim()
        .regex(/^\d{1,2}(\.\d{1,2})?$/, "Enter a rate like 1.5 or 2")
        .refine((v) => Number(v) >= 1, "OT pays at least the normal rate (1)"),
      minMinutes: z.coerce.number().int("Whole minutes only").min(0).max(1440).default(0),
      weeklyOffAsOt: z.coerce.boolean().default(false),
      holidayAsOt: z.coerce.boolean().default(false),
      description: optionalText(300),
      status,
    },
    searchFields: ["name"],
    filterFields: { name: "name" },
    sortableFields: ["name", "createdAt"],
    defaultSort: "name",
    defaultSortDir: "asc",
    toDocument: documentConverter({ money: ["rateMultiplier"] }),
  }),
  permissions: permissionsFor("hr-ot-settings"),
};

/**
 * A slab of an OT day matrix: at least `minHours` of overtime earns `otDays`. The bounds here fit a
 * month; a matrix read per day is held to a day's (24 h, 3 days) by `assertOtMatrixSlabs`.
 */
const otDaySlab = z.object({
  minHours: z.coerce.number().min(0, "Can't be negative").max(744, "A month has at most 744 hours"),
  otDays: z.coerce.number().min(0, "Can't be negative").max(31, "At most 31 days in a month"),
});

/** A matrix read per day: slabs within one day (24 hours, at most 3 OT days). Checked on create and on edit. */
function assertOtMatrixSlabs(period: unknown, slabs: unknown): void {
  if (period === "MONTH" || !Array.isArray(slabs)) return;
  const rows = slabs as { minHours: number; otDays: number }[];
  if (rows.some((r) => Number(r.minHours) > 24)) {
    throw AppError.badRequest("A day has 24 hours. For slabs on the month's overtime, set \"Slabs are read on\" to the month's total.", "OT_MATRIX_SLAB_INVALID");
  }
  if (rows.some((r) => Number(r.otDays) > 3)) {
    throw AppError.badRequest("At most 3 OT days for one day's overtime. For slabs on the month's overtime, set \"Slabs are read on\" to the month's total.", "OT_MATRIX_SLAB_INVALID");
  }
}

/** OT Day Matrix (overtime hours in a day → OT days), with its own permissions. */
const otMatrices: ResourceDefinition = {
  ...define("hr-ot-matrices", "OT day matrix", {
    model: OtDayMatrix,
    autoCode: { field: "code", prefix: "OTM", entityType: "HR_OT_MATRIX" },
    fields: {
      code: optionalCode,
      name: z.string().trim().min(2).max(100),
      period: z.enum(OT_MATRIX_PERIODS).default("DAY"),
      // Checked on the array itself so edits are held to it too (refine runs on create only).
      slabs: z
        .array(otDaySlab)
        .min(1, "Add at least one slab")
        .max(20)
        .superRefine((rows, ctx) => {
          const seen = new Set<number>();
          rows.forEach((r, i) => {
            if (seen.has(r.minHours)) ctx.addIssue({ code: "custom", path: [i, "minHours"], message: "Two slabs start at the same hours" });
            seen.add(r.minHours);
          });
        }),
      leaveTypeId: optionalRef,
      description: optionalText(500),
      status,
    },
    searchFields: ["code", "name"],
    filterFields: { code: "code", name: "name" },
    sortableFields: ["code", "name", "createdAt"],
    defaultSort: "name",
    defaultSortDir: "asc",
    validateCreate: async (ctx, _side, input) => {
      assertOtMatrixSlabs(input.period ?? "DAY", input.slabs);
      await assertOtMatrixLeaveType(ctx, input);
    },
    validateUpdate: async (ctx, _side, before, input) => {
      const was = before as Record<string, unknown> | null;
      assertOtMatrixSlabs(input.period ?? was?.period ?? "DAY", input.slabs ?? was?.slabs);
      await assertOtMatrixLeaveType(ctx, input);
    },
    toDocument: documentConverter({ refs: ["leaveTypeId"] }),
  }),
  permissions: permissionsFor("hr-ot-matrices"),
};

/** The leave type OT days are credited to is one of this workspace's live leave types. */
async function assertOtMatrixLeaveType(ctx: { businessId: Types.ObjectId }, input: Record<string, unknown>): Promise<void> {
  const id = typeof input.leaveTypeId === "string" ? input.leaveTypeId : "";
  if (!id) return;
  const ok = await LeaveType.exists({ businessId: ctx.businessId, _id: id, deletedAt: null });
  if (!ok) throw AppError.badRequest("Choose one of your leave types", "OT_LEAVE_TYPE_INVALID");
}

const announcements = define("hr-announcements", "Announcement", {
  model: Announcement,
  fields: {
    title: z.string().trim().min(2).max(200),
    message: z.string().trim().min(2).max(5000),
    publishDate: requiredDate,
    expiryDate: optionalDate,
    pinned: z.coerce.boolean().default(false),
    status,
  },
  refine: dateOrder("publishDate", "expiryDate", "Expiry is before the publish date"),
  searchFields: ["title", "message"],
  filterFields: { title: "title" },
  sortableFields: ["publishDate", "title", "createdAt"],
  defaultSort: "publishDate",
  defaultSortDir: "desc",
  toDocument: documentConverter({ dates: ["publishDate", "expiryDate"] }),
});

/* ------------------------------------------------------------------ */
/* Employees                                                           */
/* ------------------------------------------------------------------ */

/**
 * Refuses new employees beyond the subscription's limit. Only people still
 * on the rolls count — resigned or deleted employees free their seat.
 */
export async function assertEmployeeSeats(businessId: Types.ObjectId, adding: number): Promise<void> {
  const business = await Business.findById(businessId, { maxEmployees: 1 }).lean<{ maxEmployees?: number | null }>();
  const limit = business?.maxEmployees;
  if (limit === null || limit === undefined) return;
  const current = await Employee.countDocuments({ businessId, deletedAt: null, employmentStatus: { $in: WORKING_STATUSES } });
  if (current + adding > limit) {
    throw AppError.forbidden(
      `Your plan allows ${limit} active employee${limit === 1 ? "" : "s"} and you have ${current}. Contact your provider to raise the limit.`,
      "EMPLOYEE_LIMIT_REACHED"
    );
  }
}

/**
 * Checks the punch card number is not another live employee's and that the chosen
 * OT setting is one of this workspace's active settings (references are not
 * tenant-checked by the generic handlers). `selfId` is the employee being edited.
 */
async function assertEmployeePunchAndOt(ctx: { businessId: Types.ObjectId }, input: Record<string, unknown>, selfId?: unknown): Promise<void> {
  const punchCardNo = typeof input.punchCardNo === "string" ? input.punchCardNo.trim() : "";
  if (punchCardNo) {
    const taken = await Employee.exists({ businessId: ctx.businessId, punchCardNo, deletedAt: null, ...(selfId ? { _id: { $ne: selfId } } : {}) });
    if (taken) throw AppError.conflict(`Punch card ${punchCardNo} already belongs to another employee`, "PUNCH_CARD_TAKEN");
  }
  const otSettingId = typeof input.otSettingId === "string" ? input.otSettingId : "";
  if (input.otApplicable && otSettingId) {
    const ok = await OvertimeSetting.exists({ businessId: ctx.businessId, _id: otSettingId, deletedAt: null, status: "ACTIVE" });
    if (!ok) throw AppError.badRequest("Choose an active OT setting", "OT_SETTING_INVALID");
  }
  const otMatrixId = typeof input.otMatrixId === "string" ? input.otMatrixId : "";
  if (input.otApplicable && otMatrixId) {
    const ok = await OtDayMatrix.exists({ businessId: ctx.businessId, _id: otMatrixId, deletedAt: null, status: "ACTIVE" });
    if (!ok) throw AppError.badRequest("Choose an active OT day matrix", "OT_MATRIX_INVALID");
  }
  // OT taken as leave is counted in days, so it needs a matrix to count them by.
  if (input.otApplicable && input.otApplicableAs === "LEAVE" && !otMatrixId) {
    throw AppError.badRequest("OT applicable as Leave needs an OT day matrix", "OT_MATRIX_REQUIRED");
  }
}

const employeeDocument = documentConverter({
  money: ["basic", "hra", "conveyance", "specialAllowance", "otherAllowance", "professionalTax", "monthlyTds", "salaryAmount"],
  lines: { extraHeads: { money: ["amount"] }, previousExperience: { dates: ["fromDate", "toDate"] }, qualifications: {} },
  refs: ["departmentId", "designationId", "gradeId", "reportingManagerId", "shiftId", "holidayCalendarId", "branchId", "salaryStructureId", "otSettingId", "otMatrixId"],
  dates: ["dateOfBirth", "dateOfJoining", "probationEndDate", "confirmationDate", "dateOfExit", "nomineeDateOfBirth"],
});

const employees = define("hr-employees", "Employee", {
  model: Employee,
  autoCode: { field: "employeeCode", prefix: "EMP", entityType: "HR_EMPLOYEE" },
  fields: {
    // Linked team member (see sideFields)
    userId: z.string().trim().max(40).optional().or(z.literal("")),
    employeeCode: optionalCode,
    name: z.string().trim().min(2).max(150),
    gender: z.enum([...GENDERS_HR, ""]).default(""),
    dateOfBirth: optionalDate,
    maritalStatus: z.enum([...MARITAL_STATUSES, ""]).default(""),
    bloodGroup: optionalText(5),
    fatherOrSpouseName: optionalText(150),
    workEmail: optionalEmail,
    personalEmail: optionalEmail,
    phone: phoneSchema("Enter the mobile number"),
    emergencyContactName: optionalText(150),
    emergencyContactPhone: optionalPhoneSchema(),
    currentAddress: optionalText(500),
    permanentAddress: optionalText(500),

    departmentId: idRef("Choose a department"),
    designationId: idRef("Choose a designation"),
    gradeId: idRef("Choose a grade"),
    // Optional: the first employees (the owner, a director) have no one to report to, and the manager
    // has to exist before the people under them. Payroll Settings → "Reporting manager mandatory" makes it required (prepareWrite).
    reportingManagerId: optionalRef,
    shiftId: idRef("Choose a shift"),
    // Optional: with none, the employee gets the workspace's default calendar (see holidayCalendars.ts).
    holidayCalendarId: optionalRef,
    branchId: optionalRef,
    workLocation: z.string({ error: "Enter the work location" }).trim().min(1, "Enter the work location").max(120),
    employmentType: z.enum(EMPLOYMENT_TYPES).default("FULL_TIME"),
    employmentStatus: z.enum(EMPLOYMENT_STATUSES).default("PROBATION"),
    dateOfJoining: requiredDate,
    probationEndDate: optionalDate,
    confirmationDate: optionalDate,
    dateOfExit: optionalDate,
    exitReason: optionalText(500),

    // No default: an edit that leaves them out keeps the stored rows.
    previousExperience: experienceInput.optional(),
    qualifications: qualificationsInput.optional(),

    punchCardNo: optionalText(30),
    otApplicable: z.coerce.boolean().default(false),
    otSettingId: optionalRef,
    // No default: an edit that leaves it out keeps the stored choice (the model's default applies on create).
    otApplicableAs: z.enum(OT_APPLICABLE_AS).optional(),
    otMatrixId: optionalRef,
    permanentWfh: z.coerce.boolean().default(false),

    panNumber: z.string().trim().toUpperCase().regex(/^([A-Z]{5}\d{4}[A-Z])?$/, "PAN looks like ABCDE1234F").optional(),
    aadhaarNumber: z.string().trim().regex(/^(\d{12})?$/, "Aadhaar is 12 digits").optional(),
    uanNumber: z.string().trim().regex(/^(\d{12})?$/, "UAN is 12 digits").optional(),
    pfNumber: optionalText(30),
    esiNumber: optionalText(20),
    nomineeName: optionalText(150),
    nomineeRelation: optionalText(60),
    nomineeDateOfBirth: optionalDate,
    nomineeAddress: optionalText(500),
    nomineeShare: z.coerce.number().min(0, "0 to 100").max(100, "0 to 100").default(100),

    salaryPaymentMode: z.enum(SALARY_PAYMENT_MODES).default("BANK"),
    bankName: optionalText(120),
    bankAccountNumber: optionalText(30),
    ifscCode: z.string().trim().toUpperCase().regex(/^([A-Z]{4}0[A-Z0-9]{6})?$/, "IFSC looks like HDFC0001234").optional(),
    crnNumber: optionalText(30),
    bonusApplicable: z.coerce.boolean().default(false),
    loanApplicable: z.coerce.boolean().default(false),
    advanceApplicable: z.coerce.boolean().default(false),

    basic: money,
    hra: money,
    conveyance: money,
    specialAllowance: money,
    otherAllowance: money,
    // No default: an edit that leaves it out keeps the stored heads.
    extraHeads: extraHeadsInput.optional(),
    pfApplicable: z.coerce.boolean().default(true),
    // No default here: the model's applies on create, and an edit that leaves it out must not turn it back on.
    epsApplicable: z.coerce.boolean().optional(),
    esiApplicable: z.coerce.boolean().default(false),
    ptApplicable: z.coerce.boolean().default(true),
    professionalTax: moneyStringSchema.default("200"),
    monthlyTds: money,
    salaryStructureId: idRef("Choose a salary structure"),
    salaryAmount: money,
    notes,
    status,
  },
  refine: (v, c) => {
    dateOrder("dateOfJoining", "dateOfExit", "Exit date is before the joining date")(v, c);
    // Overtime needs a rule to pay it by.
    if (v.otApplicable && !/^[a-f\d]{24}$/i.test(String(v.otSettingId ?? ""))) c.addIssue({ code: "custom", path: ["otSettingId"], message: "Choose an OT setting" });
  },
  searchFields: ["name", "employeeCode", "workEmail", "phone", "panNumber", "punchCardNo"],
  filterFields: {
    employeeCode: "employeeCode",
    name: "name",
    phone: "phone",
    workEmail: "workEmail",
    employmentStatus: "employmentStatus",
    employmentType: "employmentType",
  },
  sortableFields: ["employeeCode", "name", "dateOfJoining", "employmentStatus", "createdAt"],
  defaultSort: "employeeCode",
  defaultSortDir: "asc",
  beforeCreate: assertEmployeeSeats,
  // A salary structure + amount fills the salary heads; Payroll Settings' mandatory fields are checked here too.
  prepareWrite: async (ctx, input, before) => {
    // The OT day matrix is chosen only for OT taken as leave: saving the form as paid Overtime clears it,
    // so a matrix left over from Leave doesn't go on paying OT by days instead of hours.
    if (input.otApplicableAs === "OVERTIME") input.otMatrixId = "";
    await prepareEmployeeSalary(ctx, input, before);
  },
  // The "Existing user" picker: linking a team member has its own permission and checks, so it is not a plain field write.
  sideFields: ["userId"],
  validateCreate: async (ctx, side, input) => {
    await assertEmployeePunchAndOt(ctx, input);
    const userId = linkedUserFrom(side);
    if (userId) await checkUserLink(ctx, userId);
  },
  validateUpdate: async (ctx, side, before, input) => {
    await assertEmployeePunchAndOt(ctx, input, before._id);
    const userId = linkedUserFrom(side);
    if (userId !== undefined && userId !== (before.userId ? String(before.userId) : "")) await checkUserLink(ctx, userId, before._id);
  },
  // Salary and job edits made on the form are logged in the employee's history.
  afterWrite: async (ctx, kind, doc, before, side) => {
    await recordFormWrite(ctx, kind, doc, before);
    const userId = linkedUserFrom(side);
    if (userId !== undefined) await linkUser(ctx, doc, userId);
  },
  toDocument: (input) => {
    const out = employeeDocument(input);
    // Not on overtime: no rule stays attached, even one picked earlier.
    if (out.otApplicable === false) {
      out.otSettingId = null;
      out.otMatrixId = null;
    }
    return out;
  },
});

/* ------------------------------------------------------------------ */
/* Contract labour                                                     */
/* ------------------------------------------------------------------ */

const objectIdString = /^[a-f\d]{24}$/i;

const contractors = define("hr-contractors", "Contractor", {
  model: Contractor,
  autoCode: { field: "contractorCode", prefix: "CON", entityType: "HR_CONTRACTOR" },
  fields: {
    contractorCode: optionalCode,
    name: z.string().trim().min(2).max(150),
    firmName: optionalText(150),
    gender: z.enum([...GENDERS_HR, ""]).default(""),
    dateOfBirth: optionalDate,
    fatherOrSpouseName: optionalText(150),
    phone: optionalPhoneSchema(),
    email: optionalEmail,
    emergencyContactName: optionalText(150),
    emergencyContactPhone: optionalPhoneSchema(),
    currentAddress: optionalText(500),
    permanentAddress: optionalText(500),

    parentContractorId: optionalRef,
    supervisorEmployeeId: optionalRef,
    departmentId: optionalRef,
    shiftId: optionalRef,
    salaryStructureId: optionalRef,
    branchId: optionalRef,
    workLocation: optionalText(120),
    contractStatus: z.enum(CONTRACT_STATUSES).default("ACTIVE"),
    contractStartDate: optionalDate,
    contractEndDate: optionalDate,
    labourLicenceNumber: optionalText(60),
    licenceValidUpto: optionalDate,
    maxWorkers: z.coerce.number().int().min(0).max(100000).default(0),

    panNumber: z.string().trim().toUpperCase().regex(/^([A-Z]{5}\d{4}[A-Z])?$/, "PAN looks like ABCDE1234F").optional(),
    aadhaarNumber: z.string().trim().regex(/^(\d{12})?$/, "Aadhaar is 12 digits").optional(),
    gstin: z.string().trim().toUpperCase().regex(/^([0-9A-Z]{15})?$/, "GSTIN is 15 letters and digits").optional(),
    pfCode: optionalText(30),
    esiCode: optionalText(30),

    paymentMode: z.enum(SALARY_PAYMENT_MODES).default("BANK"),
    bankName: optionalText(120),
    bankAccountNumber: optionalText(30),
    ifscCode: z.string().trim().toUpperCase().regex(/^([A-Z]{4}0[A-Z0-9]{6})?$/, "IFSC looks like HDFC0001234").optional(),

    defaultDailyWage: money,
    overtimeRateType: z.enum(OVERTIME_RATE_TYPES).default("MULTIPLIER"),
    overtimeMultiplier: z.coerce.number().min(0).max(10).default(2),
    overtimeRatePerHour: money,
    minOvertimeMinutes: z.coerce.number().int().min(0).max(600).default(0),
    weeklyOffPaid: z.coerce.boolean().default(false),
    holidayPaid: z.coerce.boolean().default(false),
    sandwichRule: z.enum(LABOUR_SANDWICH_RULES).default("NONE"),
    notes,
    status,
  },
  refine: dateOrder("contractStartDate", "contractEndDate", "Contract end is before its start"),
  searchFields: ["name", "contractorCode", "firmName", "phone", "labourLicenceNumber"],
  filterFields: { contractorCode: "contractorCode", name: "name", firmName: "firmName", phone: "phone", contractStatus: "contractStatus" },
  refFilters: { parent: { path: "parentContractorId", model: Contractor, field: "name" } },
  sortableFields: ["contractorCode", "name", "firmName", "contractStartDate", "contractEndDate", "createdAt"],
  defaultSort: "contractorCode",
  defaultSortDir: "asc",
  validateCreate: async (ctx, _side, input) => assertContractorParent(ctx.businessId, input.parentContractorId),
  validateUpdate: async (ctx, _side, before, input) => {
    if (input.parentContractorId !== undefined) await assertContractorParent(ctx.businessId, input.parentContractorId, before._id);
  },
  toDocument: documentConverter({
    money: ["defaultDailyWage", "overtimeRatePerHour"],
    refs: ["parentContractorId", "supervisorEmployeeId", "departmentId", "shiftId", "salaryStructureId", "branchId"],
    dates: ["dateOfBirth", "contractStartDate", "contractEndDate", "licenceValidUpto"],
  }),
});

const contractWorkers = define("hr-contract-workers", "Contract worker", {
  model: ContractWorker,
  autoCode: { field: "workerCode", prefix: "WRK", entityType: "HR_CONTRACT_WORKER" },
  fields: {
    workerCode: optionalCode,
    name: z.string().trim().min(2).max(150),
    phone: phoneSchema("Enter the mobile number"),
    emergencyPhone: optionalPhoneSchema(),
    contractorIds: z
      .array(z.string().trim().regex(objectIdString, "Choose a contractor"))
      .min(1, "Choose at least one contractor")
      .max(50)
      .transform((ids) => [...new Set(ids)]),
    gender: z.enum([...GENDERS_HR, ""]).default(""),
    fatherOrSpouseName: optionalText(150),
    dateOfBirth: optionalDate,
    address: optionalText(500),
    aadhaarNumber: z.string().trim().regex(/^(\d{12})?$/, "Aadhaar is 12 digits").optional(),
    skillCategory: z.enum([...SKILL_CATEGORIES, ""]).default(""),
    dateOfJoining: optionalDate,
    dateOfExit: optionalDate,
    shiftId: optionalRef,
    dailyWage: money,
    overtimeRatePerHour: money,
    notes,
    status,
  },
  refine: dateOrder("dateOfJoining", "dateOfExit", "Exit date is before the joining date"),
  searchFields: ["name", "workerCode", "phone", "emergencyPhone", "aadhaarNumber"],
  filterFields: { workerCode: "workerCode", name: "name", phone: "phone", skillCategory: "skillCategory" },
  refFilters: { contractor: { path: "contractorIds", model: Contractor, field: "name" } },
  sortableFields: ["workerCode", "name", "dateOfJoining", "createdAt"],
  defaultSort: "workerCode",
  defaultSortDir: "asc",
  // An edit drops contractors deleted since the worker was saved: the form can't show them, so they would block every save.
  prepareWrite: async (ctx, input, before) => {
    if (before) await dropDeletedContractors(ctx.businessId, input);
  },
  validateCreate: async (ctx, _side, input) => assertWorkerContractors(ctx.businessId, input.contractorIds),
  validateUpdate: async (ctx, _side, _before, input) => assertWorkerContractors(ctx.businessId, input.contractorIds),
  toDocument: documentConverter({
    money: ["dailyWage", "overtimeRatePerHour"],
    refs: ["shiftId"],
    refArrays: ["contractorIds"],
    dates: ["dateOfBirth", "dateOfJoining", "dateOfExit"],
  }),
});

/* ------------------------------------------------------------------ */
/* Talent & assets                                                     */
/* ------------------------------------------------------------------ */

const jobOpenings = define("hr-job-openings", "Job opening", {
  model: JobOpening,
  autoCode: { field: "code", prefix: "JOB", entityType: "HR_JOB_OPENING" },
  fields: {
    code: optionalCode,
    title: z.string().trim().min(2).max(150),
    departmentId: optionalRef,
    designationId: optionalRef,
    positions: z.coerce.number().int().min(1).max(1000).default(1),
    location: optionalText(120),
    employmentType: z.enum(EMPLOYMENT_TYPES).default("FULL_TIME"),
    experience: optionalText(60),
    budgetCtc: money,
    openingStatus: z.enum(OPENING_STATUSES).default("OPEN"),
    closingDate: optionalDate,
    description: optionalText(5000),
    status,
  },
  searchFields: ["title", "code", "location"],
  filterFields: { code: "code", title: "title", openingStatus: "openingStatus" },
  sortableFields: ["code", "title", "closingDate", "createdAt"],
  defaultSort: "createdAt",
  defaultSortDir: "desc",
  toDocument: documentConverter({ money: ["budgetCtc"], refs: ["departmentId", "designationId"], dates: ["closingDate"] }),
});

const candidates = define("hr-candidates", "Candidate", {
  model: Candidate,
  autoCode: { field: "code", prefix: "CAN", entityType: "HR_CANDIDATE" },
  fields: {
    code: optionalCode,
    name: z.string().trim().min(2).max(150),
    email: optionalEmail,
    phone: optionalPhoneSchema(),
    jobOpeningId: optionalRef,
    stage: z.enum(CANDIDATE_STAGES).default("APPLIED"),
    source: optionalText(60),
    currentCompany: optionalText(150),
    experienceYears: z.coerce.number().min(0).max(60).default(0),
    currentCtc: money,
    expectedCtc: money,
    noticePeriodDays: z.coerce.number().int().min(0).max(365).default(0),
    interviewDate: optionalDate,
    resumeUrl: optionalText(500),
    notes,
    status,
  },
  searchFields: ["name", "code", "email", "phone", "currentCompany"],
  filterFields: { code: "code", name: "name", stage: "stage", email: "email" },
  sortableFields: ["code", "name", "stage", "interviewDate", "createdAt"],
  defaultSort: "createdAt",
  defaultSortDir: "desc",
  toDocument: documentConverter({ money: ["currentCtc", "expectedCtc"], refs: ["jobOpeningId"], dates: ["interviewDate"] }),
});

const assets = define("hr-assets", "Asset", {
  model: HrAsset,
  autoCode: { field: "assetTag", prefix: "AST", entityType: "HR_ASSET" },
  fields: {
    assetTag: optionalCode,
    name: z.string().trim().min(2).max(150),
    category: optionalText(60),
    serialNumber: optionalText(80),
    purchaseDate: optionalDate,
    condition: z.enum(ASSET_CONDITIONS).default("GOOD"),
    // Who holds it is set by Asset Allocation and Return Assets, not by this form.
    assetStatus: z.enum(ASSET_STATUSES).default("AVAILABLE"),
    value: money,
    notes,
    status,
  },
  searchFields: ["name", "assetTag", "serialNumber", "category"],
  filterFields: { assetTag: "assetTag", name: "name", category: "category", assetStatus: "assetStatus" },
  refFilters: { holder: { path: "employeeId", model: Employee, field: "name" } },
  sortableFields: ["assetTag", "name", "category", "assignedDate", "purchaseDate", "createdAt"],
  defaultSort: "assetTag",
  defaultSortDir: "asc",
  beforeList: syncLegacyAssets,
  validateCreate: async (_ctx, _side, input) => assertStatusChange({ assetStatus: "AVAILABLE" }, input.assetStatus),
  validateUpdate: async (_ctx, _side, before, input) => assertStatusChange({ assetStatus: before.assetStatus ?? "AVAILABLE" }, input.assetStatus),
  toDocument: documentConverter({ money: ["value"], dates: ["purchaseDate"] }),
});

const appraisals = define("hr-appraisals", "Appraisal", {
  model: Appraisal,
  autoCode: { field: "code", prefix: "APR", entityType: "HR_APPRAISAL" },
  fields: {
    code: optionalCode,
    employeeId: z.string().trim().min(1, "Choose the employee"),
    reviewerId: optionalRef,
    period: z.string().trim().min(2).max(60),
    stage: z.enum(APPRAISAL_STAGES).default("DRAFT"),
    goals: optionalText(5000),
    selfRating: z.coerce.number().min(0).max(5).default(0),
    managerRating: z.coerce.number().min(0).max(5).default(0),
    strengths: optionalText(3000),
    improvements: optionalText(3000),
    recommendedIncrementPercent: z.coerce.number().min(0).max(100).default(0),
    notes,
    status,
  },
  searchFields: ["code", "period"],
  filterFields: { code: "code", period: "period", stage: "stage" },
  sortableFields: ["code", "period", "managerRating", "createdAt"],
  defaultSort: "createdAt",
  defaultSortDir: "desc",
  toDocument: documentConverter({ refs: ["employeeId", "reviewerId"] }),
});

/* ------------------------------------------------------------------ */
/* Letters                                                             */
/* ------------------------------------------------------------------ */

/**
 * Letter templates (src/lib/hr/letters.ts): the designer's HTML is cleaned
 * here, on every save, so only formatting is ever stored. Images are uploaded
 * on their own (/api/hr/letter-templates/:id/images/:slot).
 */
const letterTemplates = define("hr-letter-templates", "Letter template", {
  model: LetterTemplate,
  fields: {
    code: z.string({ error: "Enter the template code" }).trim().toUpperCase().min(1, "Enter the template code").max(30),
    name: z.string({ error: "Enter the template name" }).trim().min(2).max(120),
    letterType: z.enum(LETTER_TYPES, { error: "Choose the letter type" }),
    body: z
      .string({ error: "Design the letter" })
      .max(500_000, "The letter is too long")
      .transform(sanitizeLetterHtml)
      .refine((v) => htmlText(v) !== "", "Design the letter: the template is empty"),
    status,
  },
  searchFields: ["code", "name"],
  filterFields: { code: "code", name: "name", letterType: "letterType" },
  sortableFields: ["code", "name", "letterType", "createdAt"],
  defaultSort: "name",
  defaultSortDir: "asc",
});

/* ------------------------------------------------------------------ */
/* Payroll                                                             */
/* ------------------------------------------------------------------ */

/** Variable pay components, with their own permissions. */
const payComponents: ResourceDefinition = {
  ...define("hr-pay-components", "Pay component", {
    model: PayComponent,
    fields: {
      code: z.string().trim().toUpperCase().regex(/^[A-Z0-9_]{2,12}$/, "2–12 letters, digits or _"),
      name: z.string().trim().min(2).max(60),
      kind: z.enum(PAY_COMPONENT_KINDS).default("EARNING"),
      esiApplicable: z.coerce.boolean().default(true),
      description: optionalText(300),
      status,
    },
    searchFields: ["code", "name"],
    filterFields: { code: "code", name: "name", kind: "kind" },
    sortableFields: ["code", "name", "kind", "createdAt"],
    defaultSort: "code",
    defaultSortDir: "asc",
    validateCreate: async (ctx, _side, input) => assertNotHeadCode(ctx.businessId, input.code),
    validateUpdate: async (ctx, _side, _before, input) => assertNotHeadCode(ctx.businessId, input.code),
  }),
  permissions: permissionsFor("hr-pay-components"),
};

const incentiveSlab = z.object({
  minValue: z.coerce.number().min(0, "Can't be negative").max(366),
  incentiveDays: z.coerce.number().min(0, "Can't be negative").max(60, "At most 60 days"),
});

/** Slabs of an incentive matrix: each starts at its own value. */
const incentiveSlabs = z
  .array(incentiveSlab)
  .min(1, "Add at least one slab")
  .max(30)
  .superRefine((rows, ctx) => {
    const seen = new Set<number>();
    rows.forEach((r, i) => {
      if (seen.has(r.minValue)) ctx.addIssue({ code: "custom", path: [i, "minValue"], message: "Two slabs start at the same value" });
      seen.add(r.minValue);
    });
  });

/** Contract workers' incentive: days worked → extra days' wages, paid with the chosen month's labour wages. */
const labourIncentiveMatrices = define("hr-labour-incentive-matrices", "Labour incentive matrix", {
  model: LabourIncentiveMatrix,
  autoCode: { field: "code", prefix: "LIM", entityType: "HR_LABOUR_INCENTIVE_MATRIX" },
  fields: {
    code: optionalCode,
    name: z.string().trim().min(2).max(100),
    period: z.enum(LABOUR_INCENTIVE_PERIODS).default("MONTH"),
    basis: z.enum(LABOUR_INCENTIVE_BASES).default("DAYS"),
    slabs: incentiveSlabs,
    contractorIds: z
      .array(z.string().trim().regex(objectIdString, "Choose a contractor"))
      .max(200)
      .default([])
      .transform((ids) => [...new Set(ids)]),
    countWeeklyOff: z.coerce.boolean().default(false),
    countHoliday: z.coerce.boolean().default(false),
    payoutMonth: z.coerce.number().int().min(PAYOUT_SAME_MONTH).max(PAYOUT_NEXT_MONTH).default(PAYOUT_SAME_MONTH),
    description: optionalText(500),
    status,
  },
  refine: (v, ctx) => {
    const top = Math.max(0, ...((v.slabs as { minValue: number }[] | undefined) ?? []).map((r) => r.minValue));
    if (v.basis === "PERCENT" && top > 100) ctx.addIssue({ code: "custom", path: ["slabs"], message: "Percentage slabs go up to 100" });
    if (v.basis === "DAYS" && v.period === "MONTH" && top > 31) ctx.addIssue({ code: "custom", path: ["slabs"], message: "A month has at most 31 days" });
  },
  searchFields: ["code", "name"],
  filterFields: { code: "code", name: "name" },
  sortableFields: ["code", "name", "createdAt"],
  defaultSort: "name",
  defaultSortDir: "asc",
  validateCreate: async (ctx, _side, input) => assertWorkerContractors(ctx.businessId, input.contractorIds),
  validateUpdate: async (ctx, _side, _before, input) => assertWorkerContractors(ctx.businessId, input.contractorIds),
  toDocument: documentConverter({ refArrays: ["contractorIds"] }),
});

/** Attendance incentive matrices, with their own permissions. */
const incentiveMatrices: ResourceDefinition = {
  ...define("hr-incentive-matrices", "Incentive matrix", {
    model: IncentiveMatrix,
    autoCode: { field: "code", prefix: "INC", entityType: "HR_INCENTIVE_MATRIX" },
    fields: {
      code: optionalCode,
      name: z.string().trim().min(2).max(100),
      period: z.enum(INCENTIVE_PERIODS).default("CALENDAR_YEAR"),
      basis: z.enum(INCENTIVE_BASES).default("DAYS"),
      // Checked on the array itself so edits are held to it too (refine runs on create only).
      slabs: incentiveSlabs,
      countOnDuty: z.coerce.boolean().default(true),
      countUnmarked: z.coerce.boolean().default(true),
      countPaidLeave: z.coerce.boolean().default(false),
      salaryBasis: z.enum(INCENTIVE_SALARY_BASES).default("GROSS"),
      dayDivisor: z.coerce.number().int().min(1).max(31).default(30),
      payoutMonth: z.coerce.number().int().min(1).max(12).default(1),
      description: optionalText(500),
      status,
    },
    refine: (v, ctx) => {
      if (v.basis === "PERCENT" && Array.isArray(v.slabs) && (v.slabs as { minValue: number }[]).some((r) => r.minValue > 100)) {
        ctx.addIssue({ code: "custom", path: ["slabs"], message: "Percentage slabs go up to 100" });
      }
    },
    searchFields: ["code", "name"],
    filterFields: { code: "code", name: "name" },
    sortableFields: ["code", "name", "createdAt"],
    defaultSort: "name",
    defaultSortDir: "asc",
  }),
  permissions: permissionsFor("hr-incentive-matrices"),
};

const structureLine = z.object({
  // A built-in head or an added head's code (checked against Salary Heads on save).
  component: z.string({ error: "Choose a head" }).trim().toUpperCase().regex(HEAD_CODE_PATTERN, "Choose a head"),
  calcType: z.enum(STRUCTURE_CALC_TYPES),
  value: z.coerce.number().min(0, "Can't be negative").max(10_000_000).default(0),
});

/** Salary structures (HR Settings → Payroll), with their own permissions. */
const salaryStructures: ResourceDefinition = {
  ...define("hr-salary-structures", "Salary structure", {
    model: SalaryStructure,
    autoCode: { field: "code", prefix: "SAL", entityType: "HR_SALARY_STRUCTURE" },
    fields: {
      code: optionalCode,
      name: z.string().trim().min(2).max(100),
      description: optionalText(500),
      roundingDecimals: z.coerce.number().int().refine((v) => v === 0 || v === 2, "0 or 2").default(0),
      // Checked on the array itself so edits are held to it too.
      lines: z
        .array(structureLine)
        .min(1, "Add at least one salary head")
        .max(30)
        .superRefine((rows, ctx) => {
          for (const [i, message] of structureProblems(rows as StructureLine[])) ctx.addIssue({ code: "custom", path: i === null ? [] : [i, "value"], message });
        }),
      status,
    },
    searchFields: ["code", "name"],
    filterFields: { code: "code", name: "name" },
    sortableFields: ["code", "name", "createdAt"],
    defaultSort: "name",
    defaultSortDir: "asc",
    validateCreate: async (ctx, _side, input) => assertStructureHeads(ctx.businessId, input.lines),
    validateUpdate: async (ctx, _side, _before, input) => {
      if (input.lines !== undefined) await assertStructureHeads(ctx.businessId, input.lines);
    },
  }),
  permissions: permissionsFor("hr-salary-structures"),
};

/** Salary heads added on top of the built-in five (HR Settings → Payroll), with their own permissions. */
const salaryHeads: ResourceDefinition = {
  ...define("hr-salary-heads", "Salary head", {
    model: SalaryHead,
    fields: {
      code: z.string().trim().toUpperCase().regex(HEAD_CODE_PATTERN, "2–12 capitals, digits or _, starting with a letter"),
      name: z.string().trim().min(2).max(60),
      esiApplicable: z.coerce.boolean().default(true),
      pfApplicable: z.coerce.boolean().default(false),
      sortOrder: z.coerce.number().int().min(0).max(999).default(0),
      description: optionalText(300),
      status,
    },
    searchFields: ["code", "name"],
    filterFields: { code: "code", name: "name" },
    sortableFields: ["sortOrder", "code", "name", "createdAt"],
    defaultSort: "sortOrder",
    defaultSortDir: "asc",
    validateCreate: async (ctx, _side, input) => assertHeadCode(ctx.businessId, input.code),
    validateUpdate: async (ctx, _side, before, input) => assertHeadCode(ctx.businessId, input.code, before),
  }),
  permissions: permissionsFor("hr-salary-heads"),
};

/** Professional-tax slabs; once any is active, payroll takes PT from them. */
const ptSlabs: ResourceDefinition = {
  ...define("hr-pt-slabs", "PT slab", {
    model: PtSlab,
    fields: {
      state: z.string().trim().min(2).max(60),
      minGross: money,
      maxGross: money,
      amount: money,
      februaryAmount: money,
      description: optionalText(300),
      status,
    },
    refine: (v, ctx) => {
      const max = Number(v.maxGross ?? 0);
      if (max > 0 && max < Number(v.minGross ?? 0)) ctx.addIssue({ code: "custom", path: ["maxGross"], message: "Upper limit is below the lower limit" });
    },
    searchFields: ["state", "description"],
    filterFields: { state: "state" },
    sortableFields: ["state", "minGross", "createdAt"],
    defaultSort: "minGross",
    defaultSortDir: "asc",
    toDocument: documentConverter({ money: ["minGross", "maxGross", "amount", "februaryAmount"] }),
  }),
  permissions: permissionsFor("hr-pt-slabs"),
};

/** One live declaration per employee and financial year. */
async function assertOneDeclaration(ctx: { businessId: Types.ObjectId }, employeeId: unknown, financialYear: unknown, exceptId?: unknown) {
  if (!employeeId || !financialYear) return;
  const clash = await TaxDeclaration.findOne({
    businessId: ctx.businessId,
    employeeId,
    financialYear: Number(financialYear),
    deletedAt: null,
    ...(exceptId ? { _id: { $ne: exceptId } } : {}),
  }, { code: 1 }).lean<{ code: string }>();
  if (clash) {
    const fy = Number(financialYear);
    throw AppError.conflict(`This employee already has a declaration for FY ${fy}-${String((fy + 1) % 100).padStart(2, "0")} (${clash.code}). Edit that one.`, "TAX_DECLARATION_EXISTS");
  }
}

/** Income-tax declarations: the regime and, for the old regime, what the employee invests and pays (Payroll → Tax Declarations). */
const taxDeclarations = define("hr-tax-declarations", "Tax declaration", {
  model: TaxDeclaration,
  autoCode: { field: "code", prefix: "ITD", entityType: "HR_TAX_DECLARATION" },
  fields: {
    code: optionalCode,
    employeeId: z.string({ error: "Choose the employee" }).trim().min(1, "Choose the employee"),
    financialYear: z.coerce.number({ error: "Enter the year the financial year starts" }).int().min(2015, "Enter the year the financial year starts, e.g. 2026").max(2100),
    regime: z.enum(TAX_REGIMES).default("NEW"),
    rentPaid: money,
    metroCity: z.coerce.boolean().default(false),
    sec80C: money,
    sec80CCD1B: money,
    sec80D: money,
    sec80E: money,
    sec80G: money,
    sec80TTA: money,
    homeLoanInterest: money,
    otherDeductions: money,
    otherIncome: money,
    previousEmployerSalary: money,
    previousEmployerTds: money,
    verified: z.coerce.boolean().default(false),
    notes,
    status,
  },
  searchFields: ["code"],
  filterFields: { code: "code", regime: "regime" },
  sortableFields: ["code", "financialYear", "createdAt"],
  defaultSort: "createdAt",
  defaultSortDir: "desc",
  validateCreate: async (ctx, _side, input) => assertOneDeclaration(ctx, input.employeeId, input.financialYear),
  validateUpdate: async (ctx, _side, before, input) =>
    assertOneDeclaration(ctx, input.employeeId ?? before.employeeId, input.financialYear ?? before.financialYear, before._id),
  toDocument: documentConverter({
    refs: ["employeeId"],
    money: ["rentPaid", "sec80C", "sec80CCD1B", "sec80D", "sec80E", "sec80G", "sec80TTA", "homeLoanInterest", "otherDeductions", "otherIncome", "previousEmployerSalary", "previousEmployerTds"],
  }),
});

/**
 * Fines and deductions for damage or loss (Code on Wages Sec. 18, 19, 21):
 * the Register of Fines and the Register of Deductions for Damage or Loss read
 * these. A fine is one amount, never in instalments.
 */
const fines = define("hr-fines", "Fine / damage deduction", {
  model: HrFine,
  autoCode: { field: "code", prefix: "FIN", entityType: "HR_FINE" },
  fields: {
    code: optionalCode,
    type: z.enum(FINE_TYPES).default("FINE"),
    employeeId: idRef("Choose the employee"),
    offenceDate: requiredDate,
    particulars: z.string({ error: "Describe the act or omission, or the damage or loss" }).trim().min(1, "Describe the act or omission, or the damage or loss").max(500),
    showCauseGiven: z.coerce.boolean().default(false),
    showCauseDate: optionalDate,
    heardInPresenceOf: optionalText(150),
    wageYear: z.coerce.number({ error: "Enter the wage period's year" }).int().min(2015).max(2100),
    wageMonth: z.coerce.number({ error: "Choose the wage period's month" }).int().min(1).max(12),
    wagesPayable: money,
    amount: moneyStringSchema.refine((v) => Number(v) > 0, "Enter the amount"),
    instalments: z.coerce.number().int().min(1).max(60).default(1),
    realisedOn: optionalDate,
    recoveryDetails: optionalText(500),
    remarks: notes,
    status,
  },
  refine: (v, ctx) => {
    if (v.type === "FINE" && Number(v.instalments ?? 1) > 1) ctx.addIssue({ code: "custom", path: ["instalments"], message: "A fine can't be recovered in instalments (Sec. 19)" });
  },
  searchFields: ["code", "particulars"],
  filterFields: { code: "code", type: "type", wageYear: "wageYear", wageMonth: "wageMonth" },
  sortableFields: ["code", "offenceDate", "wageYear", "createdAt"],
  defaultSort: "offenceDate",
  defaultSortDir: "desc",
  toDocument: documentConverter({ refs: ["employeeId"], money: ["wagesPayable", "amount"], dates: ["offenceDate", "showCauseDate", "realisedOn"] }),
});

export const HR_RESOURCES: Record<string, ResourceDefinition> = {
  "hr-salary-structures": salaryStructures,
  "hr-salary-heads": salaryHeads,
  "hr-pt-slabs": ptSlabs,
  "hr-tax-declarations": taxDeclarations,
  "hr-pay-components": payComponents,
  "hr-incentive-matrices": incentiveMatrices,
  "hr-departments": departments,
  "hr-designations": designations,
  "hr-grades": grades,
  "hr-shifts": shifts,
  "hr-holidays": holidays,
  "hr-holiday-calendars": holidayCalendars,
  "hr-leave-types": leaveTypes,
  "hr-leave-groups": leaveGroups,
  "hr-grade-leave-groups": gradeLeaveGroups,
  "hr-attendance-reasons": attendanceReasons,
  "hr-ot-settings": otSettings,
  "hr-ot-matrices": otMatrices,
  "hr-announcements": announcements,
  "hr-employees": employees,
  "hr-contractors": contractors,
  "hr-contract-workers": contractWorkers,
  "hr-labour-incentive-matrices": labourIncentiveMatrices,
  "hr-job-openings": jobOpenings,
  "hr-candidates": candidates,
  "hr-assets": assets,
  "hr-appraisals": appraisals,
  "hr-letter-templates": letterTemplates,
  "hr-fines": fines,
};
