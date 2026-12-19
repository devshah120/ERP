import { z } from "zod";
import type { FieldConfig } from "@/lib/resources/ui/types";
import { PRINT_DOC_TYPES } from "@/lib/printFormats/catalog";
import { BUILT_IN_HEADS, BUILT_IN_HEAD_KEYS, COMPONENT_LABELS, DEFAULT_BUILT_IN_HEAD_RULES } from "@/lib/hr/salaryStructureMath";

/**
 * Workspace settings, one section per settings screen.
 *
 * Each section is a zod schema (the stored shape, with defaults) plus the
 * form fields that edit it. Stored values are always read back through the
 * schema, so a setting added later simply takes its default for businesses
 * that saved before it existed.
 *
 * Every setting here is read somewhere — `usedBy` on each section says where,
 * and is shown on the screen so nobody has to guess what a switch does.
 */

const days = (def: number) => z.coerce.number().int().min(0).max(3650).default(def);
const text = (max: number) => z.string().trim().max(max).default("");

export const itemSettingsSchema = z.object({
  defaultItemType: z.enum(["FINISHED_GOODS", "RAW_MATERIAL", "CONSUMABLE", "SERVICE"]).default("FINISHED_GOODS"),
  defaultTaxRatePercent: z.coerce.number().min(0).max(100).default(5),
  defaultReorderLevel: z.coerce.number().min(0).default(0),
  defaultGender: z.enum(["NA", "MENS", "WOMENS", "UNISEX", "BOYS", "GIRLS"]).default("NA"),
  defaultCountryOfOrigin: text(100).default("India"),
});

export const salesSettingsSchema = z.object({
  quotationValidityDays: days(15),
  invoiceDueDays: days(30),
  defaultPaymentTerms: text(100),
  defaultNotes: text(2000),
});

export const purchaseSettingsSchema = z.object({
  billDueDays: days(30),
  defaultPaymentTerms: text(100),
  defaultNotes: text(2000),
});

export const posSettingsSchema = z.object({
  defaultWarehouseId: z.string().trim().default(""),
  pricesIncludeTax: z.coerce.boolean().default(true),
  allowNegativeStock: z.coerce.boolean().default(false),
  defaultPaymentMode: z.enum(["CASH", "CARD", "UPI"]).default("CASH"),
  maxManualDiscountPercent: z.coerce.number().min(0).max(100).default(20),
  requireCustomer: z.coerce.boolean().default(false),
  applyAutomaticDiscounts: z.coerce.boolean().default(true),
  receiptHeader: text(500),
  receiptFooter: text(500).default("Thank you for shopping with us!"),
});

export const notificationSettingsSchema = z.object({
  alertReceivables: z.coerce.boolean().default(true),
  alertPendingOrders: z.coerce.boolean().default(true),
  alertInvoiceStatus: z.coerce.boolean().default(true),
  alertTrends: z.coerce.boolean().default(true),
});

/**
 * Chosen layout per document type. A stored value that is no longer offered
 * (layout retired, or never valid) falls back to that type's default rather
 * than failing the whole section.
 */
export const printFormatSettingsSchema = z.object(
  Object.fromEntries(
    PRINT_DOC_TYPES.map((d) => [d.key, z.enum(d.layouts as [string, ...string[]]).default(d.defaultLayout).catch(d.defaultLayout)])
  )
);

/**
 * Attendance Settings (stored under the key "attendance-regularization", which
 * it started as, so saved values, permissions and approval schemes carry on).
 * Three groups, each read where the attendance is written:
 *  - Regularization (correction requests): src/lib/hr/regularization.ts, when a
 *    request is raised and again when it is approved. Defaults keep the rules
 *    that applied before: past days, blank days, weekly offs, holidays and
 *    punch times allowed; future days and half-day-leave days not.
 *  - Basic (half days, backdated marking): src/lib/hr/attendancePolicy.ts, for
 *    HR marking, correction requests and the web punch.
 *  - Shift rounding: src/lib/hr/attendancePolicy.ts, when punch times are read.
 * 0 in a limit means no limit. Every default keeps the behaviour from before
 * the setting existed.
 */
const flag = (def: boolean) => z.coerce.boolean().default(def);
const periodMonths = z.coerce.number().int().refine((n) => [1, 2, 3, 4, 6, 12].includes(n), "Choose 1, 2, 3, 4, 6 or 12").default(1);
const penaltyKind = z.enum(["HALF_ABSENT", "ABSENT"]).default("HALF_ABSENT");

export const attendanceRegularizationSchema = z.object({
  applicable: flag(true),
  pastDaysLimit: days(0),
  futureApplicable: flag(false),
  futureDaysLimit: days(0),
  pastBlankAttendance: flag(true),
  futureBlankAttendance: flag(false),
  allowOnWeeklyOffs: flag(true),
  allowOnHolidays: flag(true),
  maxDaysPerMonth: z.coerce.number().int().min(0).max(31).default(0),
  punchApplicable: flag(true),
  punchPastDaysLimit: days(0),
  applyOnHalfDayLeave: flag(false),
  skipPolicyOnApproval: flag(false),

  // Basic
  allowHalfDay: flag(true),
  markBackdatedApplicable: flag(true),
  markPastDaysLimit: days(0),
  // Overtime Calculation (src/lib/hr/overtime.ts): per day, or the month's total set against the shift's hours.
  overtimeMethod: z.enum(["DAILY", "SUMMARY"]).default("DAILY"),
  // Attendance import (src/lib/hr/attendanceImport.ts): a day with no Status and no In / Out is marked Absent
  // instead of being left as it is.
  importBlankAsAbsent: flag(false),
  // summarizeMonth (src/lib/hr/attendance.ts): someone absent on every working day of a month is not paid that
  // month's weekly offs (they become loss-of-pay days).
  weeklyOffUnpaidIfAbsentMonth: flag(false),

  // Sandwich rule (src/lib/hr/sandwich.ts): weekly offs / holidays with leave or absence on both sides.
  // sandwichLeave: inside one leave request they are leave days too (taken from the balance, marked as leave);
  // sandwichLeaveTypes limits that to some leave types ([] = all). sandwichAbsent: between two days of absence or
  // unpaid leave they are loss of pay (summarizeMonth). Which off days count: sandwichWeeklyOffs, sandwichHolidays.
  sandwichLeave: flag(false),
  sandwichLeaveTypes: z.array(z.string().trim().regex(/^[a-f\d]{24}$/i)).default([]),
  sandwichAbsent: flag(false),
  sandwichWeeklyOffs: flag(true),
  sandwichHolidays: flag(true),

  // Punching (src/lib/hr/attendance.ts, punch): on, every day starts with an In punch even when yesterday's Out was
  // missed; off, the next punch within punchCloseWithinHours of an open In from the day before is its Out (night shifts).
  punchResetOnDayChange: flag(true),
  punchCloseWithinHours: z.coerce.number().int().min(1).max(23).default(16),

  // Leave cancellation (src/lib/hr/leave.ts, cancelLeave): defaults keep today's behaviour — any approved leave can be
  // cancelled, whenever, and its days go back to blank.
  leaveCancelAllowed: flag(true),
  leaveCancelTypes: z.array(z.string().trim().regex(/^[a-f\d]{24}$/i)).default([]),
  leaveCancelPastDaysLimit: days(0),
  leaveCancelDayStatus: z.enum(["NULL", "PRESENT", "ABSENT"]).default("NULL"),

  // Shift rounding (minutes)
  roundBeforeIn: z.coerce.number().int().min(0).max(240).default(0),
  roundAfterIn: z.coerce.number().int().min(0).max(240).default(0),
  roundBeforeOut: z.coerce.number().int().min(0).max(240).default(0),
  roundAfterOut: z.coerce.number().int().min(0).max(240).default(0),

  // Late coming and early leaving (src/lib/hr/attendancePenalties.ts). Both rules count from this date.
  penaltiesFrom: z.string().trim().regex(/^(\d{4}-\d{2}-\d{2})?$/, "Enter a date").default(""),
  // Late coming: a day is late past Threshold 1 minutes (after the shift's grace); every N such days in a period costs the penalty.
  // Tolerance: a day later than Threshold 2 minutes costs its own penalty at once.
  lateActivate: flag(false),
  lateThreshold1: days(0),
  lateOccurrences: days(0),
  latePeriodMonths: periodMonths,
  latePeriodStartMonth: z.coerce.number().int().min(1).max(12).default(1),
  latePenalty: penaltyKind,
  lateToleranceActivate: flag(false),
  lateThreshold2: days(0),
  lateTolerancePenalty: penaltyKind,
  // Early leaving: the same, for minutes the check-out is before the shift's end.
  earlyActivate: flag(false),
  earlyThreshold1: days(0),
  earlyOccurrences: days(0),
  earlyPeriodMonths: periodMonths,
  earlyPeriodStartMonth: z.coerce.number().int().min(1).max(12).default(1),
  earlyPenalty: penaltyKind,
  earlyToleranceActivate: flag(false),
  earlyThreshold2: days(0),
  earlyTolerancePenalty: penaltyKind,
});

/** Dashboard insight keys each notification switch controls. */
export const NOTIFICATION_INSIGHTS: Record<keyof z.infer<typeof notificationSettingsSchema>, string[]> = {
  alertReceivables: ["receivables-aging", "collection"],
  alertPendingOrders: ["pending-orders"],
  alertInvoiceStatus: ["invoice-status"],
  alertTrends: ["sales-vs-purchase", "revenue-trend", "top-customers", "top-products"],
};

/**
 * Payroll Settings. Read by src/lib/hr/payrollSettings.ts (salary split,
 * payroll generation and approval), the payslip PDF and the employee form
 * (defaults and mandatory fields). Defaults keep payroll behaving as it did
 * before this screen existed.
 */
export const hrPayrollSettingsSchema = z.object({
  salaryAmountBasis: z.enum(["MONTHLY", "ANNUAL"]).default("MONTHLY"),
  restrictIfPfAccountMissing: flag(false),
  restrictIfLeavesPending: flag(false),
  showBankNameOnPayslip: flag(true),
  reportingManagerMandatory: flag(false),
  defaultPfApplicable: flag(true),
  defaultEsiApplicable: flag(false),
  defaultPtApplicable: flag(true),
  // Establishment details printed at the top of every compliance register and form (src/lib/hr/registerPdf.ts).
  establishmentName: text(200),
  establishmentAddress: text(500),
  establishmentLin: text(40),
  establishmentRegistrationNo: text(80),
  establishmentPfCode: text(40),
  establishmentEsicCode: text(40),
  establishmentPan: text(20),
  establishmentTan: text(20),
  establishmentNature: text(120),
  principalEmployer: text(300),
  establishmentLocation: text(200),
  signatoryName: text(120),
  signatoryDesignation: text(120),
});

const percent = (def: number) => z.coerce.number().min(0, "Can't be negative").max(100, "At most 100").default(def);
const rupees = (def: number) => z.coerce.number().min(0, "Can't be negative").max(10_000_000).default(def);

/** PF Settings: read by payroll (src/lib/hr/payrollSettings.ts → computePayslip). Defaults are 12% on wages up to ₹15,000, the statutory ceiling until 16 September 2026 (₹25,000 since); raising it is left to the workspace. */
export const hrPfSettingsSchema = z.object({
  pfApplicable: flag(true),
  employeeRate: percent(12),
  employerRate: percent(12),
  wageCeiling: rupees(15000),
  capAtCeiling: flag(true),
});

/** ESIC Settings: read by payroll. Defaults are 0.75% / 3.25% for a gross up to ₹21,000. */
export const hrEsicSettingsSchema = z.object({
  esicApplicable: flag(true),
  /** GROSS: limit and ESI on gross (the law); BASIC: both on basic alone. */
  esiOn: z.enum(["GROSS", "BASIC"]).default("GROSS"),
  grossLimit: rupees(21000),
  employeeRate: percent(0.75),
  employerRate: percent(3.25),
});

/**
 * Built-in Salary Heads: per head (`basic`, `hra`, `conv`, `special`, `other`) its payslip name and whether it is in
 * PF / ESI wages. Read by payroll through builtInHeadRules(); the defaults are how payroll always worked.
 */
export const hrBuiltInHeadsSchema = z.object(
  Object.fromEntries(
    BUILT_IN_HEADS.flatMap((c) => {
      const k = BUILT_IN_HEAD_KEYS[c];
      const d = DEFAULT_BUILT_IN_HEAD_RULES[c];
      return [
        [`${k}Name`, z.string().trim().min(2, "At least 2 characters").max(60).default(d.label)],
        [`${k}Pf`, flag(d.pfApplicable)],
        [`${k}Esi`, flag(d.esiApplicable)],
      ];
    })
  )
);

export interface SettingsSection {
  key: string;
  title: string;
  description: string;
  usedBy: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  schema: z.ZodObject<any>;
  fields: FieldConfig[];
  /** Permission that shows the screen in the menu (reading the values needs only a sign-in: forms pre-fill from them). */
  viewPermission: string;
  /** Permission to change it. */
  editPermission: string;
  /** Where the screen's back link goes, when not the Settings page. */
  back?: { href: string; label: string };
  /** Collapsible groups (accordion), each listing its field names; without them the fields show as one form. */
  groups?: { title: string; description?: string; fields: string[] }[];
  /** Show the groups as tabs (one at a time, like a tabbed policy screen) instead of an accordion. */
  tabs?: boolean;
  /** Checks that span several fields, run (after the schema) before saving or holding the change for approval; returns the problems found. */
  validate?: (value: Record<string, unknown>) => { field: string; message: string }[];
  /** Key into PAYROLL_HELP (src/lib/hr/payrollHelp.ts) for the "How this works" panel. */
  help?: string;
}

const ITEM_TYPES = [
  { value: "FINISHED_GOODS", label: "Finished goods" },
  { value: "RAW_MATERIAL", label: "Raw material" },
  { value: "CONSUMABLE", label: "Consumable" },
  { value: "SERVICE", label: "Service" },
];

const GENDERS = [
  { value: "NA", label: "Not applicable" },
  { value: "MENS", label: "Mens" },
  { value: "WOMENS", label: "Womens" },
  { value: "UNISEX", label: "Unisex" },
  { value: "BOYS", label: "Boys" },
  { value: "GIRLS", label: "Girls" },
];

const MONTH_OPTIONS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"].map((label, i) => ({ value: String(i + 1), label }));
const PENALTY_OPTIONS = [
  { value: "HALF_ABSENT", label: "Half absent (half a loss-of-pay day)" },
  { value: "ABSENT", label: "Absent (one loss-of-pay day)" },
];

/** The form fields of a late-coming ("late") or early-leaving ("early") rule: each box switches on the fields under it. */
function penaltyFields(p: "late" | "early"): FieldConfig[] {
  const late = p === "late";
  return [
    { name: `${p}Activate`, label: late ? "Activate late marking policy" : "Activate early leaving policy", type: "checkbox", fullWidth: true, hint: late ? "Late days add up to loss-of-pay days" : "Early check-outs add up to loss-of-pay days" },
    { name: `${p}Threshold1`, label: late ? "Threshold 1 (minutes)" : "Max early allowed (minutes)", type: "number", hint: late ? "A day is late when it is later than this, after the shift's grace" : "A day counts when the check-out is earlier than the shift's end by more than this", showWhen: { field: `${p}Activate`, values: ["true"] } },
    { name: `${p}Occurrences`, label: "No. of occurrences", type: "number", hint: "Every this many days in a period earn one penalty", showWhen: { field: `${p}Activate`, values: ["true"] } },
    { name: `${p}PeriodMonths`, label: "Threshold count for penalty (months)", type: "select", defaultValue: "1", options: [1, 2, 3, 4, 6, 12].map((n) => ({ value: String(n), label: String(n) })), hint: "How long a period is", showWhen: { field: `${p}Activate`, values: ["true"] } },
    { name: `${p}PeriodStartMonth`, label: "Period starts from", type: "select", defaultValue: "1", options: MONTH_OPTIONS, hint: "The month the first period begins; later periods follow", showWhen: { field: `${p}Activate`, values: ["true"] } },
    { name: `${p}Penalty`, label: "Penalty", type: "select", defaultValue: "HALF_ABSENT", options: PENALTY_OPTIONS, showWhen: { field: `${p}Activate`, values: ["true"] } },
    { name: `${p}ToleranceActivate`, label: late ? "Activate late coming tolerance" : "Activate early leaving tolerance", type: "checkbox", fullWidth: true, hint: "Penalize a very bad day at once, without waiting for the count" },
    { name: `${p}Threshold2`, label: late ? "Threshold 2 (minutes)" : "Tolerance limit (minutes)", type: "number", hint: "A day beyond this costs its own penalty and is not counted above", showWhen: { field: `${p}ToleranceActivate`, values: ["true"] } },
    { name: `${p}TolerancePenalty`, label: "Tolerance penalty", type: "select", defaultValue: "HALF_ABSENT", options: PENALTY_OPTIONS, showWhen: { field: `${p}ToleranceActivate`, values: ["true"] } },
  ];
}

export const SETTINGS_SECTIONS: Record<string, SettingsSection> = {
  items: {
    key: "items",
    viewPermission: "settings-items.view",
    editPermission: "settings-items.edit",
    title: "Item Settings",
    description: "Starting values for every new product, so the common case needs no typing.",
    usedBy: "Pre-filled on the New product form. Existing products are not changed.",
    schema: itemSettingsSchema,
    fields: [
      { name: "defaultItemType", label: "Default item type", type: "select", options: ITEM_TYPES },
      { name: "defaultTaxRatePercent", label: "Default GST rate %", type: "number" },
      { name: "defaultReorderLevel", label: "Default reorder level", type: "number", hint: "Stock at or below this shows as low" },
      { name: "defaultGender", label: "Default gender", type: "select", options: GENDERS },
      { name: "defaultCountryOfOrigin", label: "Default country of origin", type: "text" },
    ],
  },
  sales: {
    key: "sales",
    viewPermission: "settings-sales.view",
    editPermission: "settings-sales.edit",
    title: "Sales Settings",
    description: "Defaults applied when a new quotation, order or invoice is started.",
    usedBy:
      "Pre-filled on new sales documents: quotation validity, invoice due date, payment terms and notes. The default Sales Terms & Conditions template is added too.",
    schema: salesSettingsSchema,
    fields: [
      { name: "quotationValidityDays", label: "Quotations valid for (days)", type: "number" },
      { name: "invoiceDueDays", label: "Invoices due after (days)", type: "number" },
      { name: "defaultPaymentTerms", label: "Default payment terms", type: "text", placeholder: "Net 30" },
      { name: "defaultNotes", label: "Default notes", type: "textarea", fullWidth: true },
    ],
  },
  purchase: {
    key: "purchase",
    viewPermission: "settings-purchase.view",
    editPermission: "settings-purchase.edit",
    title: "Purchase Settings",
    description: "Defaults applied when a new purchase order or supplier bill is started.",
    usedBy: "Pre-filled on new purchase documents, along with the default Purchase Terms & Conditions template.",
    schema: purchaseSettingsSchema,
    fields: [
      { name: "billDueDays", label: "Supplier bills due after (days)", type: "number" },
      { name: "defaultPaymentTerms", label: "Default payment terms", type: "text", placeholder: "Net 45" },
      { name: "defaultNotes", label: "Default notes", type: "textarea", fullWidth: true },
    ],
  },
  pos: {
    key: "pos",
    viewPermission: "settings-pos.view",
    editPermission: "settings-pos.edit",
    title: "POS Settings",
    description: "How the billing counter behaves.",
    usedBy: "Read by Open Register on every sale and by the printed receipt.",
    schema: posSettingsSchema,
    fields: [
      {
        name: "defaultWarehouseId",
        label: "Sell from warehouse",
        type: "reference",
        reference: { resource: "warehouses", labelField: "name" },
        hint: "Pre-selected when a register is opened",
      },
      {
        name: "defaultPaymentMode",
        label: "Default payment mode",
        type: "select",
        options: [
          { value: "CASH", label: "Cash" },
          { value: "CARD", label: "Card" },
          { value: "UPI", label: "UPI" },
        ],
      },
      { name: "maxManualDiscountPercent", label: "Maximum manual discount %", type: "number", hint: "Per line, entered by the cashier" },
      { name: "pricesIncludeTax", label: "Selling prices include GST (MRP pricing)", type: "checkbox", fullWidth: true },
      { name: "applyAutomaticDiscounts", label: "Apply active Discounts automatically", type: "checkbox", fullWidth: true },
      { name: "allowNegativeStock", label: "Allow billing items that show no stock", type: "checkbox", fullWidth: true },
      { name: "requireCustomer", label: "Require a customer on every bill", type: "checkbox", fullWidth: true },
      { name: "receiptHeader", label: "Receipt header", type: "textarea", fullWidth: true, hint: "Printed under the business name" },
      { name: "receiptFooter", label: "Receipt footer", type: "textarea", fullWidth: true },
    ],
  },
  "print-formats": {
    key: "print-formats",
    viewPermission: "settings-print-formats.view",
    editPermission: "settings-print-formats.edit",
    title: "Print Formats",
    description: "Pick the layout used when printing each document type.",
    usedBy: "The POS receipt, POS bill reprints and the Print screen of every sales and purchase document.",
    schema: printFormatSettingsSchema,
    // Edited on its own screen (settings/print-formats), not the generic form.
    fields: [],
  },
  notifications: {
    key: "notifications",
    viewPermission: "settings-notifications.view",
    editPermission: "settings-notifications.edit",
    title: "Notifications",
    description: "Which findings appear under the bell in the header.",
    usedBy: "Filters the alerts in the header bell. The dashboard itself still shows every finding.",
    schema: notificationSettingsSchema,
    fields: [
      { name: "alertReceivables", label: "Overdue receivables and slow collections", type: "checkbox", fullWidth: true },
      { name: "alertPendingOrders", label: "Orders waiting to be delivered", type: "checkbox", fullWidth: true },
      { name: "alertInvoiceStatus", label: "Unpaid and partly paid invoices", type: "checkbox", fullWidth: true },
      { name: "alertTrends", label: "Sales trends and concentration warnings", type: "checkbox", fullWidth: true },
    ],
  },
  "attendance-regularization": {
    key: "attendance-regularization",
    viewPermission: "hr-attendance-regularization.view",
    editPermission: "hr-attendance-regularization.edit",
    title: "Attendance Settings",
    description: "One place for the attendance rules: what HR may mark, which days employees may ask to correct, and how punch times are rounded.",
    usedBy:
      "Basic: HR's daily and monthly attendance sheets, correction requests and the web punch. Import & month rules: the attendance import, and the attendance register, payroll and F&F. Regularization: checked when an employee raises a correction request and again when a manager or HR approves it (limits count days back or ahead from the day it is raised). Shift rounding: when check-in and check-out times are read, before late minutes, hours worked and overtime are worked out. Late coming and Early leaving: turned into loss-of-pay days in the attendance register, payroll and full and final settlement, from the \"Rules apply from\" date. 0 in a limit means no limit.",
    schema: attendanceRegularizationSchema,
    back: { href: "/hr/attendance", label: "Daily attendance" },
    tabs: true,
    validate: (v) => {
      const issues: { field: string; message: string }[] = [];
      const on = (k: string) => Boolean(v[k]);
      if ((on("lateActivate") || on("lateToleranceActivate") || on("earlyActivate") || on("earlyToleranceActivate")) && !v.penaltiesFrom) {
        issues.push({ field: "penaltiesFrom", message: "Choose the date these rules start from" });
      }
      for (const p of ["late", "early"]) {
        if (on(`${p}Activate`) && !(Number(v[`${p}Occurrences`]) >= 1)) issues.push({ field: `${p}Occurrences`, message: "Enter how many days earn a penalty (1 or more)" });
        if (on(`${p}ToleranceActivate`) && !(Number(v[`${p}Threshold2`]) >= 1)) issues.push({ field: `${p}Threshold2`, message: "Enter the minutes (1 or more)" });
      }
      return issues;
    },
    groups: [
      { title: "Basic", description: "What attendance may be marked.", fields: ["allowHalfDay", "markBackdatedApplicable", "markPastDaysLimit", "overtimeMethod"] },
      {
        title: "Import & month rules",
        description: "How an uploaded attendance sheet reads blank days, and when weekly offs are not paid.",
        fields: ["importBlankAsAbsent", "weeklyOffUnpaidIfAbsentMonth"],
      },
      {
        title: "Sandwich rule",
        description: "Weekly offs and holidays with leave or absence on both sides (e.g. leave on Friday and Monday) count as leave or loss of pay too.",
        fields: ["sandwichLeave", "sandwichLeaveTypes", "sandwichAbsent", "sandwichWeeklyOffs", "sandwichHolidays"],
      },
      {
        title: "Punching",
        description: "What happens when someone checks in and forgets to check out (web and mobile punch).",
        fields: ["punchResetOnDayChange", "punchCloseWithinHours"],
      },
      {
        title: "Regularization",
        description: "Which days employees may ask to have corrected, and how many.",
        fields: [
          "applicable",
          "pastDaysLimit",
          "maxDaysPerMonth",
          "futureApplicable",
          "futureDaysLimit",
          "punchPastDaysLimit",
          "pastBlankAttendance",
          "futureBlankAttendance",
          "allowOnWeeklyOffs",
          "allowOnHolidays",
          "punchApplicable",
          "applyOnHalfDayLeave",
          "skipPolicyOnApproval",
        ],
      },
      {
        title: "Late coming",
        description: "Late days add up to loss-of-pay days in the attendance register, payroll and full and final settlement.",
        fields: ["penaltiesFrom", "lateActivate", "lateThreshold1", "lateOccurrences", "latePeriodMonths", "latePeriodStartMonth", "latePenalty", "lateToleranceActivate", "lateThreshold2", "lateTolerancePenalty"],
      },
      {
        title: "Early leaving",
        description: "Early check-outs add up the same way. Counted from check-outs recorded after this screen started keeping them; \"Rules apply from\" is on the Late coming tab.",
        fields: ["earlyActivate", "earlyThreshold1", "earlyOccurrences", "earlyPeriodMonths", "earlyPeriodStartMonth", "earlyPenalty", "earlyToleranceActivate", "earlyThreshold2", "earlyTolerancePenalty"],
      },
      {
        title: "Leave cancellation",
        description: "Rules for cancelling leave that was already approved. Withdrawing a request that is still pending is never restricted.",
        fields: ["leaveCancelAllowed", "leaveCancelTypes", "leaveCancelPastDaysLimit", "leaveCancelDayStatus"],
      },
      {
        title: "Shift rounding",
        description: "A punch within these minutes of the shift's start or end counts as exactly on time. 0 = no rounding. Applies to punches recorded after you save.",
        fields: ["roundBeforeIn", "roundAfterIn", "roundBeforeOut", "roundAfterOut"],
      },
    ],
    fields: [
      { name: "allowHalfDay", label: "Allow half day", type: "checkbox", fullWidth: true, hint: "Off: half days can't be marked or requested, and hours short of a full day count as absent" },
      { name: "markBackdatedApplicable", label: "Allow backdated attendance", type: "checkbox", fullWidth: true, hint: "Off: HR can mark only today and later days" },
      { name: "markPastDaysLimit", label: "Past days attendance marking limit (in days)", type: "number", hint: "0 = no limit", showWhen: { field: "markBackdatedApplicable", values: ["true"] } },
      {
        name: "overtimeMethod",
        label: "Overtime calculation method",
        type: "select",
        defaultValue: "DAILY",
        options: [
          { value: "DAILY", label: "Daily (each day's time past the shift hours)" },
          { value: "SUMMARY", label: "Summary (the month's total set against the shift hours)" },
        ],
        hint: "Used by Payroll → Employee Overtime Calculation",
      },
      {
        name: "importBlankAsAbsent",
        label: "Blank status in an uploaded sheet counts as Absent",
        type: "checkbox",
        fullWidth: true,
        hint: "On: in the Daily and Monthly attendance import, a day with no Status and no In / Out is marked A (absent), weekly offs and holidays included, so put W / HO on those. Off: such a day is left as it is. Days on approved leave are never changed",
      },
      {
        name: "weeklyOffUnpaidIfAbsentMonth",
        label: "No weekly off pay when absent the whole month",
        type: "checkbox",
        fullWidth: true,
        hint: "On: an employee absent (or on unpaid leave) on every working day of a month is not paid that month's weekly offs; they become loss-of-pay days in the register, payroll and F&F. A day present, on duty, on paid leave or left unmarked keeps them paid",
      },
      {
        name: "sandwichLeave",
        label: "Count weekly offs and holidays inside a leave request as leave",
        type: "checkbox",
        fullWidth: true,
        hint: "On: leave from Friday to Monday is 4 days, not 2. The weekly offs and holidays between the request's first and last working day are taken from the balance and marked as leave (paid or unpaid like the leave type). Off days at the start or end of a request are not counted. Requests already filed keep their days",
      },
      {
        name: "sandwichLeaveTypes",
        label: "Leave types the sandwich rule applies to",
        type: "multiReference",
        reference: { resource: "hr-leave-types", labelField: "name" },
        fullWidth: true,
        hint: "None ticked = every leave type",
        showWhen: { field: "sandwichLeave", values: ["true"] },
      },
      {
        name: "sandwichAbsent",
        label: "Weekly offs and holidays between two absences are loss of pay",
        type: "checkbox",
        fullWidth: true,
        hint: "On: absent (or on unpaid leave) on the working day before and the working day after a weekly off or holiday, and the off days between are not paid either, in the register, payroll and F&F. A day present, on duty, on paid leave, on a half day or left unmarked on either side keeps them paid. The day before may be in the previous month; at the end of a month only days within it count",
      },
      { name: "sandwichWeeklyOffs", label: "Weekly offs count in the sandwich rule", type: "checkbox", fullWidth: true, hint: "Off: weekly offs are never sandwiched" },
      { name: "sandwichHolidays", label: "Holidays count in the sandwich rule", type: "checkbox", fullWidth: true, hint: "Off: holidays are never sandwiched" },
      {
        name: "punchResetOnDayChange",
        label: "Start each day with a fresh In punch",
        type: "checkbox",
        fullWidth: true,
        hint: "On: when the date changes the punch resets, so someone who forgot to check out can check in again the next day; the missed check-out is left for a correction request. Off: the first punch of the next day closes the open check-in (for night shifts that end after midnight)",
      },
      {
        name: "punchCloseWithinHours",
        label: "Close an open check-in within (hours)",
        type: "number",
        hint: "A punch more than this many hours after the open check-in starts a new day instead",
        showWhen: { field: "punchResetOnDayChange", values: ["false"] },
      },
      { name: "roundBeforeIn", label: "Before shift in time (minutes)", type: "number", hint: "Punching in this early counts as the shift start" },
      { name: "roundAfterIn", label: "After shift in time (minutes)", type: "number", hint: "Punching in this late counts as the shift start" },
      { name: "roundBeforeOut", label: "Before shift out time (minutes)", type: "number", hint: "Punching out this early counts as the shift end" },
      { name: "roundAfterOut", label: "After shift out time (minutes)", type: "number", hint: "Punching out this late counts as the shift end" },
      { name: "leaveCancelAllowed", label: "Leave cancellation allowed", type: "checkbox", fullWidth: true, hint: "Off: approved leave can't be cancelled" },
      {
        name: "leaveCancelTypes",
        label: "Leave types that can be cancelled",
        type: "multiReference",
        reference: { resource: "hr-leave-types", labelField: "name" },
        fullWidth: true,
        hint: "None ticked = every leave type",
        showWhen: { field: "leaveCancelAllowed", values: ["true"] },
      },
      { name: "leaveCancelPastDaysLimit", label: "Limit for backdated leave cancellation (days)", type: "number", hint: "A leave that started more than this many days ago can't be cancelled; 0 = no limit", showWhen: { field: "leaveCancelAllowed", values: ["true"] } },
      {
        name: "leaveCancelDayStatus",
        label: "Attendance status after leave cancellation",
        type: "select",
        defaultValue: "NULL",
        options: [
          { value: "NULL", label: "Blank (nothing marked)" },
          { value: "PRESENT", label: "Present" },
          { value: "ABSENT", label: "Absent" },
        ],
        hint: "What each cancelled leave day becomes",
        showWhen: { field: "leaveCancelAllowed", values: ["true"] },
      },
      { name: "penaltiesFrom", label: "Rules apply from", type: "date", fullWidth: true, hint: "Late and early rules count days from this date on, so months already paid are never changed. Needed once a rule is on" },
      ...penaltyFields("late"),
      ...penaltyFields("early"),
      { name: "applicable", label: "Attendance regularization applicable", type: "checkbox", fullWidth: true, hint: "Off: employees cannot raise correction requests" },
      { name: "pastDaysLimit", label: "Past days limit (in days)", type: "number", hint: "0 = no limit" },
      { name: "maxDaysPerMonth", label: "Max. regularization days in a month", type: "number", hint: "Pending and approved requests; 0 = no limit" },
      { name: "futureApplicable", label: "Future days regularization applicable", type: "checkbox", fullWidth: true, hint: "e.g. on duty or travel planned ahead" },
      { name: "futureDaysLimit", label: "Future days limit (in days)", type: "number", hint: "0 = no limit" },
      { name: "punchPastDaysLimit", label: "Punch past days limit (in days)", type: "number", hint: "How far back check-in / check-out times can be corrected; 0 = no limit" },
      { name: "pastBlankAttendance", label: "Regularization for past days (blank attendance)", type: "checkbox", fullWidth: true, hint: "Past days with nothing marked" },
      { name: "futureBlankAttendance", label: "Regularization for future days (blank attendance)", type: "checkbox", fullWidth: true, hint: "Future days are usually blank, so turn this on with future days" },
      { name: "allowOnWeeklyOffs", label: "Allow regularization on weekly offs", type: "checkbox", fullWidth: true },
      { name: "allowOnHolidays", label: "Allow regularization on holidays", type: "checkbox", fullWidth: true },
      { name: "punchApplicable", label: "Punch regularization applicable", type: "checkbox", fullWidth: true, hint: "Requests may include check-in / check-out times" },
      { name: "applyOnHalfDayLeave", label: "Apply request on half day leave", type: "checkbox", fullWidth: true, hint: "Correct the worked half of a half-day leave; the leave stays" },
      { name: "skipPolicyOnApproval", label: "Do not check attendance policy while approving AR", type: "checkbox", fullWidth: true, hint: "Approval then only refuses full-day leave and locked payroll months" },
    ],
  },
  "hr-payroll-settings": {
    key: "hr-payroll-settings",
    viewPermission: "hr-payroll-settings.view",
    editPermission: "hr-payroll-settings.edit",
    title: "Payroll Settings",
    description: "Workspace-wide payroll rules: how salary amounts are entered, what holds a payroll back, and employee defaults.",
    usedBy:
      "The employee form (salary split, defaults, mandatory fields), payslip generation (PF account check), payroll approval (pending leave check) and the payslip PDF (bank name).",
    schema: hrPayrollSettingsSchema,
    back: { href: "/hr/settings", label: "HR Settings" },
    help: "hr-payroll-settings",
    groups: [
      { title: "Payroll configurations", fields: ["salaryAmountBasis", "restrictIfPfAccountMissing", "restrictIfLeavesPending", "showBankNameOnPayslip"] },
      {
        title: "Employee configurations",
        description: "What the employee form insists on, and the deductions a new employee starts with.",
        fields: ["reportingManagerMandatory", "defaultPfApplicable", "defaultEsiApplicable", "defaultPtApplicable"],
      },
      {
        title: "Establishment details (compliance registers)",
        description: "Printed at the top of every compliance register and form PDF. A blank name or address uses the workspace's legal name and address.",
        fields: [
          "establishmentName",
          "establishmentAddress",
          "establishmentLin",
          "establishmentRegistrationNo",
          "establishmentPfCode",
          "establishmentEsicCode",
          "establishmentPan",
          "establishmentTan",
          "establishmentNature",
          "principalEmployer",
          "establishmentLocation",
          "signatoryName",
          "signatoryDesignation",
        ],
      },
    ],
    fields: [
      {
        name: "salaryAmountBasis",
        label: "Salary amount entered as",
        type: "select",
        options: [
          { value: "MONTHLY", label: "Monthly gross" },
          { value: "ANNUAL", label: "Annual gross (divided by 12)" },
        ],
        hint: "The amount typed on an employee who has a salary structure",
      },
      { name: "restrictIfPfAccountMissing", label: "Restrict salary if PF account no. is not allocated", type: "checkbox", fullWidth: true, hint: "Payslips are not generated while a PF-deducted employee has no UAN or PF number" },
      { name: "restrictIfLeavesPending", label: "Restrict salary if leaves are pending for approval", type: "checkbox", fullWidth: true, hint: "A month can't be approved while its leave requests wait for a decision" },
      { name: "showBankNameOnPayslip", label: "Display bank name in payslip", type: "checkbox", fullWidth: true },
      { name: "reportingManagerMandatory", label: "Reporting manager mandatory", type: "checkbox", fullWidth: true },
      { name: "defaultPfApplicable", label: "New employees: deduct PF", type: "checkbox", fullWidth: true },
      { name: "defaultEsiApplicable", label: "New employees: deduct ESI", type: "checkbox", fullWidth: true },
      { name: "defaultPtApplicable", label: "New employees: deduct professional tax", type: "checkbox", fullWidth: true },
      { name: "establishmentName", label: "Name of establishment", type: "text", placeholder: "Workspace legal name" },
      { name: "establishmentAddress", label: "Address of establishment", type: "textarea", fullWidth: true, placeholder: "Workspace address" },
      { name: "establishmentLin", label: "Labour Identification Number (LIN)", type: "text" },
      { name: "establishmentRegistrationNo", label: "Registration / licence no.", type: "text", hint: "Shops & Establishments registration or Factories licence" },
      { name: "establishmentPfCode", label: "PF establishment code", type: "text" },
      { name: "establishmentEsicCode", label: "ESIC employer code", type: "text" },
      { name: "establishmentPan", label: "PAN of employer", type: "text" },
      { name: "establishmentTan", label: "TAN of employer", type: "text", hint: "Printed on the TDS certificate" },
      { name: "establishmentNature", label: "Nature of business / industry", type: "text" },
      { name: "principalEmployer", label: "Principal employer (name & address)", type: "text", hint: "For registers kept by a contractor; blank = this establishment" },
      { name: "establishmentLocation", label: "Place of work / location", type: "text" },
      { name: "signatoryName", label: "Authorised signatory", type: "text" },
      { name: "signatoryDesignation", label: "Signatory's designation", type: "text" },
    ],
  },
  "hr-pf-settings": {
    key: "hr-pf-settings",
    viewPermission: "hr-pf-settings.view",
    editPermission: "hr-pf-settings.edit",
    title: "PF Settings",
    description: "Provident fund rates and wage ceiling.",
    usedBy: "Every payslip generated from now on, for employees with “Deduct Provident Fund” ticked. Approved payslips keep the amounts they were made with.",
    schema: hrPfSettingsSchema,
    back: { href: "/hr/settings", label: "HR Settings" },
    help: "hr-pf-settings",
    fields: [
      { name: "pfApplicable", label: "PF applicable", type: "checkbox", fullWidth: true, hint: "Off: no PF for anyone, whatever the employee record says" },
      { name: "employeeRate", label: "Employee contribution (%)", type: "number" },
      { name: "employerRate", label: "Employer contribution (%)", type: "number", hint: "EPF + EPS together" },
      { name: "wageCeiling", label: "Wage ceiling (₹)", type: "number", hint: "By law ₹25,000 from 17 September 2026, ₹15,000 before" },
      { name: "capAtCeiling", label: "Deduct PF up to ceiling only", type: "checkbox", fullWidth: true, hint: "Off: PF on the whole earned basic" },
    ],
  },
  "hr-built-in-heads": {
    key: "hr-built-in-heads",
    viewPermission: "hr-salary-heads.view",
    editPermission: "hr-salary-heads.edit",
    title: "Built-in Salary Heads",
    description: "Basic, HRA, Conveyance, Special and Other allowance: the name each shows on payslips, and whether it counts towards PF and ESI wages.",
    usedBy:
      "Payslips generated from now on and full and final settlements. Approved payslips keep the names and amounts they were made with. The codes can't change: each head is a salary field on the employee.",
    schema: hrBuiltInHeadsSchema,
    back: { href: "/hr-salary-heads", label: "Salary Heads" },
    help: "hr-salary-heads",
    tabs: true,
    groups: BUILT_IN_HEADS.map((c) => {
      const k = BUILT_IN_HEAD_KEYS[c];
      return { title: COMPONENT_LABELS[c], description: `Code ${c}.`, fields: [`${k}Name`, `${k}Pf`, `${k}Esi`] };
    }),
    fields: BUILT_IN_HEADS.flatMap((c): FieldConfig[] => {
      const k = BUILT_IN_HEAD_KEYS[c];
      return [
        { name: `${k}Name`, label: "Name on payslips", type: "text", required: true, placeholder: COMPONENT_LABELS[c] },
        { name: `${k}Pf`, label: "Counts towards PF wages", type: "checkbox", fullWidth: true, hint: c === "BASIC" ? "Off: no PF on basic (only on heads that are ticked)" : "e.g. dearness allowance; PF is then on basic plus this head" },
        { name: `${k}Esi`, label: "Counts towards ESI wages", type: "checkbox", fullWidth: true, hint: "Off: left out of ESI wages and of the gross that decides whether ESI applies" },
      ];
    }),
  },
  "hr-esic-settings": {
    key: "hr-esic-settings",
    viewPermission: "hr-esic-settings.view",
    editPermission: "hr-esic-settings.edit",
    title: "ESIC Settings",
    description: "Employee State Insurance rates and gross limit.",
    usedBy: "Every payslip generated from now on, for employees with “Deduct ESI” ticked. Approved payslips keep the amounts they were made with.",
    schema: hrEsicSettingsSchema,
    back: { href: "/hr/settings", label: "HR Settings" },
    help: "hr-esic-settings",
    fields: [
      { name: "esicApplicable", label: "ESIC applicable", type: "checkbox", fullWidth: true, hint: "Off: no ESI for anyone" },
      {
        name: "esiOn",
        label: "ESI calculated on",
        type: "select",
        defaultValue: "GROSS",
        options: [
          { value: "GROSS", label: "Gross salary" },
          { value: "BASIC", label: "Basic salary" },
        ],
        hint: "Basic: the limit below is checked on the full-month basic, and ESI is taken on the earned basic only",
      },
      { name: "grossLimit", label: "Gross limit (₹)", type: "number", hint: "ESI applies when the full-month gross (or basic, if ESI is calculated on basic) is at or under this" },
      { name: "employeeRate", label: "Employee contribution (%)", type: "number" },
      { name: "employerRate", label: "Employer contribution (%)", type: "number" },
    ],
  },
};

export type HrPayrollSettings = z.infer<typeof hrPayrollSettingsSchema>;
export type HrPfSettings = z.infer<typeof hrPfSettingsSchema>;
export type HrEsicSettings = z.infer<typeof hrEsicSettingsSchema>;
export type ItemSettings = z.infer<typeof itemSettingsSchema>;
export type SalesSettings = z.infer<typeof salesSettingsSchema>;
export type PurchaseSettings = z.infer<typeof purchaseSettingsSchema>;
export type PosSettings = z.infer<typeof posSettingsSchema>;
export type NotificationSettings = z.infer<typeof notificationSettingsSchema>;
export type AttendanceRegularizationSettings = z.infer<typeof attendanceRegularizationSchema>;
export type PrintFormatSettings = Record<string, string>;
