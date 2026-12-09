import type { ExportPayload } from "@/lib/export/exporter";

/** An HR report as the API returns it: the table, plus what some report screens show around it. */
export type HrReportPayload = Omit<ExportPayload, "summary"> & {
  /**
   * Headline figures. `of` says how to work one out again when the reader
   * filters the report: "count" (rows), "count:key" (rows with a value),
   * "count:key=value", "distinct:key" or "sum:key". Without it the figure is
   * left out of a filtered report.
   */
  summary?: { label: string; value: string; of?: string }[];
  /** Extra dropdowns over a row field (which may not be a column); `values` fixes their order. */
  filters?: { key: string; label: string; values?: string[] }[];
  /** Problems to fix (error) or check (warning) before using the report. */
  issues?: { level: "error" | "warning"; message: string }[];
  /** PF statement: members that can and can't go in the ECR file. */
  ecr?: { ready: number; failing: number };
  /** Leave book: the employees to choose from. */
  people?: { id: string; label: string }[];
};

/**
 * The HR reports, in sidebar order. Kept free of server imports so the
 * sidebar (navigation.ts) and the report screen can use it as well as the
 * API (insights.ts builds each report).
 */
export const HR_REPORTS = [
  {
    key: "headcount",
    label: "Employee master (headcount)",
    needs: "none",
    description: "Everyone currently employed, with department, designation and monthly gross.",
    keywords: "employee master headcount staff list",
  },
  {
    key: "attendance-summary",
    label: "Attendance summary",
    needs: "month",
    description: "Present, absent, leave, late and loss-of-pay days per employee for a month.",
    keywords: "attendance present absent late lop monthly",
  },
  {
    key: "yearly-attendance",
    label: "Yearly attendance",
    needs: "period",
    description: "Each employee's calendar or financial year: days employed, weekly offs, holidays, working days, present, leave and absent days.",
    keywords: "yearly annual financial year working days holidays weekly off present absent leave attendance",
  },
  {
    key: "weekoff-working",
    label: "Week-off & holiday working",
    needs: "period",
    description: "Employees who worked on their weekly off or a holiday, with how many days, the hours and the dates.",
    keywords: "week off weekly off holiday working worked sunday comp off",
  },
  {
    key: "attendance-incentive",
    label: "Attendance incentive",
    needs: "year",
    description: "Days counted, the slab reached and the incentive per employee, from the first active incentive matrix.",
    keywords: "attendance incentive matrix slab reward days salary january",
  },
  {
    key: "leave-calendar",
    label: "Leave calendar",
    needs: "month",
    description: "Who is on leave on which day of a month, department by department, with requests still waiting for approval.",
    keywords: "leave calendar department wise planner who is on leave monthly absence team",
  },
  { key: "leave-register", label: "Leave register", needs: "year", description: "Every leave request filed in a year.", keywords: "leave register applications yearly" },
  {
    key: "salary-register",
    label: "Salary register",
    needs: "month",
    description: "Each employee's earnings, deductions and net pay for a month's payroll, or for a range of months.",
    keywords: "salary register payroll earnings deductions net pay",
  },
  {
    key: "salary-breakdown",
    label: "Salary breakdown",
    needs: "month",
    description: "Basic, HRA, allowances, PF, ESI and every other salary component for a month or a range of months, added up by department or by salary structure, with or without the employees.",
    keywords: "salary component breakdown break up department wise salary structure wise cost ctc basic hra pf esi",
  },
  {
    key: "form-10",
    label: "Form 10 (Overtime register)",
    needs: "month",
    description: "Overtime muster roll under the Factories Rules: who worked overtime, on which dates, for how long, and what it earns.",
    keywords: "form 10 form10 overtime muster roll register factory factories act statutory",
  },
  {
    key: "form-12",
    label: "Form 12 (Adult workers)",
    needs: "none",
    description: "Register of adult workers under the Factories Rules: everyone working now, with father's name, address, nature of work and shift.",
    keywords: "form 12 form12 register adult workers factory factories act statutory",
  },
  {
    key: "form-15",
    label: "Form 15 (Leave with wages)",
    needs: "year",
    description: "Register of leave with wages under the Factories Rules: days worked, leave earned, taken and left, and the wages for it.",
    keywords: "form 15 form15 leave with wages register earned leave factory factories act statutory",
  },
  {
    key: "form-16-leave-book",
    label: "Form 16 (Leave book)",
    needs: "year",
    description: "Each worker's own leave account under the Factories Rules: balance brought forward, leave earned, every leave taken and what is left.",
    keywords: "form 16 form16 leave book leave card earned leave factory factories act statutory",
  },
  {
    key: "form-16",
    label: "Form 16 (Income tax, TDS)",
    needs: "fy",
    description: "The salary TDS certificate: each employee's salary, deductions and TDS for a financial year (Apr–Mar) from approved payrolls, with TDS by quarter for Part A and the salary break-up for Part B. Called Form 130 from tax year 2026-27.",
    keywords: "form 16 form16 tds income tax salary certificate part a part b quarterly 24q pan form 130",
  },
  { key: "pf-statement", label: "PF statement (ECR)", needs: "month", description: "EPF, EPS and EDLI wages and contributions per member, with the ECR text file to upload on the EPFO portal.", keywords: "pf epf eps ecr provident fund statement text txt file epfo portal upload challan return" },
  { key: "esi-statement", label: "ESI statement", needs: "month", description: "ESI wages and employee/employer contributions.", keywords: "esi esic statement contribution" },
  {
    key: "bank-transfer",
    label: "Bank transfer sheet",
    needs: "month",
    description: "Account, IFSC and net pay for uploading salary payments to your bank.",
    keywords: "bank transfer salary upload ifsc neft",
  },
  {
    key: "loans-outstanding",
    label: "Loans outstanding",
    needs: "none",
    description: "Active loans and advances with what is still to be recovered.",
    keywords: "loans advances outstanding recovery emi",
  },
  {
    key: "asset-register",
    label: "Asset register",
    needs: "none",
    description: "Every asset with its category, serial number, value, condition, status and who holds it now.",
    keywords: "asset register list laptop inventory value status",
  },
  {
    key: "assets-with-employees",
    label: "Assets with employees",
    needs: "none",
    description: "Assets currently allocated, with the employee, since when, days held and whether they are overdue.",
    keywords: "assets with employees allocated held overdue pending return",
  },
  {
    key: "asset-movement",
    label: "Asset allocation & returns",
    needs: "period",
    description: "Assets allocated and returned in a calendar or financial year, with outcome, condition and amounts to recover.",
    keywords: "asset allocation return movement history issued returned lost damaged recovery",
  },
  { key: "exits", label: "Exits / attrition", needs: "year", description: "Employees who left in a year, with an approximate attrition rate.", keywords: "exits attrition resigned left turnover" },
] as const;

export type HrReportKey = (typeof HR_REPORTS)[number]["key"];

/** Reports listed under "Incentive Reports" in the sidebar instead of "HR Reports". */
export const INCENTIVE_REPORT_KEYS: ReadonlySet<string> = new Set(["yearly-attendance", "weekoff-working", "attendance-incentive"]);

/** Reports listed under "Statutory Forms" in the sidebar. */
export const STATUTORY_FORM_KEYS: ReadonlySet<string> = new Set(["form-10", "form-12", "form-15", "form-16-leave-book", "form-16"]);

export function hrReport(key: string) {
  return HR_REPORTS.find((r) => r.key === key);
}

/**
 * How the HR Reports page groups the reports (keys of HR_REPORTS). A report
 * that is in no group still shows, under "Other reports", so a new one is
 * never lost from the page.
 */
export const HR_REPORT_CATEGORIES: readonly { key: string; label: string; keys: readonly string[] }[] = [
  { key: "people", label: "People & Attendance", keys: ["headcount", "attendance-summary", "yearly-attendance", "weekoff-working", "leave-calendar", "leave-register", "exits"] },
  { key: "payroll", label: "Payroll & Salary", keys: ["salary-register", "salary-breakdown", "bank-transfer", "attendance-incentive", "loans-outstanding"] },
  { key: "statutory", label: "PF & ESI", keys: ["pf-statement", "esi-statement"] },
  { key: "forms", label: "Statutory Forms", keys: ["form-10", "form-12", "form-15", "form-16-leave-book", "form-16"] },
  { key: "assets", label: "Assets", keys: ["asset-register", "assets-with-employees", "asset-movement"] },
];
