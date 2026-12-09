/**
 * Guided flows: the screens that make up one job (payroll setup, a month's
 * payroll, TDS, gratuity), in order. Shown in the help drawer of each screen
 * on the way ("step 3 of 6"), on the HR Settings hub, and played as a product
 * tour that walks from screen to screen (src/lib/tour).
 *
 * Plain data (no server imports) so client screens can use it. A step's `topic`
 * is the help topic key its screen passes to <PageHeader help>, which is how a
 * screen knows where it sits in a flow.
 */

export type TourSide = "top" | "right" | "bottom" | "left";

export interface FlowStep {
  /** Help topic of the screen (PAYROLL_HELP key); also the step's id. */
  key: string;
  label: string;
  href: string;
  /** One line under the label on the stepper. */
  detail: string;
  /** What the tour says on this screen. Falls back to label + detail. */
  tour?: {
    body: string;
    bullets?: string[];
    tip?: string;
    /** CSS selector to highlight; default the page header. `[data-field="x"]` is a form field. */
    target?: string;
    side?: TourSide;
  };
  /** Outside the app (portal, bank): the stepper shows it as an off-screen step. */
  external?: boolean;
}

export interface HelpFlow {
  key: string;
  title: string;
  /** One sentence on the flow card. */
  summary: string;
  /** Who does it and how often. */
  cadence: string;
  steps: FlowStep[];
}

export const HELP_FLOWS: HelpFlow[] = [
  {
    key: "payroll-setup",
    title: "Payroll setup",
    summary: "Do these once. After that, adding an employee is: pick a salary structure, type the salary amount, save.",
    cadence: "Once, before the first payroll",
    steps: [
      {
        key: "hr-payroll-settings",
        label: "Payroll Settings",
        href: "/hr/settings/payroll",
        detail: "Is the salary you type monthly or annual, and what is mandatory on an employee.",
        tour: { body: "Start here. Choose whether salaries are typed per month or per year, and what the employee form insists on.", bullets: ["Monthly or annual salary entry", "Restrict salary on a missing PF number or pending leave", "PF / ESI / PT ticks for new employees"] },
      },
      { key: "hr-pf-settings", label: "PF Settings", href: "/hr/settings/pf", detail: "PF rates and the wage ceiling.", tour: { body: "Provident fund rates and the wage ceiling every payslip uses.", tip: "The statutory ceiling is ₹25,000 from 17 September 2026." } },
      { key: "hr-esic-settings", label: "ESIC Settings", href: "/hr/settings/esic", detail: "ESI rates and the ₹21,000 gross limit.", tour: { body: "Employee State Insurance rates. ESI applies only while the full-month gross is within the limit." } },
      { key: "hr-pt-slabs", label: "PT Slabs", href: "/hr-pt-slabs", detail: "Professional tax by monthly gross, for your state.", tour: { body: "One row per gross band with the monthly tax. Once a slab exists, payroll takes PT from here." } },
      { key: "hr-salary-heads", label: "Salary Heads", href: "/hr-salary-heads", detail: "Optional: heads of your own, such as DA or Medical.", tour: { body: "Add any fixed head beyond Basic, HRA, Conveyance, Special and Other allowance. Structures can then split a gross into it.", tip: "Skip this if the five built-in heads are enough." } },
      { key: "hr-salary-structures", label: "Salary Structures", href: "/hr-salary-structures", detail: "How a gross splits into basic, HRA, conveyance and the rest.", tour: { body: "A template that splits one gross amount into heads: % of gross, % of basic, fixed, and one Balance line." } },
      {
        key: "hr-employees",
        label: "Employees",
        href: "/hr-employees",
        detail: "Pick the structure and type only the salary amount.",
        tour: { body: "Every person on the monthly payroll. Choose their salary structure and type the salary amount: the heads fill in by themselves." },
      },
      { key: "hr-pay-components", label: "Pay Components", href: "/hr-pay-components", detail: "Monthly extras: bonus, overtime, incentive, canteen recovery.", tour: { body: "One-off monthly items on top of the fixed salary, such as bonus, overtime or a canteen recovery." } },
      { key: "payroll", label: "Run Payroll", href: "/hr/payroll", detail: "Attendance → payslips → approve → pay.", tour: { body: "All set. Each month: run payroll, review the payslips, approve, then disburse." } },
    ],
  },
  {
    key: "monthly-payroll",
    title: "Monthly payroll",
    summary: "The same steps every month, from attendance to the PF return.",
    cadence: "Every month",
    steps: [
      { key: "attendance-register", label: "Check attendance", href: "/hr/attendance/register", detail: "Unmarked days, leave and loss-of-pay for the month.", tour: { body: "Look over the month's register first. Unmarked working days are paid as present, so mark absences before payroll." } },
      { key: "payroll-variables", label: "Variable pay", href: "/hr/payroll/variables", detail: "Bonus, overtime, incentive and recoveries for the month.", tour: { body: "Enter the month's one-off amounts per employee, or import them from Excel." } },
      { key: "payroll", label: "Generate payroll", href: "/hr/payroll", detail: "One draft run with a payslip per employee.", tour: { body: "Run payroll for the month. Every employee gets a draft payslip with PF, ESI, PT and TDS worked out." } },
      { key: "payroll-approve", label: "Approve", href: "/hr/payroll/approve", detail: "Locks attendance, recovers loans, posts the salary journal.", tour: { body: "Approving locks the month's attendance and leave, records loan instalments and posts the salary journal." } },
      { key: "payroll-disburse", label: "Disburse", href: "/hr/payroll/disburse", detail: "Bank transfer sheet, then mark paid.", tour: { body: "Download the bank transfer sheet, pay salaries, then mark the run paid." } },
      { key: "pf-statement", label: "PF return (ECR)", href: "/hr/reports/pf-statement", detail: "Upload the ECR file on the EPFO portal by the 15th.", tour: { body: "Download the ECR text file and upload it on the EPFO employer portal by the 15th of next month." } },
    ],
  },
  {
    key: "tds",
    title: "TDS on salary",
    summary: "Tax deducted from salary: set it per employee, deduct it in payroll, deposit it monthly, file quarterly, certify yearly.",
    cadence: "Monthly deposit · quarterly return · yearly Form 16",
    steps: [
      {
        key: "hr-employees",
        label: "PAN and monthly TDS",
        href: "/hr-employees/new",
        detail: "Each employee's PAN and the tax to deduct per month.",
        tour: {
          body: "Work out each employee's tax for the year (salary, regime, declared investments) and divide what is left to deduct by the months remaining. Type that as TDS per month.",
          bullets: ["PAN is under Statutory & bank. Without a valid PAN, TDS is at least 20%.", "Revise TDS from the employee's History tab when the salary, declarations or proofs change."],
          target: '[data-field="monthlyTds"]',
          side: "top",
        },
      },
      {
        key: "payroll",
        label: "Deduct in payroll",
        href: "/hr/payroll",
        detail: "TDS shows on the payslip as “Income tax (TDS)”.",
        tour: { body: "Generating payroll deducts each employee's monthly TDS. It shows on the payslip as “Income tax (TDS)”. Nothing is deducted for a month with no earnings." },
      },
      {
        key: "payroll-vouchers",
        label: "TDS Payable in the books",
        href: "/hr/payroll/vouchers",
        detail: "Approving payroll credits TDS Payable.",
        tour: { body: "With accounting on, approving the run posts the salary journal: the TDS deducted is credited to TDS Payable, the liability you clear when you deposit it." },
      },
      {
        key: "tds-deposit",
        label: "Deposit by the 7th",
        href: "/account-vouchers",
        detail: "Pay on the income-tax portal (challan 281); record it against TDS Payable.",
        external: true,
        tour: {
          body: "Deposit the month's TDS on the income-tax portal (e-Pay Tax, challan 281, TDS on salary) by the 7th of the next month. March's TDS is due by 30 April.",
          bullets: ["Record the payment as a journal: Dr TDS Payable, Cr Bank.", "Keep the challan's BSR code, date and serial number for the quarterly return."],
          tip: "Late deposit costs interest of 1.5% a month.",
        },
      },
      {
        key: "form-16",
        label: "Quarterly return and Form 16",
        href: "/hr/reports/form-16",
        detail: "TDS by quarter for Form 24Q; the certificate by 15 June.",
        tour: {
          body: "This report gives each employee's salary and TDS by quarter. Use it to file the quarterly salary TDS return (Form 24Q) and to check Form 16 before you hand it out.",
          bullets: ["Returns are due 31 July, 31 October, 31 January and 31 May.", "Download Part A from TRACES; Part B is the salary working shown here.", "Hand Form 16 to employees by 15 June."],
          tip: "From tax year 2026-27 the new Income-tax Rules rename these forms (Form 16 becomes Form 130).",
        },
      },
    ],
  },
  {
    key: "gratuity",
    title: "Gratuity",
    summary: "Track the liability while people work, provide for it each year, and pay it in the full & final settlement.",
    cadence: "Yearly provision · on every exit",
    steps: [
      {
        key: "hr-employees",
        label: "Joining date and basic",
        href: "/hr-employees/new",
        detail: "Service is counted from the date of joining; the amount from the last basic.",
        tour: {
          body: "Gratuity depends on two things on the employee record: the date of joining (service) and the basic salary from their salary structure.",
          target: '[data-field="dateOfJoining"]',
          side: "top",
        },
      },
      {
        key: "gratuity",
        label: "Gratuity calculation",
        href: "/hr/payroll/gratuity",
        detail: "Accrued and payable for everyone, as of any date.",
        tour: {
          body: "Basic × 15 / 26 × completed years, for everyone on the rolls. A final part-year over six months counts as a full year.",
          bullets: ["Accrued: what has built up so far, for the provision.", "Payable: what you would owe if they left that day (5+ years of service).", "Capped at ₹20,00,000."],
        },
      },
      {
        key: "gratuity-provision",
        label: "Year-end provision",
        href: "/account-vouchers",
        detail: "Book the year's increase in accrued gratuity.",
        external: true,
        tour: {
          body: "At the year end, take the accrued liability as of 31 March, compare it with last year's, and book the increase as a journal: Dr Gratuity expense, Cr Provision for gratuity.",
          tip: "An actuarial valuation may be needed for your audit; ask your accountant.",
        },
      },
      {
        key: "fnf",
        label: "Pay on exit (F&F)",
        href: "/hr/payroll/fnf",
        detail: "The settlement adds gratuity from service up to the last working day.",
        tour: {
          body: "When someone leaves, the full & final settlement works out their gratuity from service up to the last working day, with salary, leave encashment and recoveries.",
          bullets: ["Approve, then mark paid.", "Pay within 30 days of the exit, or interest is due.", "Gratuity up to ₹20 lakh is tax-free for the employee."],
        },
      },
    ],
  },
];

export function helpFlow(key: string): HelpFlow | undefined {
  return HELP_FLOWS.find((f) => f.key === key);
}

/** The flows a screen's help topic is a step of, with its position in each. */
export function flowsForTopic(topic: string): { flow: HelpFlow; index: number }[] {
  return HELP_FLOWS.flatMap((flow) => {
    const index = flow.steps.findIndex((s) => s.key === topic);
    return index >= 0 ? [{ flow, index }] : [];
  });
}
