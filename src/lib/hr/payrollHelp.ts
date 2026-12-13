/**
 * "How this works" help, opened from the ? next to a screen's title
 * (<PageHeader help="key">, see components/help/HelpButton). Plain data (no
 * server imports) so client screens can use it. Keyed by the settings section,
 * master resource key or report key; the order of screens in a job lives in
 * helpFlows.ts.
 */

export interface HelpTopic {
  title: string;
  /** One or two sentences: what this screen is for. */
  purpose: string;
  /** Where it sits in the setup order and what reads it. */
  steps: string[];
  /** A worked example with real numbers. */
  example?: { title: string; rows: [string, string][]; note?: string };
  tips?: string[];
}

export const PAYROLL_HELP: Record<string, HelpTopic> = {
  "hr-payroll-settings": {
    title: "Payroll Settings",
    purpose: "Workspace-wide payroll rules. Set these once, before the first salary structure and employee.",
    steps: [
      "Salary amount entered as: choose Monthly if you type ₹25,000 for a ₹25,000-a-month employee, or Annual if you type ₹3,00,000. Annual amounts are divided by 12.",
      "Restrict salary if PF account no. is missing: payslips are not generated while a PF-deducted employee has no UAN or PF number. The error names them.",
      "Restrict salary if leaves are pending: a payroll month can't be approved while leave requests in that month wait for a decision.",
      "Employee configurations: what the employee form insists on, and the PF / ESI / PT ticks a new employee starts with.",
    ],
    tips: ["Payroll cycle is always the calendar month (1st to last day). Attendance and leave follow the same month."],
  },
  "hr-pf-settings": {
    title: "PF Settings",
    purpose: "Provident fund rates used on every payslip of employees with “Deduct Provident Fund” ticked.",
    steps: [
      "PF wages = earned basic (basic after loss-of-pay days), capped at the wage ceiling when “Deduct PF up to ceiling” is ticked.",
      "Employee share = PF wages × employee rate. Employer share = PF wages × employer rate (shown on the payslip and posted to accounts).",
      "The statutory ceiling is ₹25,000 from 17 September 2026; it was ₹15,000 before. Set the ceiling you want payroll to use from now on: approved payslips are not changed, and a draft has to be generated again.",
      "Untick “PF applicable” to stop PF for the whole workspace without touching each employee.",
    ],
    example: {
      title: "Basic ₹30,000, full month, 12%, ceiling ₹25,000",
      rows: [
        ["PF wages", "₹25,000 (capped)"],
        ["Employee PF (12%)", "₹3,000"],
        ["Employer PF (12%)", "₹3,000"],
      ],
      note: "With the cap off, PF would be 12% of ₹30,000 = ₹3,600 each.",
    },
    tips: ["The monthly return is on HR Reports → PF statement (ECR): download the ECR text file and upload it on the EPFO employer portal."],
  },
  "hr-esic-settings": {
    title: "ESIC Settings",
    purpose: "Employee State Insurance rates for employees with “Deduct ESI” ticked.",
    steps: [
      "ESI applies in a month only when the employee's full-month gross is at or under the gross limit (₹21,000 by law).",
      "Employee share = earned gross × employee rate; employer share = earned gross × employer rate. Both round up to the rupee.",
      "Bonus kept out of ESI (Pay Components → untick “Counts towards ESI wages”) is excluded from ESI wages.",
      "ESI calculated on “Basic salary”: the limit is checked on the full-month basic and both shares are taken on the earned basic alone; allowances, overtime and other variable pay are left out.",
    ],
    example: {
      title: "Gross ₹18,000, full month, defaults (0.75% / 3.25%)",
      rows: [
        ["ESI wages", "₹18,000"],
        ["Employee ESI (0.75%)", "₹135"],
        ["Employer ESI (3.25%)", "₹585"],
      ],
    },
  },
  "hr-pt-slabs": {
    title: "Professional Tax Slabs",
    purpose: "Professional tax by monthly gross. Once any active slab exists, payroll takes PT from the slabs instead of each employee's fixed PT amount.",
    steps: [
      "Add one row per band: gross from, gross up to (0 = no upper limit) and the monthly tax.",
      "February amount: states like Maharashtra charge more in February (₹300 instead of ₹200). Leave 0 to use the normal amount.",
      "Employees with “Deduct Professional Tax” unticked never pay PT.",
    ],
    example: {
      title: "Gujarat (demo slabs)",
      rows: [
        ["Up to ₹11,999", "₹0"],
        ["₹12,000 and above", "₹200"],
      ],
      note: "Check your state's current notification before going live: slabs change.",
    },
  },
  "hr-salary-structures": {
    title: "Salary Structures",
    purpose: "A template that splits one gross amount into salary heads. Assign it to an employee and you only type the salary amount.",
    steps: [
      "Add one line per head: Basic, HRA, Conveyance, Special allowance, Other allowance, and any head you added under Salary Heads (DA, Medical…).",
      "Each line is a % of gross, a % of basic, a fixed amount, or the Balance. Exactly one line must be the Balance (usually Special allowance): it takes whatever is left, so the heads always add up to the gross.",
      "Use the ▲ ▼ arrows on a line to move it: the employee's salary sheet and payslips list the heads in this order (for example Special allowance third, before Conveyance). The order doesn't change any amount.",
      "On the employee form, choose the structure and type the salary amount. Basic, HRA and the rest fill in as you type and can't be typed over.",
      "Changing a structure does not re-split existing employees. Open an employee, press “Split again” under the salary amount and save to use the new lines.",
    ],
    example: {
      title: "Standard Staff (demo) on a ₹30,000 monthly gross",
      rows: [
        ["Basic: 50% of gross", "₹15,000"],
        ["HRA: 40% of basic", "₹6,000"],
        ["Conveyance: fixed", "₹1,600"],
        ["Special allowance: balance", "₹7,400"],
        ["Total", "₹30,000"],
      ],
      note: "Payroll then takes PF 12% of ₹15,000 = ₹1,800 and PT from the slabs; ESI is off because the gross is over ₹21,000.",
    },
  },
  "hr-salary-heads": {
    title: "Salary Heads",
    purpose: "Fixed monthly heads of your own on top of Basic, HRA, Conveyance, Special and Other allowance: Dearness allowance, Medical, LTA, Washing allowance…",
    steps: [
      "Add the head with a short code (shown on payslips) and a name. The code can't change once a structure or an employee uses it.",
      "Tick “Counts towards PF wages” for a head PF is due on along with basic, such as dearness allowance. Untick “Counts towards ESI wages” for a head ESI does not cover.",
      "Add a line for it in a Salary Structure (% of gross, % of basic, fixed, or the balance). Employees on that structure get its amount under Additional heads when their salary is split.",
      "Payroll pays it every month like the built-in heads, less loss-of-pay days. Salary revisions on the History tab can change it, and a backdated raise is paid as arrears.",
      "A head in use can't be deleted: take it out of the structures and employees first, or mark it inactive.",
      "The five built-in heads are listed first. Use Edit on any of them to rename it on payslips or change whether it counts towards PF and ESI wages; their codes stay fixed.",
    ],
    example: {
      title: "Basic 40% of gross, DA 10% of basic (in PF wages), on ₹30,000",
      rows: [
        ["Basic: 40% of gross", "₹12,000"],
        ["DA: 10% of basic", "₹1,200"],
        ["HRA: 40% of basic", "₹4,800"],
        ["Special allowance: balance", "₹12,000"],
        ["Total", "₹30,000"],
      ],
      note: "PF wages are basic + DA = ₹13,200, so PF is 12% of ₹13,200 = ₹1,584.",
    },
  },
  "hr-employees": {
    title: "Employees and salary",
    purpose: "Every person on your monthly payroll. Workers paid by the day through a contractor belong in Contract Labour instead.",
    steps: [
      "Fill in personal, job and bank details. Mobile number, department, designation, grade and salary structure are required.",
      "Under Salary, choose a Salary structure and type the Salary amount (monthly or annual, as Payroll Settings says): the heads fill in as you type.",
      "Tick PF / ESI / PT as they apply. New employees start with the defaults from Payroll Settings.",
    ],
  },
  "hr-pay-components": {
    title: "Pay Components",
    purpose: "One-off monthly items on top of the fixed salary: bonus, overtime pay, incentive, canteen or other recoveries.",
    steps: [
      "Earning components are added to gross; deduction components are taken after statutory deductions.",
      "Enter the month's amounts under Payroll → Variable Pay (or import them from Excel), then generate payroll.",
      "Untick “Counts towards ESI wages” for items ESI does not cover, such as an annual bonus.",
    ],
  },
  payroll: {
    title: "Generate Payroll",
    purpose: "A payroll run per month, for everyone or one department at a time: a payslip per employee from their salary, attendance and the month's variable pay.",
    steps: [
      "Check the month's attendance first: unmarked working days are paid as present, so mark absences and approve leave before you run.",
      "Run payroll for the month, for all departments or just one. Each employee gets a draft payslip: earned heads after loss-of-pay days, variable pay, then PF, ESI, PT, TDS and loan instalments.",
      "Open the run and look over the payslips. Changed attendance or variable pay? Generate it again: drafts are replaced.",
      "Approve it (Approve / Reject Payroll), then pay it (Disburse Payroll).",
    ],
    example: {
      title: "₹30,000 gross, 1 loss-of-pay day in a 30-day month",
      rows: [
        ["Earned gross (29 / 30)", "₹29,000"],
        ["PF (12% of earned basic ₹14,500)", "− ₹1,740"],
        ["PT", "− ₹200"],
        ["TDS (as set on the employee)", "− ₹1,000"],
        ["Net pay", "₹26,060"],
      ],
    },
    tips: [
      "Payroll employees are everyone on the rolls that month, less blocked salaries (Block / Unblock Payroll) and people with an approved full & final settlement.",
      "Paying department by department: run each department on its own, then \"All departments\" pays everyone not yet in a run. Approving a department's run locks only its people's attendance and pay.",
    ],
  },
  "payroll-approve": {
    title: "Approve / Reject Payroll",
    purpose: "Check a drafted run and approve it. Approval makes the month final.",
    steps: [
      "Approving re-checks attendance and variable pay; if either changed since the draft, generate the run again first.",
      "Days nobody marked are refused unless you choose to pay them as present (the count is kept on the run).",
      "Approval locks the month's attendance and leave, records loan instalments, marks payroll claims reimbursed and posts the salary journal.",
    ],
    tips: ["Found a mistake after approving? Rollback Payroll reverses all of it, as long as the run is not paid."],
  },
  "payroll-disburse": {
    title: "Disburse Payroll",
    purpose: "Pay an approved run and record it as paid.",
    steps: [
      "Download the bank transfer sheet (HR Reports → Bank transfer sheet) and upload it on your bank's portal.",
      "Mark the run paid with the payment date and mode. With accounting on, this posts the salary payment voucher.",
    ],
    tips: ["A paid run is final: it can no longer be rolled back."],
  },
  "payroll-vouchers": {
    title: "Voucher Posting",
    purpose: "The accounting entries payroll makes, when the workspace also has ERP accounts.",
    steps: [
      "Approving a run posts the salary journal: Dr Salaries & Wages and Employer PF & ESI; Cr PF, ESI, PT and TDS Payable, loan recovery and Salaries Payable (net pay).",
      "Marking it paid posts the payment: Dr Salaries Payable, Cr Bank or Cash.",
      "Rolling an approved run back posts the reversal.",
    ],
    example: {
      title: "One employee, ₹30,000 gross, basic ₹15,000",
      rows: [
        ["Dr Salaries & Wages", "₹30,000"],
        ["Dr Employer PF & ESI", "₹1,800"],
        ["Cr PF Payable (both shares)", "₹3,600"],
        ["Cr PT Payable", "₹200"],
        ["Cr TDS Payable", "₹1,000"],
        ["Cr Salaries Payable", "₹27,000"],
      ],
      note: "Debits and credits are both ₹31,800.",
    },
    tips: ["Statutory payables are cleared when you deposit them: record the challan as a journal (Dr TDS Payable, Cr Bank)."],
  },
  gratuity: {
    title: "Gratuity Calculation",
    purpose: "Gratuity built up by everyone on the rolls, as of any date: accrued for your books, payable if they left that day.",
    steps: [
      "Gratuity = last basic × 15 / 26 × completed years of service. A final part-year over six months counts as a full year.",
      "Payable only after 5 years of continuous service (not needed on death or disablement). Accrued counts everyone, for the provision.",
      "The amount is capped at ₹20,00,000.",
      "Pick 31 March as the date to get the year-end liability for your gratuity provision.",
    ],
    example: {
      title: "Basic ₹20,000, 7 years 8 months of service",
      rows: [
        ["Years counted", "8 (8 months > 6)"],
        ["₹20,000 × 15 / 26", "₹11,538.46 a year"],
        ["Gratuity (× 8)", "₹92,307.69"],
      ],
    },
    tips: ["The full & final settlement pays it on exit. Check the rules with your payroll advisor before relying on them."],
  },
  fnf: {
    title: "Full & Final Settlement",
    purpose: "Everything owed to, or by, an employee who is leaving, settled in one statement.",
    steps: [
      "Start a settlement with the last working day. It adds salary for unpaid months, leave encashment, gratuity, pending arrears and notice pay, less notice recovery and outstanding loans.",
      "Add or change lines if needed (a bonus, an asset not returned), then approve. Approval recalculates and refuses figures that changed since.",
      "Approving records the exit and recovers the loans. Mark it paid when the money goes out.",
    ],
    tips: ["Gratuity is due within 30 days of the exit. Leave encashment and notice pay use the monthly amount ÷ 30 per day."],
  },
  "hr-labour-payroll": {
    title: "Labour Payroll",
    purpose: "Turns contract workers' attendance, overtime and incentive into a wage sheet per contractor that you approve and pay.",
    steps: [
      "Mark the workers' days and in/out times on Labour Attendance or Monthly Attendance. Days nobody marked are not paid.",
      "If workers earn an incentive, add it on Labour Incentive. This screen warns you when one has been earned but is not in the wages.",
      "Generate wages: one draft per contractor. Open it, check the workers and type in deductions (advance, canteen).",
      "Approve: the figures, attendance and incentive of that contractor are locked for the month. Print the wage sheet, then Mark paid.",
    ],
    example: {
      title: "30 days at ₹600, 1 hour overtime, 1 incentive day, ₹500 advance",
      rows: [
        ["Wages (30 × ₹600)", "₹18,000.00"],
        ["Overtime (1 h × ₹600 ÷ 9 × 2)", "₹133.33"],
        ["Incentive (1 × ₹600)", "₹600.00"],
        ["Deduction", "− ₹500.00"],
        ["Net pay", "₹18,233.33"],
      ],
    },
    tips: ["Something changed after generating? Recalculate the draft (deductions are kept). To correct approved wages, cancel them first. Paid wages are final."],
  },
  "hr-labour-incentive-matrices": {
    title: "Labour Incentive",
    purpose: "Contract workers who work enough days get extra days' wages, e.g. 30 days' work → 1 extra day's wage.",
    steps: [
      "Labour Incentive Matrix: add the slabs (days worked → incentive days), whether days are counted per month or per year, and the payroll month that pays it.",
      "Labour Incentive: choose the matrix and the month worked. Days come from Labour Attendance; a half day counts half, weekly offs and holidays count only if the matrix says so.",
      "The highest slab reached applies. Incentive = incentive days × the worker's day wage (their contractor's when the worker has none).",
      "“Pay with” shows the matrix's payroll month; change it if you want another. Add to wages puts the money in that month's labour wages (Labour Payroll).",
    ],
    example: {
      title: "30 days worked in October, day wage ₹600, slab 30 → 1",
      rows: [
        ["Wages (30 × ₹600)", "₹18,000"],
        ["Incentive (1 × ₹600)", "₹600"],
        ["Total to pay", "₹18,600"],
      ],
      note: "With 29 days the slab is not reached. Add a second slab (e.g. 26 → 0.5) for a smaller reward.",
    },
    tips: ["Adding again replaces what was added for the same month worked, so it is never paid twice. A worker under two contractors is counted separately for each."],
  },
  "pf-statement": {
    title: "PF return (ECR)",
    purpose: "The month's PF contributions, and the ECR text file you upload on the EPFO employer portal.",
    steps: [
      "Approve the month's payroll, then open this report for that month and fix everything marked “To correct” (a missing or wrong UAN).",
      "Download the ECR text file. It has one line per member: UAN, name, gross wages, EPF, EPS and EDLI wages, employee share, EPS share, employer's EPF share, NCP days and refund, separated by #~#.",
      "On unifiedportal-emp.epfindia.gov.in open Payments → ECR/Return Filing, choose the wage month and upload the file. Check the portal's totals against this screen, then generate and pay the challan (due by the 15th of the next month).",
    ],
    tips: [
      "NCP days are unpaid days while employed. EPS stops at age 58 and for employees with “Pension (EPS) member” unticked: the whole employer share then goes to EPF.",
      "Upload the file as downloaded. Opening and saving it in Excel changes it.",
    ],
  },
  "form-10": {
    title: "Form 10",
    purpose: "Overtime muster roll: the register of everyone who worked beyond normal hours and what they must be paid for it.",
    steps: [
      "A factory inspector checks it to see that overtime is recorded and paid at twice the ordinary rate (Factories Act, section 59).",
      "Hours come from attendance (employees) and Labour Attendance (contract workers).",
      "Compare “Overtime earnings” with “Paid in payroll”: enter employees' overtime in Variable Pay (component OT) to pay it.",
    ],
    tips: ["This is Form 10 of the Delhi and Punjab / Haryana Factories Rules. Other states number the same register differently (in Gujarat it is Form 13, and Form 10 there is for lifting machines), so write your state's number on the copy you keep."],
  },
  "form-12": {
    title: "Form 12",
    purpose: "Register of adult workers: the list of everyone aged 18 or over working in the factory.",
    steps: [
      "It shows the inspector who works here, in what work and in which shift (Factories Act, section 62). Nobody should work without being in it.",
      "Father's / husband's name, address and date of birth come from the employee or contract worker record. “Remarks” says what is missing.",
    ],
    tips: ["This is Form 12 of the Delhi and Punjab / Haryana Factories Rules. In Gujarat the adult workers register is Form 15, and under the central Contract Labour Rules Form XII is the register of contractors."],
  },
  "form-15": {
    title: "Form 15",
    purpose: "Register of leave with wages: how many days each worker worked, the paid leave it earned, what was taken and what is left.",
    steps: [
      "The law gives one day of paid leave for every 20 days worked, to a worker who worked 240 days in the year (Factories Act, section 79). “By law” shows that figure next to what your leave policy grants.",
      "Earned leave is every paid leave type that carries forward or can be encashed (and types called EL, PL or AL). Casual and sick leave are not in this register.",
    ],
    tips: ["This is Form 15 of the Delhi and Punjab / Haryana Factories Rules. In Gujarat leave with wages is Form 18, and Form 15 there is the adult workers register."],
  },
  "form-16-leave-book": {
    title: "Form 16 (leave book)",
    purpose: "The worker's own copy of Form 15: one leave account per worker, to be given to them.",
    steps: ["Choose a year and an employee, download the book and hand it over; the worker signs against the leave taken.", "It starts with the balance from last year, adds the leave earned, and takes off every approved leave with its wages."],
    tips: ["Not the income-tax Form 16: that one is the TDS certificate, under “Form 16 (Income tax, TDS)”."],
  },
  "form-16": {
    title: "Form 16 (income tax)",
    purpose: "The certificate an employer gives each employee for the tax deducted from their salary in a financial year.",
    steps: [
      "Part A shows the TDS deposited in each quarter; download the official one from TRACES after filing Form 24Q.",
      "Part B shows how the taxable salary was worked out: gross salary, standard deduction, professional tax and other deductions.",
      "The employee uses it to file their income-tax return. It is due by 15 June after the year ends.",
    ],
    tips: ["From tax year 2026-27 the same certificate is called Form 130 (Income-tax Rules, 2026). Use this report to prepare and check the figures."],
  },
};

/** Which module to use for whom. Shown on the HR Settings page. */
export const WORKFORCE_GUIDE: { who: string; module: string; href: string; pay: string; setup: string[] }[] = [
  {
    who: "Monthly salaried employees (staff, office, supervisors)",
    module: "Employees + Payroll",
    href: "/hr-employees",
    pay: "Monthly salary from their structure, cut for loss-of-pay days; PF, ESI, PT and TDS deducted; payslips and bank transfer.",
    setup: ["Payroll, PF, ESIC settings and PT slabs", "Salary Structures", "Employees: structure + salary amount", "Payroll → generate, approve, pay"],
  },
  {
    who: "Contractors (labour agencies and sub-contractors)",
    module: "Contract Labour → Contractors",
    href: "/hr-contractors",
    pay: "Paid through Contract Labour → Labour Payroll, one wage sheet per contractor per month. The contractor record holds the contract, licence, default day wage and overtime terms for their workers.",
    setup: ["Contract Labour → Contractors", "Assign Shift to Contractors"],
  },
  {
    who: "Daily-wage workers (through a contractor, or your own casual hands)",
    module: "Contract Labour → Workers",
    href: "/hr-contract-workers",
    pay: "Day wage × days worked, plus overtime hours × OT rate, from Labour Attendance, plus any labour incentive. Contract Labour → Labour Payroll generates, approves and pays the month.",
    setup: [
      "Create the contractor (for your own casual workers, one in-house contractor such as “Direct Labour”)",
      "Workers: day wage and contractor(s)",
      "Labour Attendance each day, or Contract Labour → Monthly Attendance for a worker's whole month (only marked days are paid)",
      "Labour Payroll: generate the month's wages with overtime and incentive, approve, pay",
    ],
  },
];
