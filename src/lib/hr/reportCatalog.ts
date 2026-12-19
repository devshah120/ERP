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
  /** Reports for one person at a time (leave book, PF ledger, tax calculation sheet): the employees to choose from. */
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
  {
    key: "pf-left-employees",
    label: "PF report - left employees",
    needs: "month",
    description: "PF members who left in a month, with UAN, dates and the EPFO exit reason code to mark their exit on the portal.",
    keywords: "pf left employees exit leavers mark exit epfo uan reason code cessation retirement form 10",
  },
  {
    key: "pf-form-2",
    label: "PF Form 2 (Nomination)",
    needs: "none",
    description: "Nomination and declaration for EPF and EPS: each member's particulars and nominee, with what is missing.",
    keywords: "pf form 2 form2 nomination declaration nominee epf eps family e-nomination",
  },
  {
    key: "pf-form-5",
    label: "PF Form 5 (New members)",
    needs: "month",
    description: "Return of employees joining the PF for the first time in a month.",
    keywords: "pf form 5 form5 new members joiners joining entrants return epf",
  },
  {
    key: "pf-form-10c",
    label: "PF Form 10C (Pension withdrawal)",
    needs: "period",
    description: "Leavers' EPS service, wages and contributions, and whether they take the withdrawal benefit or a scheme certificate.",
    keywords: "pf form 10c form10c eps pension withdrawal benefit scheme certificate leavers",
  },
  {
    key: "pf-form-19",
    label: "PF Form 19 (Final settlement)",
    needs: "period",
    description: "Leavers' EPF final settlement: employee and employer share paid in, exit reason, bank account and PAN.",
    keywords: "pf form 19 form19 final settlement withdrawal epf claim leavers",
  },
  {
    key: "pf-ledger",
    label: "PF ledger",
    needs: "fy",
    description: "Each member's yearly PF account (Form 3A): EPF wages, employee and employer share, EPS, and PF loans month by month.",
    keywords: "pf ledger printing form 3a annual contribution card member account trust",
  },
  {
    key: "pf-summary",
    label: "PF summary report",
    needs: "fy",
    description: "Month-wise PF totals of a financial year: members, wages, contributions and challan accounts 1, 2, 10 and 21.",
    keywords: "pf summary month wise yearly challan account 1 2 10 21 epf eps edli total form 6a",
  },
  {
    key: "pf-loan-register",
    label: "PF loan register",
    needs: "period",
    description: "Every PF loan issued from your PF trust in the period, with instalments, recovered and outstanding.",
    keywords: "pf loan register ledger trust issued",
  },
  {
    key: "pf-loan-outstanding",
    label: "PF loan outstanding",
    needs: "none",
    description: "Active PF loans with the amount outstanding, instalments left and expected closing month.",
    keywords: "pf loan outstanding balance summary trust",
  },
  {
    key: "pf-loan-deduction",
    label: "PF loan deduction",
    needs: "month",
    description: "PF loan instalments recovered in a month, member by member.",
    keywords: "pf loan deduction recovery instalment emi monthly trust",
  },
  {
    key: "pf-loan-bank-statement",
    label: "Bank statement for PF loan",
    needs: "period",
    description: "PF loans paid out in the period with the member's bank account and IFSC, for the payment upload.",
    keywords: "pf loan bank statement transfer neft upload ifsc payment trust",
  },
  { key: "esi-statement", label: "ESIC return", needs: "month", description: "ESIC monthly contribution in the portal's upload layout: IP number, days, wages, reason code and last working day.", keywords: "esi esic return statement contribution monthly upload reason code" },
  {
    key: "esic-register",
    label: "ESIC employee register",
    needs: "none",
    description: "Employees covered by ESI with IP number, personal details, nominee and monthly gross.",
    keywords: "esic esi employee register ip number insured person form 7 form 1 details",
  },
  {
    key: "pt-return",
    label: "PT return (Form 5)",
    needs: "month",
    description: "Professional tax deducted in a month, by slab of monthly gross, for the state's monthly return.",
    keywords: "pt professional tax return form 5 form iii monthly slab challan state",
  },
  {
    key: "form-24q",
    label: "Form 24Q (TDS return)",
    needs: "fy",
    description: "Quarterly TDS return on salary (Annexure I): salary paid and TDS per employee per month, by quarter.",
    keywords: "form 24q 24 q tds return quarterly salary 192 annexure deductee rpu",
  },
  {
    key: "tax-calculation-sheet",
    label: "Tax calculation sheet",
    needs: "fy",
    description: "One employee's income tax worked out line by line for the year, new and old regime side by side.",
    keywords: "tax calculation sheet income tax computation regime old new employee tds working",
  },
  {
    key: "tax-projection",
    label: "Tax projection report",
    needs: "fy",
    description: "Each employee's projected salary and tax for the year, TDS so far and the monthly TDS needed for the rest of it.",
    keywords: "tax projection projected income tax tds monthly estimate annual",
  },
  {
    key: "tax-declaration",
    label: "Tax declaration report",
    needs: "fy",
    description: "Each employee's tax regime and declared investments (80C, 80D, rent, home loan…), and who hasn't declared.",
    keywords: "tax declaration investment declaration 80c 80d hra rent regime proofs",
  },
  {
    key: "advance-register",
    label: "Register of advance (Form XXII)",
    needs: "period",
    description: "Advances of wages given in the period, their purpose and each instalment recovered.",
    keywords: "register of advances advance form xxii 22 wages minimum wages contract labour statutory",
  },
  {
    key: "bonus-register",
    label: "Bonus register (Form C)",
    needs: "fy",
    description: "Payment of Bonus Act register: days worked, wages, the minimum bonus at 8.33% and bonus paid, per employee.",
    keywords: "bonus register form c payment of bonus act 8.33 statutory annual",
  },
  {
    key: "wage-employee-register",
    label: "Employee register (Code on Wages)",
    needs: "month",
    description: "Code on Wages Sec. 50 employee register: profile, wage rate, days worked, gross and net pay, bank and payment reference.",
    keywords: "employee register code on wages 2019 section 50 muster roll form b d ii x wage register statutory labour code",
  },
  {
    key: "wages-register",
    label: "Register of wages (Code on Wages)",
    needs: "month",
    description: "Basic, DA, retaining allowance, overtime wages, statutory deductions, date and mode of payment (Sec. 15–17, 50).",
    keywords: "register of wages code on wages form ii xvii state wage register basic da retaining allowance payment date mode labour code",
  },
  {
    key: "deduction-register",
    label: "Register of deductions & fines",
    needs: "month",
    description: "Every deduction against the 50% cap (Sec. 18) and fines against the 3% cap (Sec. 19), per employee.",
    keywords: "register of fines deductions form i xxi code on wages section 18 19 50% cap 3% fine labour code",
  },
  {
    key: "overtime-register",
    label: "Overtime register (Code on Wages)",
    needs: "month",
    description: "Overtime hours, normal and overtime rates and overtime wages, checked against twice the normal rate (Sec. 14).",
    keywords: "overtime register form iv overtime muster code on wages section 14 twice 2x rate osh code labour code",
  },
  {
    key: "damage-loss-register",
    label: "Damage or loss register",
    needs: "period",
    description: "Assets entrusted and lost or damaged, the amount recovered and the instalments the 50% deduction cap needs (Sec. 18, 21).",
    keywords: "damage loss register form xx deduction code on wages section 18 21 asset recovery instalments labour code",
  },
  {
    key: "wage-code-check",
    label: "Code on Wages compliance check",
    needs: "month",
    description: "Per employee: the 50% wages definition, deductions and fines against their caps and the overtime rate, with what to fix.",
    keywords: "code on wages compliance check 50% wages definition deduction cap fine cap overtime multiplier labour code audit validation",
  },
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

/** Reports listed under "Labour Incentive" in the sidebar instead of "HR Reports". */
export const INCENTIVE_REPORT_KEYS: ReadonlySet<string> = new Set(["yearly-attendance", "weekoff-working", "attendance-incentive"]);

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
  { key: "statutory", label: "PF, ESIC & PT Returns", keys: ["pf-statement", "pf-left-employees", "esi-statement", "esic-register", "pt-return"] },
  { key: "pf-forms", label: "PF Forms", keys: ["pf-form-2", "pf-form-5", "pf-form-10c", "pf-form-19"] },
  { key: "pf-trust", label: "PF Trust & PF Loans", keys: ["pf-loan-outstanding", "pf-loan-deduction", "pf-loan-bank-statement", "pf-loan-register", "pf-ledger", "pf-summary"] },
  { key: "tax", label: "Income Tax", keys: ["form-16", "form-24q", "tax-calculation-sheet", "tax-projection", "tax-declaration"] },
  { key: "forms", label: "Statutory Forms & Registers", keys: ["form-10", "form-12", "form-15", "form-16-leave-book", "advance-register", "bonus-register"] },
  {
    key: "wage-code",
    label: "Code on Wages, 2019",
    keys: ["wage-code-check", "wage-employee-register", "wages-register", "deduction-register", "overtime-register", "damage-loss-register"],
  },
  { key: "assets", label: "Assets", keys: ["asset-register", "assets-with-employees", "asset-movement"] },
];
