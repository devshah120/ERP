/**
 * The HRMS modules a licence sells. Client-safe: no model or server imports,
 * so the sidebar, role editor and API permission checks share one set of rules
 * (the same way products.ts does for ERP / HRMS).
 *
 * A permission module that starts with "hr-" belongs to exactly one list of
 * required licence modules below. `test/licence.unit.test.ts` fails when a
 * permission module has no entry, so a new screen cannot slip through unlicensed.
 */

export const LICENCE_MODULES = [
  "CORE_HR",
  "ATTENDANCE",
  "LEAVE",
  "PAYROLL",
  "CONTRACT_LABOUR",
  "TALENT",
  "LETTERS",
  "CUSTOM_REPORTS",
  "SELF_SERVICE",
] as const;
export type LicenceModule = (typeof LICENCE_MODULES)[number];

export const LICENCE_MODULE_LABELS: Record<LicenceModule, string> = {
  CORE_HR: "Core HR (employees, departments, assets)",
  ATTENDANCE: "Attendance, shifts & holidays",
  LEAVE: "Leave management",
  PAYROLL: "Payroll (advances, claims, statutory)",
  CONTRACT_LABOUR: "Contract labour",
  TALENT: "Talent (recruitment & appraisals)",
  LETTERS: "HR letters",
  CUSTOM_REPORTS: "Custom report builder",
  SELF_SERVICE: "Employee self-service portal",
};

/** What each module needs in order to work; ticking a module pulls these in. */
export const LICENCE_MODULE_DEPENDENCIES: Record<LicenceModule, readonly LicenceModule[]> = {
  CORE_HR: [],
  ATTENDANCE: ["CORE_HR"],
  LEAVE: ["CORE_HR", "ATTENDANCE"],
  PAYROLL: ["CORE_HR", "ATTENDANCE", "LEAVE"],
  CONTRACT_LABOUR: ["CORE_HR", "ATTENDANCE"],
  TALENT: ["CORE_HR"],
  LETTERS: ["CORE_HR"],
  CUSTOM_REPORTS: ["CORE_HR"],
  SELF_SERVICE: ["CORE_HR"],
};

/** Ready-made choices for the licence form. */
export const LICENCE_PRESETS: { key: string; label: string; modules: readonly LicenceModule[] }[] = [
  { key: "all", label: "Everything", modules: LICENCE_MODULES },
  { key: "core", label: "Employees only", modules: ["CORE_HR"] },
  { key: "people", label: "Employees, Attendance & Leave", modules: ["CORE_HR", "ATTENDANCE", "LEAVE"] },
  { key: "payroll", label: "Employees, Leave & Payroll", modules: ["CORE_HR", "ATTENDANCE", "LEAVE", "PAYROLL"] },
];

export function isLicenceModule(value: unknown): value is LicenceModule {
  return typeof value === "string" && (LICENCE_MODULES as readonly string[]).includes(value);
}

/** The chosen modules plus everything they depend on, in catalogue order. */
export function withDependencies(modules: readonly string[]): LicenceModule[] {
  const wanted = new Set<LicenceModule>();
  for (const m of modules) {
    if (!isLicenceModule(m)) continue;
    wanted.add(m);
    for (const d of LICENCE_MODULE_DEPENDENCIES[m]) wanted.add(d);
  }
  return LICENCE_MODULES.filter((m) => wanted.has(m));
}

/**
 * The modules a stored value stands for. Nothing stored (every workspace sold
 * before module licences existed) means all of them, so nobody loses a screen.
 */
export function normalizeModules(value: unknown): LicenceModule[] {
  if (!Array.isArray(value) || value.length === 0) return [...LICENCE_MODULES];
  const valid = withDependencies(value.map(String));
  return valid.length > 0 ? valid : [...LICENCE_MODULES];
}

/**
 * Permission modules → the licence modules ALL of which the workspace needs.
 * The employee form picks shifts, holiday calendars, OT settings, salary
 * structures and salary heads, so those lookup masters are core HR: a
 * workspace without Attendance or Payroll can still add employees.
 */
const C: LicenceModule[] = ["CORE_HR"];
const MODULE_OF: Record<string, readonly LicenceModule[]> = {};
function put(modules: readonly LicenceModule[], keys: string[]) {
  for (const k of keys) MODULE_OF[k] = modules;
}

put(C, [
  "hr-dashboard", "hr-settings-home", "hr-employee-directory", "hr-org-tree", "hr-employees", "hr-departments", "hr-designations",
  "hr-grades", "hr-announcements", "hr-assets", "hr-asset-allocation", "hr-asset-return", "hr-reports",
  // Lookups of the employee form.
  "hr-shifts", "hr-holiday-calendars", "hr-ot-settings", "hr-ot-matrices", "hr-salary-structures", "hr-salary-heads",
]);
put(["ATTENDANCE"], [
  "hr-attendance", "hr-attendance-monthly", "hr-attendance-register", "hr-attendance-corrections", "hr-attendance-regularization",
  "hr-attendance-reasons", "hr-shift-assign-employees", "hr-shift-rotations", "hr-shift-roster", "hr-holidays", "hr-holiday-assign",
]);
put(["LEAVE"], ["hr-leave-types", "hr-leave-groups", "hr-grade-leave-groups", "hr-leaves", "hr-leave-balances", "hr-leave-balance-upload"]);
put(["PAYROLL"], [
  "hr-payroll", "hr-variable-pay", "hr-overtime", "hr-variable-pay-import", "hr-payroll-approve", "hr-payroll-disburse", "hr-payroll-rollback",
  "hr-payroll-vouchers", "hr-payroll-holds", "hr-arrears-day", "hr-arrears-increment", "hr-arrears-da", "hr-gratuity", "hr-fnf", "hr-incentive",
  "hr-pay-components", "hr-pt-slabs", "hr-incentive-matrices", "hr-payroll-settings", "hr-pf-settings", "hr-esic-settings", "hr-loan-requests",
  "hr-loans", "hr-claims", "hr-claim-settlement",
]);
put(["CONTRACT_LABOUR"], [
  "hr-contractors", "hr-contractor-tree", "hr-contract-workers", "hr-contract-attendance", "hr-contract-attendance-monthly",
  "hr-contract-attendance-register", "hr-labour-overtime", "hr-labour-incentive", "hr-labour-incentive-matrices", "hr-labour-payroll",
  "hr-shift-assign-contractors",
]);
// Contractor wages are split by the payroll salary structures.
put(["CONTRACT_LABOUR", "PAYROLL"], ["hr-contractor-salary-structure"]);
put(["TALENT"], ["hr-job-openings", "hr-candidates", "hr-appraisals"]);
put(["LETTERS"], ["hr-letter-templates", "hr-letter-generation", "hr-letters"]);
put(["CUSTOM_REPORTS"], ["hr-custom-reports"]);
// The portal needs its own licence plus the module whose data it shows.
put(["SELF_SERVICE"], ["hr-self", "hr-self-team"]);
put(["SELF_SERVICE", "ATTENDANCE"], ["hr-self-attendance"]);
put(["SELF_SERVICE", "LEAVE"], ["hr-self-leave"]);
put(["SELF_SERVICE", "PAYROLL"], ["hr-self-payslips", "hr-self-claims", "hr-self-advances"]);

/** HR report key → the module whose data it reads. Reports not listed read core HR data. */
const REPORT_MODULE: Record<string, LicenceModule> = {
  "attendance-summary": "ATTENDANCE", "yearly-attendance": "ATTENDANCE", "weekoff-working": "ATTENDANCE",
  "leave-calendar": "LEAVE", "leave-register": "LEAVE",
  "salary-register": "PAYROLL", "salary-breakdown": "PAYROLL", "bank-transfer": "PAYROLL", "attendance-incentive": "PAYROLL",
  "loans-outstanding": "PAYROLL", "pf-statement": "PAYROLL", "esi-statement": "PAYROLL",
  "form-10": "PAYROLL", "form-12": "PAYROLL", "form-15": "PAYROLL", "form-16-leave-book": "PAYROLL", "form-16": "PAYROLL",
};

/** Every permission module with an explicit licence module (what the unit test checks). */
export const MAPPED_HR_PERMISSION_MODULES: readonly string[] = Object.keys(MODULE_OF);

/** Licence modules a permission key needs; empty for ERP and core keys, which no module licence touches. */
export function modulesForPermission(permission: string): readonly LicenceModule[] {
  const moduleKey = permission.split(".")[0];
  if (!moduleKey.startsWith("hr-")) return [];
  if (moduleKey.startsWith("hr-report-")) return [REPORT_MODULE[moduleKey.slice("hr-report-".length)] ?? "CORE_HR"];
  return MODULE_OF[moduleKey] ?? C;
}

/** True when the licensed modules cover everything the permission needs. */
export function permissionInModules(permission: string, modules: readonly string[]): boolean {
  return modulesForPermission(permission).every((m) => modules.includes(m));
}

/** The HRMS product's modules, for a workspace that has HRMS. */
export function allHrModules(): LicenceModule[] {
  return [...LICENCE_MODULES];
}
