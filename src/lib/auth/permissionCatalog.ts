/**
 * Every permission the application checks, grouped by area. Keys are
 * "<module>.<action>", matching what the API routes pass to
 * requirePermission().
 *
 * The role editor lays these out the way the sidebar is (navigation.ts), so
 * every menu and sub-menu has the rights that control it next to its name.
 * Each screen therefore has its own module here, reports and settings pages
 * included; a screen that is only a step of a bigger module (Disburse
 * Payroll, Leave Balances) is controlled by that module's actions.
 *
 * Client-safe: no model imports, so the role editor can render it directly.
 * When a module adds a permission check, add the key here too, or no custom
 * role will ever be able to grant it.
 */
import { HR_REPORTS } from "@/lib/hr/reportCatalog";

export interface PermissionModule {
  key: string;
  label: string;
  actions: string[];
  /**
   * Other permissions the module's screens need to work (dropdown lookups).
   * The role editor ticks them along with any action but view (or with view,
   * for a view-only module).
   */
  requires?: string[];
}

export interface PermissionGroup {
  label: string;
  modules: PermissionModule[];
}

const CRUD = ["view", "create", "edit", "delete"];
const DOC = ["view", "create", "edit", "approve"];
const MONEY = ["view", "create", "cancel"];
const VIEW = ["view"];
const SETTING = ["view", "edit"];

const m = (key: string, label: string, actions: string[] = CRUD, requires?: string[]): PermissionModule => ({
  key,
  label,
  actions,
  ...(requires ? { requires } : {}),
});

/**
 * The ERP reports (src/lib/reports/registry.ts), each with its own view
 * permission. Kept here as plain data because the registry imports models;
 * test/permissions.test.ts checks the two lists match.
 */
export const ERP_REPORT_PERMISSIONS: { key: string; label: string }[] = [
  { key: "sales-register", label: "Sales book" },
  { key: "sales-detail", label: "Sales line items" },
  { key: "purchase-register", label: "Purchase book" },
  { key: "purchase-detail", label: "Purchase line items" },
  { key: "gst-hsn-summary", label: "GST by HSN code" },
  { key: "stock-summary", label: "Stock position" },
  { key: "stock-ledger", label: "Stock movements" },
  { key: "customer-report", label: "Buyer statement" },
  { key: "vendor-report", label: "Vendor statement" },
  { key: "item-report", label: "Product performance" },
  { key: "bank-transactions", label: "Bank activity" },
  { key: "general-ledger", label: "Ledger book" },
  { key: "trial-balance", label: "Balance check (trial balance)" },
  { key: "profit-and-loss", label: "Profit statement" },
  { key: "cash-flow", label: "Cash flow" },
  { key: "owner-cash-flow", label: "Owner cash flow" },
  { key: "manager-cash-flow", label: "Manager cash flow" },
  { key: "target-vs-actual", label: "Target vs actual" },
];

/** Permission that opens one ERP report. */
export function reportPermission(reportKey: string): string {
  return `report-${reportKey}.view`;
}

/** Permission that opens one HR report. */
export function hrReportPermission(reportKey: string): string {
  return `hr-report-${reportKey}.view`;
}

/** Deep-dive analysis screens (/analysis/<module>). */
export const ANALYSIS_PERMISSIONS: { key: string; label: string }[] = [
  { key: "sales", label: "Sales trends" },
  { key: "purchase", label: "Buying trends" },
  { key: "inventory", label: "Stock health" },
  { key: "customers", label: "Buyer behaviour" },
  { key: "vendors", label: "Vendor performance" },
  { key: "accounting", label: "Cash flow & dues" },
];

export function analysisPermission(moduleKey: string): string {
  return `analysis-${moduleKey}.view`;
}

const SALES_REPORTS = new Set(["sales-register", "sales-detail", "gst-hsn-summary"]);
const PURCHASE_REPORTS = new Set(["purchase-register", "purchase-detail"]);
const STOCK_REPORTS = new Set(["stock-summary", "stock-ledger", "item-report"]);
const PARTY_REPORTS = new Set(["customer-report", "vendor-report"]);
const BOOKS_REPORTS = new Set(["general-ledger", "trial-balance", "profit-and-loss"]);

const reportModules = (keys: ReadonlySet<string>) =>
  ERP_REPORT_PERMISSIONS.filter((r) => keys.has(r.key)).map((r) => m(`report-${r.key}`, r.label, VIEW));

export const PERMISSION_GROUPS: PermissionGroup[] = [
  {
    label: "Dashboard",
    modules: [m("analytics", "Business Pulse dashboard (opens on sign-in)", VIEW)],
  },
  {
    label: "Contacts",
    modules: [m("customers", "Customers"), m("vendors", "Suppliers"), m("agents", "Agents"), m("transporters", "Transporters")],
  },
  {
    label: "Items & stock",
    modules: [
      m("items", "Products"),
      m("inventory", "Stock on hand", VIEW),
      m("categories", "Categories"),
      m("brands", "Brands"),
      m("units", "Units"),
      m("departments", "Departments"),
      m("category-variants", "Category-wise variants"),
      m("combo-products", "Combo products"),
      m("stock-adjustments", "Stock verification", MONEY),
      m("stock-transfers", "Stock transfers", MONEY),
      m("stock-transfer-requests", "Stock transfer requests", ["view", "create", "approve", "cancel"]),
      m("branches", "Branches"),
      m("warehouses", "Warehouses"),
    ],
  },
  {
    label: "Sales",
    modules: [
      m("sales-quotations", "Quotations", DOC),
      m("sales-orders", "Sales orders", DOC),
      m("delivery-challans", "Delivery challans", DOC),
      m("sales-invoices", "Invoices", DOC),
      m("sales-returns", "Sales returns", DOC),
      m("credit-notes", "Credit notes", DOC),
      m("catalog-listings", "eCommerce catalog"),
      m("price-lists", "Price mapping"),
      m("sales-terms", "Sales terms & conditions"),
    ],
  },
  {
    label: "Purchase",
    modules: [
      m("purchase-orders", "Purchase orders", DOC),
      m("goods-receipts", "Material inwards", DOC),
      m("purchase-invoices", "Supplier bills", DOC),
      m("purchase-returns", "Purchase returns", DOC),
      m("debit-notes", "Debit notes", DOC),
      m("purchase-terms", "Purchase terms & conditions"),
    ],
  },
  {
    label: "Production",
    modules: [
      m("recipes", "Recipes"),
      m("bill-of-materials", "Bill of materials"),
      m("material-creation", "Material creation", MONEY),
      m("material-consumption", "Material consumption", MONEY),
    ],
  },
  {
    label: "Point of sale",
    // One module per Store Counter sub-menu.
    modules: [
      m("pos", "Start billing (counter)", ["view", "sell"]),
      m("pos-bills", "Counter bills", ["view", "cancel"]),
      m("pos-refunds", "Counter refunds", ["view", "refund", "cancel"]),
      m("pos-sessions", "Counter sessions", ["view", "manage"]),
    ],
  },
  {
    label: "CRM",
    modules: [
      m("coupons", "Coupons"),
      m("memberships", "Memberships"),
      m("discounts", "Discounts"),
      m("loyalty-programs", "Loyalty"),
      m("feedback", "Feedback"),
    ],
  },
  {
    label: "Bank & accounting",
    modules: [
      m("receipts", "Receipts", MONEY),
      m("payments", "Payments", MONEY),
      m("expenses", "Expenses", MONEY),
      m("bank-accounts", "Bank accounts"),
      m("report-bank-transactions", "Bank activity", VIEW),
      m("bank-reconciliation", "Bank reconciliation", ["view", "edit"]),
      m("chart-of-accounts", "Chart of accounts"),
      m("vouchers", "Journal vouchers", MONEY),
      ...reportModules(BOOKS_REPORTS),
      m("report-cash-flow", "Cash flow", VIEW),
      m("report-owner-cash-flow", "Owner cash flow", VIEW),
      m("report-manager-cash-flow", "Manager cash flow", VIEW),
    ],
  },
  {
    label: "Reports",
    modules: [
      ...reportModules(SALES_REPORTS),
      ...reportModules(PURCHASE_REPORTS),
      ...reportModules(STOCK_REPORTS),
      ...reportModules(PARTY_REPORTS),
      m("report-target-vs-actual", "Target vs actual", VIEW),
    ],
  },
  {
    label: "Analysis",
    modules: ANALYSIS_PERMISSIONS.map((a) => m(`analysis-${a.key}`, a.label, VIEW)),
  },
  {
    label: "HR · People",
    modules: [
      m("hr-dashboard", "HR dashboard", VIEW),
      m("hr-settings-home", "All HR settings (setup guide)", VIEW),
      // One module per Employees sub-menu: the directory & profiles, the org tree, and the employee records themselves.
      m("hr-employee-directory", "Employee directory", ["view", "edit"]),
      m("hr-org-tree", "Organization tree", VIEW),
      m("hr-employees", "Employee records", CRUD, ["hr-grades.view", "hr-holiday-calendars.view", "hr-salary-structures.view", "hr-salary-heads.view", "hr-ot-settings.view", "hr-ot-matrices.view", "hr-departments.view", "hr-designations.view", "hr-shifts.view"]),
      m("hr-departments", "HR departments"),
      m("hr-designations", "Designations"),
      m("hr-grades", "Grades"),
      m("hr-announcements", "Announcements"),
      m("hr-assets", "Asset register"),
      m("hr-asset-allocation", "Asset allocation", ["view", "edit"]),
      m("hr-asset-return", "Return assets", ["view", "edit"]),
    ],
  },
  {
    label: "HR · Time & leave",
    modules: [
      m("hr-attendance", "Daily attendance", ["view", "edit"]),
      m("hr-attendance-monthly", "Monthly attendance", ["view", "edit", "reset"]),
      m("hr-attendance-register", "Attendance register", VIEW),
      m("hr-attendance-corrections", "Attendance corrections", ["view", "approve"]),
      m("hr-attendance-regularization", "Attendance regularization policy", SETTING),
      m("hr-attendance-reasons", "Attendance regularization reasons"),
      m("hr-ot-settings", "OT settings"),
      m("hr-ot-matrices", "OT day matrix", CRUD, ["hr-leave-types.view"]),
      m("hr-shifts", "Shifts"),
      m("hr-shift-assign-employees", "Assign shift to employees", ["view", "edit"]),
      m("hr-shift-assign-contractors", "Assign shift to contractors", ["view", "edit"]),
      m("hr-shift-roster", "Shift rotation (day-wise)", ["view", "edit"], ["hr-departments.view"]),
      m("hr-holidays", "Holidays"),
      m("hr-holiday-assign", "Assign holiday calendar", ["view", "edit"]),
      m("hr-holiday-calendars", "Holiday calendars"),
      m("hr-leave-types", "Leave types"),
      m("hr-leave-groups", "Leave groups"),
      m("hr-grade-leave-groups", "Assign leave group to grade", CRUD, ["hr-grades.view", "hr-leave-groups.view"]),
      // approve: leave of people who report to you; approve-all: anyone's leave (HR).
      m("hr-leaves", "Leave requests", ["view", "create", "approve", "approve-all"]),
      // import: the Import sheet on Leave Balances (granted / carried days for many employees at once).
      m("hr-leave-balances", "Leave balances", ["view", "allocate", "import"]),
    ],
  },
  {
    label: "HR · Geofencing",
    // One module per Geofencing sub-menu. Live locations are personal data: their own right.
    modules: [
      m("hr-geofence-dashboard", "Geofencing dashboard", VIEW),
      m("hr-geofences", "Geofences (create, edit, assign employees)", CRUD),
      m("hr-geofence-monitor", "Live location monitoring", VIEW),
      m("hr-geofence-events", "Entry / exit log", VIEW),
      m("hr-geofence-reports", "Geofencing reports", VIEW),
      m("hr-geofence-settings", "Tracking settings", SETTING),
    ],
  },
  {
    label: "HR · Payroll",
    modules: [
      // One module per Payroll sub-menu.
      m("hr-payroll", "Generate payroll", ["view", "process"]),
      m("hr-variable-pay", "Variable pay", ["view", "edit"]),
      m("hr-overtime", "Employee overtime calculation", ["view", "process"]),
      m("hr-variable-pay-import", "Import variable pay", ["view", "edit"]),
      m("hr-payroll-approve", "Approve / reject payroll", ["view", "approve"]),
      m("hr-payroll-disburse", "Disburse payroll", ["view", "edit"]),
      m("hr-payroll-rollback", "Rollback payroll", ["view", "edit"]),
      m("hr-payroll-vouchers", "Payroll voucher posting", ["view", "edit"]),
      m("hr-payroll-holds", "Block / unblock payroll", ["view", "edit"]),
      m("hr-arrears-day", "Day arrear", ["view", "edit"]),
      m("hr-arrears-increment", "Increment arrear", ["view", "edit"]),
      m("hr-arrears-da", "DA arrear", ["view", "edit"]),
      m("hr-gratuity", "Gratuity calculation", VIEW),
      m("hr-fnf", "F & F settlement", ["view", "process", "approve"]),
      m("hr-incentive", "Incentive calculation", ["view", "process"], ["hr-incentive-matrices.view", "hr-departments.view"]),
      m("hr-pay-components", "Pay components"),
      m("hr-salary-structures", "Salary structures", CRUD, ["hr-salary-heads.view"]),
      m("hr-salary-heads", "Salary heads"),
      m("hr-pt-slabs", "PT slabs"),
      m("hr-tax-declarations", "Tax declarations", CRUD, ["hr-employees.view"]),
      m("hr-fines", "Fines & damage deductions", CRUD, ["hr-employees.view"]),
      m("hr-incentive-matrices", "Incentive matrix"),
      m("hr-payroll-settings", "Payroll settings", SETTING),
      m("hr-pf-settings", "PF settings", SETTING),
      m("hr-esic-settings", "ESIC settings", SETTING),
      m("hr-loan-requests", "Loan / advance requests", ["view", "create", "approve"]),
      m("hr-loans", "Advance settlement", ["view", "create", "edit", "cancel"]),
      m("hr-claims", "Claim requests", ["view", "create", "approve"]),
      m("hr-claim-settlement", "Claim settlement", ["view", "edit"]),
    ],
  },
  {
    label: "HR · Reports",
    modules: [
      ...HR_REPORTS.map((r) => m(`hr-report-${r.key}`, r.label, VIEW)),
      // view: open and generate saved reports; create: build and save your own; edit / delete: change or remove reports others shared.
      m("hr-custom-reports", "Custom reports", CRUD),
    ],
  },
  {
    label: "HR · Contract labour",
    modules: [
      m("hr-contractors", "Contractors"),
      m("hr-contractor-salary-structure", "Assign salary structure to contractors", ["view", "edit"]),
      m("hr-contractor-tree", "Contractor tree", VIEW),
      m("hr-contract-workers", "Contract workers"),
      m("hr-contract-attendance", "Labour attendance", ["view", "edit"]),
      m("hr-contract-attendance-monthly", "Monthly labour attendance", ["view", "edit"]),
      m("hr-contract-attendance-register", "Labour attendance register", VIEW),
      m("hr-labour-overtime", "Labour overtime calculation", VIEW),
      m("hr-labour-incentive", "Labour incentive", ["view", "process"], ["hr-labour-incentive-matrices.view", "hr-contractors.view"]),
      m("hr-labour-incentive-matrices", "Labour incentive matrix"),
      // process: generate and correct drafts; approve: approve, pay and cancel.
      m("hr-labour-payroll", "Labour payroll", ["view", "process", "approve"]),
    ],
  },
  {
    label: "HR · Talent",
    modules: [
      m("hr-job-openings", "Job openings"),
      m("hr-candidates", "Candidates"),
      m("hr-appraisals", "Appraisals"),
    ],
  },
  {
    label: "HR · Visitor management",
    modules: [
      // create: record a visitor at the gate; approve: decide for the host (e.g. confirmed on the phone);
      // checkout: record that they left; cancel: void a pass still waiting for the host.
      m("hr-visitors", "Visitor passes (security desk)", ["view", "create", "approve", "checkout", "cancel"]),
    ],
  },
  {
    label: "HR · Letters",
    modules: [
      m("hr-letter-templates", "Letter templates"),
      // generate: issue (save) letters; view alone opens the screen and previews.
      m("hr-letter-generation", "Letter generation", ["view", "generate"], ["hr-letter-templates.view"]),
      // cancel: mark an issued letter cancelled (it stays on record).
      m("hr-letters", "Issued letters", ["view", "cancel"]),
    ],
  },
  {
    label: "HR · Employee self-service",
    // One module per My Workspace sub-menu.
    modules: [
      m("hr-self", "My workspace: overview & punch", VIEW),
      m("hr-self-attendance", "My attendance (and correction requests)", VIEW),
      m("hr-self-leave", "My leave", VIEW),
      m("hr-self-payslips", "My payslips", VIEW),
      m("hr-self-claims", "My claims", VIEW),
      m("hr-self-advances", "My advances", VIEW),
      m("hr-self-team", "Team approvals (for managers)", VIEW),
      m("hr-self-geofence", "My location & geofences (Staffloom app)", VIEW),
      m("hr-self-visitors", "My visitors (approve visitor passes)", VIEW),
    ],
  },
  {
    label: "Settings",
    modules: [
      m("settings", "Business profile", SETTING),
      m("financial-years", "Financial years", ["view", "manage"]),
      m("settings-items", "Product defaults", SETTING),
      m("settings-sales", "Selling defaults", SETTING),
      m("settings-purchase", "Buying defaults", SETTING),
      m("settings-pos", "Counter defaults", SETTING),
      m("settings-print-formats", "Print templates", SETTING),
      m("settings-notifications", "Alerts", SETTING),
    ],
  },
  {
    label: "Administration",
    modules: [
      m("users", "Employees", ["view", "create", "edit", "disable"]),
      m("roles", "User roles", ["view", "manage"]),
      m("audit-logs", "Activity log", VIEW),
      m("recover", "Recover deleted and edited records", ["view", "restore"]),
      m("approvals", "Approval schemes (and every approval request)", ["view", "manage"]),
      m("approval-groups", "Approval user groups", ["view", "manage"]),
      m("document-prefixes", "Document prefixes", ["view", "edit"]),
      m("tax-rates", "Tax rates"),
      m("payment-terms", "Payment terms"),
      m("additional-charges", "Additional charges"),
      m("devices", "Device binding"),
      m("targets", "Targets"),
      m("barcode-labels", "Label printing", VIEW, ["items.view", "categories.view", "brands.view"]),
      m("storage", "Storage", ["view", "upload", "delete"]),
      m("tally-export", "Export to Tally", VIEW),
    ],
  },
];

/** Every module, by key. */
export const PERMISSION_MODULES: ReadonlyMap<string, PermissionModule> = new Map(
  PERMISSION_GROUPS.flatMap((g) => g.modules.map((mod) => [mod.key, mod] as const))
);

/** Flat set of every valid permission key. */
export const ALL_PERMISSION_KEYS: ReadonlySet<string> = new Set(
  PERMISSION_GROUPS.flatMap((g) => g.modules.flatMap((mod) => mod.actions.map((a) => `${mod.key}.${a}`)))
);

/** Every HRMS permission key — the HR Manager role is seeded with these. */
export const HR_PERMISSION_KEYS: string[] = [...ALL_PERMISSION_KEYS].filter((k) => k.startsWith("hr-") && !isSelfServiceKey(k));

/** What an employee's own portal login can do. */
export const HR_SELF_SERVICE_PERMISSIONS: string[] = [...ALL_PERMISSION_KEYS].filter(isSelfServiceKey);

/** An employee portal right: "hr-self.view", "hr-self-leave.view"… */
export function isSelfServiceKey(key: string): boolean {
  return /^hr-self[.-]/.test(key);
}

/* ------------------------------------------------------------------ */
/* Upgrading roles saved before a screen had its own permission        */
/* ------------------------------------------------------------------ */

/**
 * Bump when a screen moves onto a permission of its own, and say in
 * LEGACY_GRANTS which old keys gave the access. Roles with a lower
 * `permissionsVersion` are upgraded once (roleUpgrade.ts), so nobody loses a
 * screen they could open before; after that the new key is revoked on its own.
 */
export const PERMISSIONS_VERSION = 20;

/** Keys no longer checked anywhere; upgrading drops them. */
export const RETIRED_PERMISSION_KEYS: ReadonlySet<string> = new Set([
  "hr-reports.view",
  // v3: moved to the sub-menu they belong to.
  "hr-payroll.approve",
  "hr-leaves.allocate",
  "pos.refund",
  "pos.cancel",
  "pos.manage-registers",
  // v17: Upload Leave Balances folded into Leave Balances (its Import button).
  "hr-leave-balance-upload.view",
  "hr-leave-balance-upload.edit",
  // v18: the pattern Shift Rotation master gave way to the day-wise Shift Rotation (hr-shift-roster).
  "hr-shift-rotations.view",
  "hr-shift-rotations.create",
  "hr-shift-rotations.edit",
  "hr-shift-rotations.delete",
]);

/**
 * New key → every key a role had to hold to reach that screen before.
 * Built for version 1 (one module per menu entry, reports and settings included).
 */
function legacyGrantsV1(): Record<string, string[]> {
  const g: Record<string, string[]> = {};
  const same = (from: string, to: string, actions: string[]) => actions.forEach((a) => (g[`${to}.${a}`] = [`${from}.${a}`]));

  // Reports: the menu entry needed the module the report reads.
  const reportFrom: Record<string, string> = {
    "sales-register": "sales-invoices.view",
    "sales-detail": "sales-invoices.view",
    "gst-hsn-summary": "sales-invoices.view",
    "purchase-register": "purchase-invoices.view",
    "purchase-detail": "purchase-invoices.view",
    "stock-summary": "items.view",
    "stock-ledger": "items.view",
    "item-report": "items.view",
    "customer-report": "customers.view",
    "vendor-report": "vendors.view",
    "bank-transactions": "bank-accounts.view",
    "general-ledger": "chart-of-accounts.view",
    "trial-balance": "chart-of-accounts.view",
    "profit-and-loss": "chart-of-accounts.view",
    "cash-flow": "bank-accounts.view",
    "owner-cash-flow": "bank-accounts.view",
    "manager-cash-flow": "bank-accounts.view",
    "target-vs-actual": "targets.view",
  };
  for (const [report, from] of Object.entries(reportFrom)) g[reportPermission(report)] = [from];

  // Analysis: the menu needed analytics.view and the API the module's own view.
  const analysisFrom: Record<string, string> = {
    sales: "sales-invoices.view",
    purchase: "purchase-invoices.view",
    inventory: "items.view",
    customers: "customers.view",
    vendors: "vendors.view",
    accounting: "sales-invoices.view",
  };
  for (const [mod, from] of Object.entries(analysisFrom)) g[analysisPermission(mod)] = ["analytics.view", from];

  g["inventory.view"] = ["items.view"];
  g["barcode-labels.view"] = ["items.view"];

  for (const s of ["items", "sales", "purchase", "pos", "print-formats", "notifications"]) {
    g[`settings-${s}.view`] = ["settings.view"];
    g[`settings-${s}.edit`] = ["settings.edit"];
  }

  for (const r of HR_REPORTS) g[hrReportPermission(r.key)] = ["hr-reports.view"];

  for (const s of ["hr-payroll-settings", "hr-pf-settings", "hr-esic-settings"]) {
    g[`${s}.view`] = ["hr-payroll.view"];
    g[`${s}.edit`] = ["hr-payroll.process"];
  }
  g["hr-attendance-regularization.view"] = ["hr-attendance.view"];
  g["hr-attendance-regularization.edit"] = ["hr-attendance.edit"];

  same("hr-designations", "hr-grades", CRUD);
  same("hr-holidays", "hr-holiday-calendars", CRUD);
  same("hr-leave-types", "hr-leave-groups", CRUD);
  same("hr-leave-types", "hr-grade-leave-groups", CRUD);
  g["hr-attendance-reasons.view"] = ["hr-attendance.view"];
  for (const a of ["create", "edit", "delete"]) g[`hr-attendance-reasons.${a}`] = ["hr-attendance.edit"];
  for (const mod of ["hr-pay-components", "hr-salary-structures", "hr-pt-slabs", "hr-incentive-matrices"]) {
    g[`${mod}.view`] = ["hr-payroll.view"];
    for (const a of ["create", "edit", "delete"]) g[`${mod}.${a}`] = ["hr-payroll.process"];
  }
  return g;
}

/** Version 2: Employee Directory and Organization Tree got their own rights (both opened with hr-employees.view before). */
function legacyGrantsV2(): Record<string, string[]> {
  return {
    "hr-employee-directory.view": ["hr-employees.view"],
    "hr-employee-directory.edit": ["hr-employees.edit"],
    "hr-org-tree.view": ["hr-employees.view"],
  };
}

/** Version 3: every remaining sub-menu got rights of its own (one module per menu entry, everywhere). */
function legacyGrantsV3(): Record<string, string[]> {
  const g: Record<string, string[]> = {};
  const from = (to: string, map: Record<string, string[]>) => Object.entries(map).forEach(([a, keys]) => (g[`${to}.${a}`] = keys));

  for (const s of ["attendance", "leave", "payslips", "claims", "advances", "team"]) g[`hr-self-${s}.view`] = ["hr-self.view"];

  from("hr-attendance-monthly", { view: ["hr-attendance.view"], edit: ["hr-attendance.edit"] });
  from("hr-attendance-register", { view: ["hr-attendance.view"] });
  from("hr-attendance-corrections", { view: ["hr-attendance.view"], approve: ["hr-attendance.edit"] });
  from("hr-leave-balances", { view: ["hr-leaves.view"], allocate: ["hr-leaves.allocate"] });
  from("hr-shift-assign-employees", { view: ["hr-shifts.view", "hr-employees.view"], edit: ["hr-shifts.edit", "hr-employees.edit"] });
  from("hr-shift-assign-contractors", { view: ["hr-shifts.view", "hr-contractors.view"], edit: ["hr-shifts.edit", "hr-contractors.edit"] });
  from("hr-holiday-assign", { view: ["hr-holidays.view", "hr-employees.view"], edit: ["hr-holidays.edit", "hr-employees.edit"] });
  from("hr-settings-home", { view: ["hr-employees.view"] });

  const PV = ["hr-payroll.view"];
  from("hr-variable-pay", { view: PV, edit: ["hr-payroll.process"] });
  from("hr-variable-pay-import", { view: ["hr-payroll.process"], edit: ["hr-payroll.process"] });
  from("hr-payroll-approve", { view: PV, approve: ["hr-payroll.approve"] });
  from("hr-payroll-disburse", { view: PV, edit: ["hr-payroll.approve"] });
  from("hr-payroll-rollback", { view: PV, edit: ["hr-payroll.approve"] });
  from("hr-payroll-vouchers", { view: PV, edit: ["hr-payroll.approve"] });
  from("hr-payroll-holds", { view: PV, edit: ["hr-payroll.approve"] });
  for (const k of ["day", "increment", "da"]) from(`hr-arrears-${k}`, { view: PV, edit: ["hr-payroll.process"] });
  from("hr-gratuity", { view: PV });
  from("hr-fnf", { view: PV, process: ["hr-payroll.process"], approve: ["hr-payroll.approve"] });
  from("hr-incentive", { view: PV, process: ["hr-payroll.process"] });

  from("hr-loan-requests", { view: ["hr-loans.view"], create: ["hr-loans.create"], approve: ["hr-loans.create"] });
  from("hr-claim-settlement", { view: ["hr-claims.view"], edit: ["hr-claims.approve"] });
  from("hr-contractor-tree", { view: ["hr-contractors.view"] });
  from("hr-labour-overtime", { view: ["hr-contract-attendance.view"] });
  from("hr-asset-allocation", { view: ["hr-assets.view"], edit: ["hr-assets.edit"] });
  from("hr-asset-return", { view: ["hr-assets.view"], edit: ["hr-assets.edit"] });

  from("pos-bills", { view: ["pos.view"], cancel: ["pos.cancel"] });
  from("pos-refunds", { view: ["pos.view"], refund: ["pos.refund"], cancel: ["pos.cancel"] });
  from("pos-sessions", { view: ["pos.manage-registers"], manage: ["pos.manage-registers"] });
  from("approval-groups", { view: ["approvals.view"], manage: ["approvals.manage"] });
  return g;
}

/** Version 4: Monthly Labour Attendance and Labour Attendance Register, for whoever sees or marks the daily sheet. */
function legacyGrantsV4(): Record<string, string[]> {
  return {
    "hr-contract-attendance-monthly.view": ["hr-contract-attendance.view"],
    "hr-contract-attendance-monthly.edit": ["hr-contract-attendance.edit"],
    "hr-contract-attendance-register.view": ["hr-contract-attendance.view"],
  };
}

/** Version 5: the Leave calendar report, for whoever sees the leave register it is drawn from. */
function legacyGrantsV5(): Record<string, string[]> {
  return { [hrReportPermission("leave-calendar")]: [hrReportPermission("leave-register")] };
}

/** Version 6: Labour Payroll, for whoever sees the labour wages and does the same step on employees' payroll. */
function legacyGrantsV6(): Record<string, string[]> {
  return {
    "hr-labour-payroll.view": ["hr-labour-overtime.view"],
    "hr-labour-payroll.process": ["hr-labour-overtime.view", "hr-payroll.process"],
    "hr-labour-payroll.approve": ["hr-labour-overtime.view", "hr-payroll-approve.approve", "hr-payroll-disburse.edit", "hr-payroll-rollback.edit"],
  };
}

/** Version 7: OT Settings, for whoever manages attendance (the other time-and-leave lookups follow it too). */
function legacyGrantsV7(): Record<string, string[]> {
  return {
    "hr-ot-settings.view": ["hr-attendance.view"],
    "hr-ot-settings.create": ["hr-attendance.edit"],
    "hr-ot-settings.edit": ["hr-attendance.edit"],
    "hr-ot-settings.delete": ["hr-attendance.edit"],
  };
}

/** Version 8: Overtime Calculation, for whoever sees payroll (view) or processes it (post the overtime). */
function legacyGrantsV8(): Record<string, string[]> {
  return {
    "hr-overtime.view": ["hr-payroll.view"],
    "hr-overtime.process": ["hr-payroll.process"],
  };
}

/** Version 9: Salary Heads, for whoever has the same right on Salary Structures (structures and the employee form pick heads from it). */
function legacyGrantsV9(): Record<string, string[]> {
  return Object.fromEntries(["view", "create", "edit", "delete"].map((a) => [`hr-salary-heads.${a}`, [`hr-salary-structures.${a}`]]));
}

/** Version 10 granted the pattern Shift Rotation master (hr-shift-rotations), retired in v18. */
function legacyGrantsV10(): Record<string, string[]> {
  return {};
}

/** Version 11: lists a form or screen picks from, for whoever already opens it (the employee form needs departments, designations and shifts; Incentive Calculation needs the matrix and departments). */
function legacyGrantsV11(): Record<string, string[]> {
  return {
    "hr-departments.view": ["hr-employees.view"],
    "hr-designations.view": ["hr-employees.view"],
    "hr-shifts.view": ["hr-employees.view"],
    "hr-incentive-matrices.view": ["hr-incentive.view"],
  };
}

/** Version 12: uploading leave balances, for whoever may change leave allocations one by one (now the Import action of Leave Balances, see v17). */
function legacyGrantsV12(): Record<string, string[]> {
  return { "hr-leave-balances.import": ["hr-leave-balances.allocate"] };
}

/** Version 13: Assign Salary Structure to Contractors, opened until then by the contractor rights. */
function legacyGrantsV13(): Record<string, string[]> {
  return {
    "hr-contractor-salary-structure.view": ["hr-contractors.view"],
    "hr-contractor-salary-structure.edit": ["hr-contractors.edit"],
  };
}

/** Version 14: Day-wise Shift Roster, for whoever may assign shifts to employees. */
function legacyGrantsV14(): Record<string, string[]> {
  return {
    "hr-shift-roster.view": ["hr-shift-assign-employees.view"],
    "hr-shift-roster.edit": ["hr-shift-assign-employees.edit"],
  };
}

/** Version 15: OT Day Matrix, for whoever manages OT settings. */
function legacyGrantsV15(): Record<string, string[]> {
  return Object.fromEntries(CRUD.map((a) => [`hr-ot-matrices.${a}`, [`hr-ot-settings.${a}`]]));
}

/** Version 16: the app's Geofencing screen and location sync, for every employee portal login. */
function legacyGrantsV16(): Record<string, string[]> {
  return { "hr-self-geofence.view": ["hr-self.view"] };
}

/** Version 17: the Upload Leave Balances screen is gone; its rights are the Import action on Leave Balances. */
function legacyGrantsV17(): Record<string, string[]> {
  return { "hr-leave-balances.import": ["hr-leave-balance-upload.edit"] };
}

/** Version 18: the day-wise Shift Rotation, for whoever could see or change the old pattern rotations. */
function legacyGrantsV18(): Record<string, string[]> {
  return {
    "hr-shift-roster.view": ["hr-shift-rotations.view"],
    "hr-shift-roster.edit": ["hr-shift-rotations.edit"],
  };
}

/** Version 19: My Visitors (approving visitor passes), for every employee portal login. */
function legacyGrantsV19(): Record<string, string[]> {
  return { "hr-self-visitors.view": ["hr-self.view"] };
}

/** Version 20: the Code on Wages registers, for whoever sees the salary register (damage or loss: the asset movements). */
function legacyGrantsV20(): Record<string, string[]> {
  const salary = [hrReportPermission("salary-register")];
  return {
    [hrReportPermission("wage-code-check")]: salary,
    [hrReportPermission("wage-employee-register")]: salary,
    [hrReportPermission("wages-register")]: salary,
    [hrReportPermission("deduction-register")]: salary,
    [hrReportPermission("overtime-register")]: salary,
    [hrReportPermission("damage-loss-register")]: [hrReportPermission("asset-movement")],
    // The Compliance Reports section and the summaries added with it: to those who could open the report they grew out of.
    [hrReportPermission("fines-register")]: salary,
    [hrReportPermission("muster-roll")]: [hrReportPermission("attendance-summary")],
    [hrReportPermission("pf-form-6a")]: [hrReportPermission("pf-statement")],
    [hrReportPermission("pf-kyc")]: [hrReportPermission("pf-statement")],
    [hrReportPermission("pf-coverage")]: [hrReportPermission("pf-statement")],
    [hrReportPermission("esi-company-summary")]: [hrReportPermission("esi-statement")],
    [hrReportPermission("esi-coverage")]: [hrReportPermission("esi-statement")],
    [hrReportPermission("esi-form-5")]: [hrReportPermission("esi-statement")],
    [hrReportPermission("pt-summary")]: [hrReportPermission("pt-return")],
    [hrReportPermission("employee-salary-summary")]: salary,
    [hrReportPermission("department-summary")]: salary,
    [hrReportPermission("company-monthwise-summary")]: salary,
    [hrReportPermission("gender-summary")]: salary,
    [hrReportPermission("ot-monthwise-summary")]: salary,
    [hrReportPermission("ctc-report")]: salary,
    [hrReportPermission("increment-report")]: salary,
    [hrReportPermission("birthday-report")]: [hrReportPermission("headcount")],
    [hrReportPermission("join-left-report")]: [hrReportPermission("headcount")],
    [hrReportPermission("leave-balance-register")]: [hrReportPermission("leave-register")],
    "hr-fines.view": ["hr-pay-components.view"],
    "hr-fines.create": ["hr-pay-components.create"],
    "hr-fines.edit": ["hr-pay-components.edit"],
    "hr-fines.delete": ["hr-pay-components.delete"],
  };
}

/**
 * Grants per catalog version. A role is given only the grants of versions
 * newer than its own, so a right revoked after an earlier upgrade is never
 * handed back by a later one.
 */
export const LEGACY_GRANTS_BY_VERSION: Readonly<Record<number, Readonly<Record<string, string[]>>>> = {
  1: legacyGrantsV1(),
  2: legacyGrantsV2(),
  3: legacyGrantsV3(),
  4: legacyGrantsV4(),
  5: legacyGrantsV5(),
  6: legacyGrantsV6(),
  7: legacyGrantsV7(),
  8: legacyGrantsV8(),
  9: legacyGrantsV9(),
  10: legacyGrantsV10(),
  11: legacyGrantsV11(),
  12: legacyGrantsV12(),
  13: legacyGrantsV13(),
  14: legacyGrantsV14(),
  15: legacyGrantsV15(),
  16: legacyGrantsV16(),
  17: legacyGrantsV17(),
  18: legacyGrantsV18(),
  19: legacyGrantsV19(),
  20: legacyGrantsV20(),
};

/** Every legacy grant of every version (new key → old keys). */
export const LEGACY_GRANTS: Readonly<Record<string, string[]>> = Object.assign({}, ...Object.values(LEGACY_GRANTS_BY_VERSION));

/**
 * A role's permissions brought up to PERMISSIONS_VERSION: adds each new key
 * whose old keys the role held, drops retired keys. "*" is left alone.
 */
export function upgradePermissionList(permissions: readonly string[], fromVersion = 0): string[] {
  if (permissions.includes("*")) return [...permissions];
  const next = new Set(permissions);
  for (const [version, grants] of Object.entries(LEGACY_GRANTS_BY_VERSION)) {
    if (Number(version) <= fromVersion) continue;
    // Each version reads the list as the previous versions left it.
    const held = new Set(next);
    for (const [key, from] of Object.entries(grants)) {
      if (from.every((f) => held.has(f))) next.add(key);
    }
  }
  // Retired keys go last: grants above may still be based on them.
  return [...next].filter((p) => !RETIRED_PERMISSION_KEYS.has(p));
}
