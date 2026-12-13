import { describe, it, expect } from "vitest";
import Decimal from "decimal.js";
import { productForPermission, productForHref, normalizeProducts, grants, homePathFor } from "@/lib/products";
import { computePayslip, DEFAULT_RULES, type SalaryStructure } from "@/lib/hr/payrollMath";
import { computeTimes, statusFromHours, summarizeMonth, halfFromTimes, otherHalf } from "@/lib/hr/attendance";
import { eachDay, monthRange, toDay, dayKey, dayKind, shiftFor, type HrCalendar, type ShiftRule } from "@/lib/hr/calendar";
import { toForest } from "@/lib/hr/orgTree";
import { assertStatusChange } from "@/lib/hr/assets";
import { shiftHours } from "@/lib/hr/shiftHours";
import { incentiveDaysFor, eligibleDays, incentivePeriod, dayRate } from "@/lib/hr/incentive";
import { dayOvertimeMinutes, shiftLengthMinutes, overtimeHourlyRate, overtimeAmount, hoursOf } from "@/lib/hr/contractLabour";
import { ecrAmounts, ecrName, ecrText, epsAge, pensionableWages, statutoryPfCeiling } from "@/lib/hr/ecr";
import { labourDaysCounted, labourIncentivePeriod, labourPayout } from "@/lib/hr/labourIncentive";
import { summarizeLabourMonth } from "@/lib/hr/labourMonth";
import { ageOn, statutoryLeave } from "@/lib/hr/statutoryForms";

describe("product gating", () => {
  it("assigns permissions and screens to products", () => {
    expect(productForPermission("hr-payroll.approve")).toBe("HRMS");
    expect(productForPermission("sales-invoices.view")).toBe("ERP");
    expect(productForPermission("users.create")).toBeNull();
    expect(productForPermission("settings.view")).toBeNull();
    expect(productForPermission("*")).toBeNull();

    expect(productForHref("/hr/payroll")).toBe("HRMS");
    expect(productForHref("/hr-employees/new")).toBe("HRMS");
    expect(productForHref("/hr")).toBe("HRMS");
    expect(productForHref("/sales-invoices")).toBe("ERP");
    expect(productForHref("/settings")).toBeNull();
    expect(productForHref("/settings/sales")).toBe("ERP");
    expect(productForHref("/users")).toBeNull();
  });

  it("treats workspaces without a product list as ERP", () => {
    expect(normalizeProducts(undefined)).toEqual(["ERP"]);
    expect(normalizeProducts([])).toEqual(["ERP"]);
    expect(normalizeProducts(["HRMS", "bogus"])).toEqual(["HRMS"]);
    expect(normalizeProducts(["ERP", "HRMS", "ERP"])).toEqual(["ERP", "HRMS"]);
  });

  it("limits even the owner's wildcard to the products bought", () => {
    expect(grants(["*"], ["HRMS"], "hr-payroll.view")).toBe(true);
    expect(grants(["*"], ["HRMS"], "sales-invoices.view")).toBe(false);
    expect(grants(["*"], ["HRMS"], "users.view")).toBe(true);
    expect(grants(["*"], ["ERP"], "hr-payroll.view")).toBe(false);
    expect(grants(["hr-self.view"], ["ERP", "HRMS"], "hr-self.view")).toBe(true);
    expect(grants(["hr-self.view"], ["ERP", "HRMS"], "hr-payroll.view")).toBe(false);
  });

  it("sends each kind of user to the right home screen", () => {
    expect(homePathFor(["*"], ["ERP"])).toBe("/dashboard");
    expect(homePathFor(["*"], ["HRMS"])).toBe("/hr/dashboard");
    expect(homePathFor(["*"], ["ERP", "HRMS"])).toBe("/dashboard");
    expect(homePathFor(["hr-self.view"], ["HRMS"])).toBe("/hr/me");
    expect(homePathFor(["hr-self.view"], ["ERP", "HRMS"])).toBe("/hr/me");
    // An HR owner whose login is not an employee lands on the HR dashboard, never an empty self-service page.
    expect(homePathFor(["*"], ["HRMS"], false)).toBe("/hr/dashboard");
  });
});

const structure = (over: Partial<SalaryStructure> = {}): SalaryStructure => ({
  basic: "15000",
  hra: "6000",
  conveyance: "1600",
  specialAllowance: "2400",
  otherAllowance: "0",
  pfApplicable: true,
  esiApplicable: false,
  ptApplicable: true,
  professionalTax: "200",
  monthlyTds: "0",
  ...over,
});

describe("payslip arithmetic", () => {
  it("pays the full structure with PF and PT for a full month", () => {
    const r = computePayslip({ structure: structure(), daysInMonth: 30, lopDays: 0, loans: [], reimbursements: "0" });
    expect(r.grossEarnings.toFixed(2)).toBe("25000.00");
    expect(r.deductions.find((d) => d.code === "PF")?.amount.toFixed(2)).toBe("1800.00");
    expect(r.employerContributions.find((d) => d.code === "PF_ER")?.amount.toFixed(2)).toBe("1800.00");
    expect(r.deductions.find((d) => d.code === "PT")?.amount.toFixed(2)).toBe("200.00");
    expect(r.netPay.toFixed(2)).toBe("23000.00");
    expect(r.payableDays).toBe(30);
  });

  it("prorates earnings for loss-of-pay days and caps PF wages at 15,000", () => {
    const r = computePayslip({ structure: structure({ basic: "30000" }), daysInMonth: 30, lopDays: 3, loans: [], reimbursements: "0" });
    // 27 of 30 days: basic 27,000 → PF on the 15,000 ceiling.
    expect(r.earnings.find((e) => e.code === "BASIC")?.amount.toFixed(2)).toBe("27000.00");
    expect(r.pfWages.toFixed(2)).toBe("15000.00");
    expect(r.deductions.find((d) => d.code === "PF")?.amount.toFixed(2)).toBe("1800.00");
    expect(r.payableDays).toBe(27);
  });

  it("applies ESI only when the full-month gross is within the limit, rounding up", () => {
    const low = computePayslip({ structure: structure({ basic: "10000", hra: "4000", conveyance: "0", specialAllowance: "1001", esiApplicable: true }), daysInMonth: 30, lopDays: 0, loans: [], reimbursements: "0" });
    // 15,001 × 0.75% = 112.5075 → 113; employer 3.25% = 487.5325 → 488.
    expect(low.deductions.find((d) => d.code === "ESI")?.amount.toFixed(2)).toBe("113.00");
    expect(low.employerContributions.find((d) => d.code === "ESI_ER")?.amount.toFixed(2)).toBe("488.00");

    const high = computePayslip({ structure: structure({ esiApplicable: true }), daysInMonth: 30, lopDays: 0, loans: [], reimbursements: "0" });
    expect(high.deductions.find((d) => d.code === "ESI")).toBeUndefined();
  });

  it("takes ESI on basic alone when ESIC Settings say so, the limit included", () => {
    const rules = { ...DEFAULT_RULES, esiOn: "BASIC" as const };
    // Gross 25,000 is above the limit, but basic 15,000 is within it: ESI on 27 days' basic 13,500.
    const r = computePayslip({
      structure: structure({ esiApplicable: true }),
      daysInMonth: 30,
      lopDays: 3,
      loans: [],
      reimbursements: "0",
      rules,
      variables: [{ code: "OT", label: "Overtime pay", kind: "EARNING", amount: "1000", esiApplicable: true }],
    });
    expect(r.esiWages.toFixed(2)).toBe("13500.00");
    // 13,500 × 0.75% = 101.25 → 102; employer 3.25% = 438.75 → 439.
    expect(r.deductions.find((d) => d.code === "ESI")?.amount.toFixed(2)).toBe("102.00");
    expect(r.employerContributions.find((d) => d.code === "ESI_ER")?.amount.toFixed(2)).toBe("439.00");

    // Basic above the limit: no ESI, whatever the gross.
    const high = computePayslip({ structure: structure({ basic: "22000", hra: "0", conveyance: "0", specialAllowance: "0", esiApplicable: true }), daysInMonth: 30, lopDays: 0, loans: [], reimbursements: "0", rules });
    expect(high.deductions.find((d) => d.code === "ESI")).toBeUndefined();
  });

  it("recovers loans last, never beyond what the salary can bear, and adds reimbursements", () => {
    const r = computePayslip({
      structure: structure({ basic: "5000", hra: "0", conveyance: "0", specialAllowance: "0", pfApplicable: false, ptApplicable: false }),
      daysInMonth: 30,
      lopDays: 0,
      loans: [
        { loanId: "a", emi: "3000", outstanding: "10000" },
        { loanId: "b", emi: "4000", outstanding: "1500" },
      ],
      reimbursements: "750.50",
    });
    expect(r.loanDeductions.map((l) => [l.loanId, l.amount.toFixed(2)])).toEqual([
      ["a", "3000.00"],
      ["b", "1500.00"],
    ]);
    expect(r.netPay.toFixed(2)).toBe(new Decimal("5000").minus("4500").plus("750.50").toFixed(2));

    const tight = computePayslip({
      structure: structure({ basic: "2000", hra: "0", conveyance: "0", specialAllowance: "0", pfApplicable: false, ptApplicable: false }),
      daysInMonth: 30,
      lopDays: 0,
      loans: [{ loanId: "a", emi: "5000", outstanding: "5000" }],
      reimbursements: "0",
    });
    expect(tight.loanDeductions[0].amount.toFixed(2)).toBe("2000.00");
    expect(tight.netPay.toFixed(2)).toBe("0.00");
  });

  it("pays nothing and deducts nothing for a month fully lost", () => {
    const r = computePayslip({ structure: structure(), daysInMonth: 31, lopDays: 31, loans: [{ loanId: "x", emi: "1000", outstanding: "1000" }], reimbursements: "0" });
    expect(r.grossEarnings.toFixed(2)).toBe("0.00");
    expect(r.totalDeductions.toFixed(2)).toBe("0.00");
    expect(r.netPay.toFixed(2)).toBe("0.00");
  });
});

const shift: ShiftRule = { id: "s", name: "General", startTime: "09:30", endTime: "18:30", graceMinutes: 15, halfDayHours: 4, fullDayHours: 8, weeklyOffs: ["SUNDAY"] };

describe("attendance rules", () => {
  it("works out late, early, worked and overtime minutes", () => {
    expect(computeTimes(shift, "09:40", "18:30")).toEqual({ workedMinutes: 530, lateMinutes: 0, earlyMinutes: 0, overtimeMinutes: 50 });
    // Out at 14:00 from a shift that ends 18:30: 270 minutes early.
    expect(computeTimes(shift, "10:00", "14:00")).toEqual({ workedMinutes: 240, lateMinutes: 15, earlyMinutes: 270, overtimeMinutes: 0 });
    expect(computeTimes(shift, "22:00", "06:00").workedMinutes).toBe(480);
    expect(statusFromHours(shift, 480)).toBe("PRESENT");
    expect(statusFromHours(shift, 300)).toBe("HALF_DAY");
    expect(statusFromHours(shift, 100)).toBe("ABSENT");
  });

  it("summarises a month into loss-of-pay days the way payroll needs", () => {
    // November 2026: starts on a Sunday, 30 days, Sundays are weekly offs.
    const { start, end } = monthRange(2026, 11);
    const days = eachDay(start, end);
    const cal: HrCalendar = { holidays: new Map([["2026-11-09", "Diwali"]]), shifts: new Map([["s", shift]]), defaultShift: shift };
    const records = new Map([
      ["2026-11-02", { status: "PRESENT", lateMinutes: 20 }],
      ["2026-11-03", { status: "ABSENT" }],
      ["2026-11-04", { status: "HALF_DAY" }],
      ["2026-11-05", { status: "LEAVE", leaveApplicationId: "l1", leaveIsPaid: true }],
      ["2026-11-06", { status: "LEAVE", leaveApplicationId: "l2", leaveIsPaid: false }],
      ["2026-11-10", { status: "HALF_DAY", leaveApplicationId: "l3", leaveIsPaid: true, presentHalf: "SECOND" }],
      ["2026-11-11", { status: "HALF_DAY", presentHalf: "FIRST" }],
    ]);
    // Joined on the 2nd, so the 1st is not employed.
    const { codes, summary } = summarizeMonth({ dateOfJoining: toDay("2026-11-02"), shiftId: "s" }, cal, days, records);

    expect(codes[0]).toBe("");
    expect(codes.slice(1, 6)).toEqual(["P", "A", "HD", "L", "LOP"]);
    expect(codes[8]).toBe("H");
    expect(codes[7]).toBe("WO");
    // A half day with its half known shows which one was worked.
    expect(codes.slice(9, 11)).toEqual(["HD2", "HD1"]);
    expect(summary.notEmployed).toBe(1);
    expect(summary.weeklyOffs).toBe(4);
    expect(summary.holidays).toBe(1);
    expect(summary.lateDays).toBe(1);
    // 1 not employed + 1 absent + 2 × 0.5 unpaid half days + 1 unpaid leave; the paid half-day leave costs nothing.
    expect(summary.lopDays).toBe(4);
    expect(summary.paidLeave).toBe(1.5);
    expect(dayKey(days[29])).toBe("2026-11-30");
  });
});

describe("leave pro-rata", () => {
  it("grants the months left in the joining year, rounded to half days", async () => {
    const { proratedQuota } = await import("@/lib/hr/leave");
    expect(proratedQuota(12, 2026, new Date("2025-06-10"))).toBe(12); // joined earlier: full quota
    expect(proratedQuota(12, 2026, new Date("2026-01-01"))).toBe(12);
    expect(proratedQuota(12, 2026, new Date("2026-09-01"))).toBe(4); // Sep–Dec
    expect(proratedQuota(12, 2026, new Date("2026-09-15"))).toBe(4); // on the 15th the month still counts
    expect(proratedQuota(12, 2026, new Date("2026-09-16"))).toBe(3); // after the 15th it does not
    expect(proratedQuota(15, 2026, new Date("2026-04-20"))).toBe(10); // 8 months of 15 = 10
    expect(proratedQuota(7, 2026, new Date("2026-08-01"))).toBe(3); // 5 months of 7 = 2.92 → 3
    expect(proratedQuota(12, 2026, new Date("2026-12-20"))).toBe(0);
    expect(proratedQuota(12, 2026, new Date("2027-02-01"))).toBe(0); // not yet joined
    expect(proratedQuota(12, 2026, null)).toBe(12);
  });
});

describe("salary slip PDF", () => {
  const slip = {
    period: "October 2026",
    status: "APPROVED",
    employee: { code: "EMP-000001", name: "Asha Rao", department: "Human Resources", designation: "Executive", dateOfJoining: "2026-09-01", panNumber: "ABCDE1234F", uanNumber: "100200300400", bankName: "HDFC Bank", bankAccountNumber: "50100012345678", paymentMode: "BANK" },
    daysInMonth: 31,
    payableDays: 29,
    lopDays: 2,
    presentDays: 26,
    paidLeaveDays: 2,
    holidays: 1,
    weeklyOffs: 4,
    earnings: [
      { code: "BASIC", label: "Basic", amount: "14032.26" },
      { code: "HRA", label: "House rent allowance", amount: "4677.42" },
      { code: "REIMB", label: "Reimbursements", amount: "500.00" },
    ],
    deductions: [
      { code: "PF", label: "Provident fund", amount: "1684.00" },
      { code: "PT", label: "Professional tax", amount: "200.00" },
      { code: "LOAN", label: "Loan / advance recovery", amount: "1000.00" },
    ],
    employerContributions: [{ code: "PF_ER", label: "Employer PF", amount: "1684.00" }],
    grossEarnings: "18709.68",
    reimbursements: "500.00",
    totalDeductions: "2884.00",
    netPay: "16325.68",
    netPayInWords: "Rupees Sixteen Thousand Three Hundred Twenty Five and Sixty Eight Paise Only",
    business: { name: "People First Pvt Ltd", tradeName: "People First", address: "12 MG Road, Pune, Maharashtra" },
  };

  it("formats amounts with Indian grouping from the decimal string", async () => {
    const { inr } = await import("@/lib/hr/payslipPdf");
    expect(inr("1234567.5")).toBe("12,34,567.50");
    expect(inr("16325.68")).toBe("16,325.68");
    expect(inr("999")).toBe("999.00");
    expect(inr("0")).toBe("0.00");
    expect(inr("-1500")).toBe("-1,500.00");
    expect(inr("0.005")).toBe("0.01"); // half-up
  });

  it("renders one A4 page per payslip, drafts included", async () => {
    const { PDFDocument } = await import("pdf-lib");
    const { renderPayslipsPdf, pdfFilename } = await import("@/lib/hr/payslipPdf");
    const bytes = await renderPayslipsPdf([slip, { ...slip, status: "DRAFT", employee: { ...slip.employee, name: "Ravi Kumar", bankAccountNumber: "" } }], "Payslips October 2026");
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBe(2);
    expect(doc.getTitle()).toBe("Payslips October 2026");
    expect(Math.round(doc.getPage(0).getWidth())).toBe(595);
    expect(pdfFilename("Payslip", "EMP-000001", "October 2026")).toBe("Payslip-EMP-000001-October-2026.pdf");
  });
});

describe("variable pay on the payslip", () => {
  it("adds variable earnings to gross (ESI only where it applies) and takes deductions before loans", () => {
    const r = computePayslip({
      structure: { basic: "10000", hra: "4000", conveyance: "0", specialAllowance: "0", otherAllowance: "0", pfApplicable: true, esiApplicable: true, ptApplicable: false, professionalTax: "0", monthlyTds: "0" },
      daysInMonth: 30,
      lopDays: 3, // fixed pay is prorated…
      loans: [{ loanId: "L1", emi: "100000", outstanding: "100000" }],
      reimbursements: "0",
      variables: [
        { code: "BONUS", label: "Bonus", kind: "EARNING", amount: "2000", esiApplicable: false }, // …variable pay is not
        { code: "OT", label: "Overtime pay", kind: "EARNING", amount: "1000", esiApplicable: true },
        { code: "CANTEEN", label: "Canteen recovery", kind: "DEDUCTION", amount: "300" },
        { code: "ZERO", label: "Nothing", kind: "EARNING", amount: "0" },
      ],
    });
    // 14000 × 27/30 = 12600, + 2000 + 1000.
    expect(r.grossEarnings.toFixed(2)).toBe("15600.00");
    expect(r.earnings.map((l) => l.code)).toEqual(["BASIC", "HRA", "BONUS", "OT"]);
    // ESI wages leave the bonus out: 13600 × 0.75% = 102 (rounded up).
    expect(r.esiWages.toFixed(2)).toBe("13600.00");
    expect(r.deductions.find((d) => d.code === "ESI")?.amount.toFixed(2)).toBe("102.00");
    // PF stays on basic only: 9000 × 12% = 1080.
    expect(r.deductions.find((d) => d.code === "PF")?.amount.toFixed(2)).toBe("1080.00");
    // Canteen comes before the loan, which takes whatever is left.
    expect(r.deductions.map((d) => d.code)).toEqual(["PF", "ESI", "CANTEEN", "LOAN"]);
    expect(r.netPay.toFixed(2)).toBe("0.00");
  });
});

describe("payroll journal", () => {
  it("balances the accrual and payment entries for a set of payslips", async () => {
    const { accrualEntries, paymentEntries } = await import("@/lib/hr/payrollPosting");
    const slips = [
      {
        grossEarnings: "18709.68",
        reimbursements: "500.00",
        netPay: "15825.68",
        employee: { paymentMode: "BANK" },
        deductions: [
          { code: "PF", amount: "1684.00" },
          { code: "PT", amount: "200.00" },
          { code: "LOAN", amount: "1000.00" },
          { code: "CANTEEN", amount: "500.00" },
        ],
        employerContributions: [{ code: "PF_ER", amount: "1684.00" }],
      },
      { grossEarnings: "12000.00", reimbursements: "0", netPay: "11910.00", employee: { paymentMode: "CASH" }, deductions: [{ code: "ESI", amount: "90.00" }], employerContributions: [{ code: "ESI_ER", amount: "390.00" }] },
    ];
    const total = (entries: { debit?: Decimal; credit?: Decimal }[], side: "debit" | "credit") => entries.reduce((t, e) => t.plus(e[side] ?? 0), new Decimal(0)).toFixed(2);
    const accrual = accrualEntries(slips);
    expect(total(accrual, "debit")).toBe(total(accrual, "credit"));
    const by = (role: string) => accrual.find((e) => e.role === role)!;
    expect(by("SALARY_EXPENSE").debit!.toFixed(2)).toBe("30709.68");
    expect(by("EMPLOYER_CONTRIBUTION_EXPENSE").debit!.toFixed(2)).toBe("2074.00");
    expect(by("PF_PAYABLE").credit!.toFixed(2)).toBe("3368.00");
    expect(by("ESI_PAYABLE").credit!.toFixed(2)).toBe("480.00");
    expect(by("SALARY_RECOVERIES").credit!.toFixed(2)).toBe("500.00");
    expect(by("SALARY_PAYABLE").credit!.toFixed(2)).toBe("27735.68");

    const payment = paymentEntries(slips);
    expect(total(payment, "debit")).toBe(total(payment, "credit"));
    expect(payment.find((e) => e.role === "BANK")!.credit!.toFixed(2)).toBe("15825.68");
    expect(payment.find((e) => e.role === "CASH")!.credit!.toFixed(2)).toBe("11910.00");
  });
});

describe("gratuity", () => {
  it("counts completed years (over six months rounds up), needs five years and is capped", async () => {
    const { gratuityFor, serviceBetween } = await import("@/lib/hr/fnf");
    const g = (joined: string, until: string, basic: string, waive = false) => gratuityFor({ joined: new Date(joined), until: new Date(until), basic, waiveMinimum: waive });
    expect(serviceBetween(new Date("2020-01-01"), new Date("2025-12-31"))).toEqual({ years: 6, months: 0, days: 0 });
    expect(g("2020-01-01", "2025-12-31", "26000")).toMatchObject({ completedYears: 6, eligible: true });
    expect(g("2020-01-01", "2025-12-31", "26000").payable.toFixed(2)).toBe("90000.00"); // 26000 × 15/26 × 6
    expect(g("2021-03-10", "2026-10-09", "20000")).toMatchObject({ completedYears: 6, eligible: true }); // 5 yr 7 mo
    expect(g("2021-01-01", "2026-06-30", "20000").completedYears).toBe(5); // exactly six months extra does not count
    const short = g("2022-01-01", "2026-11-30", "20000"); // 4 yr 11 mo
    expect(short.eligible).toBe(false);
    expect(short.payable.toFixed(2)).toBe("0.00");
    expect(short.accrued.toFixed(2)).toBe("57692.31"); // 20000 × 15/26 × 5, for the provision
    expect(g("2022-01-01", "2026-11-30", "20000", true).payable.toFixed(2)).toBe("57692.31"); // e.g. on death
    const big = g("1990-01-01", "2025-12-31", "1000000");
    expect(big).toMatchObject({ capped: true });
    expect(big.payable.toFixed(2)).toBe("2000000.00");
  });
});

describe("organization tree", () => {
  const n = (id: string, managerId: string | null) => ({ id, managerId });
  const managers = (nodes: { id: string; managerId: string | null }[]) => Object.fromEntries(toForest(nodes).map((x) => [x.id, x.managerId]));

  it("keeps reporting lines and puts people without a manager on the rolls at the top", () => {
    expect(managers([n("ceo", null), n("a", "ceo"), n("b", "a"), n("c", "gone"), n("d", "d")])).toEqual({ ceo: null, a: "ceo", b: "a", c: null, d: null });
  });

  it("breaks a reporting loop so nobody falls out of the tree", () => {
    const out = managers([n("a", "b"), n("b", "c"), n("c", "a"), n("x", "a")]);
    expect(Object.values(out).filter((m) => m === null)).toHaveLength(1);
    expect(out.x).toBe("a");
    // Every chain now ends at the top.
    const top = (id: string): string => (out[id] ? top(out[id]!) : id);
    expect(new Set(["a", "b", "c", "x"].map(top)).size).toBe(1);
  });
});

describe("holiday calendars", () => {
  const general: ShiftRule = { id: "s", name: "General", startTime: "09:30", endTime: "18:30", graceMinutes: 15, halfDayHours: 4, fullDayHours: 8, weeklyOffs: ["SUNDAY"] };
  const cal: HrCalendar = {
    holidays: new Map([["2026-01-26", "Republic Day"]]),
    calendarHolidays: new Map([
      ["gj", new Map([["2026-01-14", "Uttarayan"]])],
      ["mh", new Map([["2026-05-01", "Maharashtra Day"]])],
    ]),
    defaultCalendarId: "gj",
    shifts: new Map([["s", general]]),
    defaultShift: general,
  };
  const kind = (calendarId: string | null, day: string) => dayKind(cal, shiftFor(cal, "s", calendarId), toDay(day));

  it("gives everyone the holidays on no calendar", () => {
    expect(kind("mh", "2026-01-26")).toBe("HOLIDAY");
    expect(kind(null, "2026-01-26")).toBe("HOLIDAY");
  });

  it("gives a calendar's holidays only to its employees, and the default calendar's to those with none", () => {
    expect(kind("mh", "2026-05-01")).toBe("HOLIDAY");
    expect(kind("gj", "2026-05-01")).toBe("WORKING");
    expect(kind("mh", "2026-01-14")).toBe("WORKING");
    expect(kind(null, "2026-01-14")).toBe("HOLIDAY");
    // An unknown calendar (deleted) leaves only the holidays for everyone.
    expect(kind("gone", "2026-01-14")).toBe("WORKING");
  });

  it("keeps working for calendars built before holiday calendars existed", () => {
    const old: HrCalendar = { holidays: new Map([["2026-01-26", "Republic Day"]]), shifts: new Map([["s", general]]), defaultShift: general };
    expect(dayKind(old, general, toDay("2026-01-26"))).toBe("HOLIDAY");
    expect(dayKind(old, shiftFor(old, "s", "anything"), toDay("2026-01-26"))).toBe("HOLIDAY");
  });
});

describe("contract labour overtime", () => {
  const shift: ShiftRule = { id: "s", name: "General", startTime: "09:00", endTime: "17:00", graceMinutes: 15, halfDayHours: 4, fullDayHours: 8, weeklyOffs: ["SUNDAY"] };

  it("counts time beyond the shift's length, honouring the contractor's minimum", () => {
    expect(dayOvertimeMinutes(shift, "09:00", "19:30").overtimeMinutes).toBe(150);
    expect(dayOvertimeMinutes(shift, "09:00", "17:20", 30).overtimeMinutes).toBe(0);
    expect(dayOvertimeMinutes(shift, "09:00", "17:30", 30).overtimeMinutes).toBe(30);
    // Night shift crossing midnight.
    expect(dayOvertimeMinutes({ ...shift, startTime: "20:00", endTime: "04:00" }, "20:00", "06:00").overtimeMinutes).toBe(120);
  });

  it("measures the shift from start to end, not by its full-day hours", () => {
    // 09:30-18:30 is a 9-hour shift (8 working hours plus a break): in 09:30, out 19:00 is 30 minutes over.
    const general = { ...shift, startTime: "09:30", endTime: "18:30", fullDayHours: 8 };
    expect(shiftLengthMinutes(general)).toBe(540);
    expect(dayOvertimeMinutes(general, "09:30", "19:00")).toEqual({ workedMinutes: 570, overtimeMinutes: 30 });
    expect(dayOvertimeMinutes(general, "09:30", "18:30").overtimeMinutes).toBe(0);
    expect(shiftLengthMinutes({ ...general, endTime: "09:30" })).toBe(480);
  });

  it("takes the worker's rate, else the fixed rate, else day wage ÷ hours × multiple", () => {
    const base = { workerRate: "0", rateType: "MULTIPLIER", fixedRate: "0", multiplier: 2, dailyWage: "600", fullDayHours: 8 };
    expect(overtimeHourlyRate(base).toFixed(2)).toBe("150.00");
    expect(overtimeHourlyRate({ ...base, workerRate: "95" }).toFixed(2)).toBe("95.00");
    expect(overtimeHourlyRate({ ...base, rateType: "FIXED", fixedRate: "120" }).toFixed(2)).toBe("120.00");
    expect(overtimeHourlyRate({ ...base, dailyWage: "550", multiplier: 1.5 }).toFixed(2)).toBe("103.13");
    expect(overtimeHourlyRate({ ...base, fullDayHours: 0 }).toFixed(2)).toBe("0.00");
  });

  it("pays overtime minutes to the paisa", () => {
    expect(overtimeAmount(150, new Decimal("103.13")).toFixed(2)).toBe("257.83");
    expect(overtimeAmount(0, new Decimal("150")).toFixed(2)).toBe("0.00");
    expect(hoursOf(150)).toBe("2.50");
  });
});

describe("attendance incentive matrix", () => {
  const slabs = [
    { minValue: 250, incentiveDays: 5 },
    { minValue: 300, incentiveDays: 7 },
    { minValue: 280, incentiveDays: 6 },
  ];

  it("pays the highest slab reached", () => {
    expect(incentiveDaysFor(slabs, 249.5)).toEqual({ incentiveDays: 0, slab: null });
    expect(incentiveDaysFor(slabs, 250)).toEqual({ incentiveDays: 5, slab: 250 });
    expect(incentiveDaysFor(slabs, 299)).toEqual({ incentiveDays: 6, slab: 280 });
    expect(incentiveDaysFor(slabs, 365)).toEqual({ incentiveDays: 7, slab: 300 });
  });

  it("counts present days with the matrix's options", () => {
    const s = { present: 240.5, absent: 3, halfDays: 1, paidLeave: 6, unpaidLeave: 0, holidays: 10, weeklyOffs: 52, onDuty: 4, unmarked: 5, lateDays: 0, notEmployed: 0, lopDays: 3.5, penaltyDays: 0, unpaidWeeklyOffs: 0, sandwichDays: 0 };
    expect(eligibleDays(s, { countOnDuty: true, countUnmarked: true, countPaidLeave: false })).toBe(249.5);
    expect(eligibleDays(s, { countOnDuty: true, countUnmarked: true, countPaidLeave: true })).toBe(255.5);
    expect(eligibleDays(s, { countOnDuty: false, countUnmarked: false, countPaidLeave: false })).toBe(240.5);
  });

  it("pays a calendar year in the next January and a financial year after March", () => {
    expect(incentivePeriod({ period: "CALENDAR_YEAR", payoutMonth: 1 }, 2026)).toMatchObject({ label: "2026", payoutYear: 2027, payoutMonth: 1 });
    const fy = incentivePeriod({ period: "FINANCIAL_YEAR", payoutMonth: 4 }, 2026);
    expect(fy).toMatchObject({ label: "FY 2026-27", payoutYear: 2027, payoutMonth: 4 });
    expect(dayKey(fy.start)).toBe("2026-04-01");
    expect(dayKey(fy.end)).toBe("2027-03-31");
  });

  it("works out one day's salary to the paisa", () => {
    expect(dayRate(new Decimal("31000"), 30).toFixed(2)).toBe("1033.33");
    expect(dayRate(new Decimal("26000"), 26).toFixed(2)).toBe("1000.00");
  });
});

describe("shift hours", () => {
  it("makes a full day start to end and a half day half of it", () => {
    expect(shiftHours("09:30", "18:30")).toEqual({ fullDayHours: 9, halfDayHours: 4.5 });
    expect(shiftHours("09:00", "17:20")).toEqual({ fullDayHours: 8.33, halfDayHours: 4.17 });
    expect(shiftHours("22:00", "06:00")).toEqual({ fullDayHours: 8, halfDayHours: 4 });
    expect(shiftHours("09:00", "09:00", { fullDayHours: 7, halfDayHours: 3 })).toEqual({ fullDayHours: 7, halfDayHours: 3 });
    expect(shiftHours("9am", "6pm")).toEqual({ fullDayHours: 8, halfDayHours: 4 });
  });
});

describe("asset status on the register form", () => {
  it("keeps allocation to Asset Allocation and Return Assets", () => {
    expect(() => assertStatusChange({ assetStatus: "AVAILABLE" }, "UNDER_REPAIR")).not.toThrow();
    expect(() => assertStatusChange({ assetStatus: "ALLOCATED" }, "ALLOCATED")).not.toThrow();
    expect(() => assertStatusChange({ assetStatus: "AVAILABLE" }, "ALLOCATED")).toThrow(/Asset Allocation/);
    expect(() => assertStatusChange({ assetStatus: "ALLOCATED" }, "AVAILABLE")).toThrow(/Return Assets/);
  });
});

describe("PF return (ECR)", () => {
  const D = (v: string | number) => new Decimal(v);
  const full = (wage: string, ee: string, er = ee, over: Partial<{ epsMember: boolean; year: number; month: number }> = {}) => {
    const a = ecrAmounts({ pfWages: D(wage), employee: D(ee), employer: D(er), epsMember: true, year: 2026, month: 10, ...over });
    return Object.fromEntries(Object.entries(a).map(([k, v]) => [k, v.toString()]));
  };

  it("uses the statutory ceiling of the wage month, split by days when it changes", () => {
    expect(statutoryPfCeiling(toDay("2026-09-16")).toString()).toBe("15000");
    expect(statutoryPfCeiling(toDay("2026-09-17")).toString()).toBe("25000");
    expect(pensionableWages(D(40000), 2026, 8).toString()).toBe("15000");
    expect(pensionableWages(D(40000), 2026, 10).toString()).toBe("25000");
    // September 2026: 16 days at ₹15,000 and 14 at the new ceiling.
    expect(pensionableWages(D(20000), 2026, 9).toFixed(0)).toBe("17333");
    expect(pensionableWages(D(12000), 2026, 9).toFixed(2)).toBe("12000.00");
  });

  it("splits the employer's share into EPS and the rest", () => {
    expect(full("18000", "2160")).toEqual({ epfWages: "18000", epsWages: "18000", edliWages: "18000", employee: "2160", eps: "1499", employer: "661" });
    expect(full("30000", "3600")).toMatchObject({ epsWages: "25000", eps: "2083", employer: "1517" });
    expect(full("18000", "2160", "2160", { month: 8 })).toMatchObject({ epsWages: "15000", eps: "1250", employer: "910" });
    // Not in the pension scheme: everything to EPF, EDLI still counts the wages.
    expect(full("18000", "2160", "2160", { epsMember: false })).toMatchObject({ epsWages: "0", edliWages: "18000", eps: "0", employer: "2160" });
  });

  it("never reports wages whose 12% is more than was deducted", () => {
    // 12% of 10,004.10 is 1,200.49 → 1,200; rounding wages to 10,004 keeps it.
    expect(full("10004.10", "1200")).toMatchObject({ epfWages: "10004", employee: "1200" });
    // 12% of 12,504.50 = 1,500.54 → 1,501, as is 12% of 12,505.
    expect(full("12504.50", "1501")).toMatchObject({ epfWages: "12505" });
    // Only 1,500 was deducted, so the wages are rounded down.
    expect(full("12504.60", "1500")).toMatchObject({ epfWages: "12504" });
  });

  it("ends EPS at 58", () => {
    expect(epsAge(null, 2026, 10)).toBe("YES");
    expect(epsAge(toDay("1968-10-01"), 2026, 10)).toBe("NO");
    expect(epsAge(toDay("1968-10-15"), 2026, 10)).toBe("TURNING");
    expect(epsAge(toDay("1968-11-01"), 2026, 10)).toBe("YES");
  });

  it("writes the portal's format", () => {
    expect(ecrName("  Riyá  O'Menon-Nair (HR) 2 ")).toBe("RIYA O MENON NAIR HR");
    const row = { uan: "100000000001", name: "RIYA MENON", grossWages: "36000", epfWages: "18000", epsWages: "18000", edliWages: "18000", eeShare: "2160", epsShare: "1499", erShare: "661", ncpDays: 0, refund: "0" };
    expect(ecrText([row, { ...row, uan: "100000000002", ncpDays: 3 }])).toBe(
      "100000000001#~#RIYA MENON#~#36000#~#18000#~#18000#~#18000#~#2160#~#1499#~#661#~#0#~#0\r\n" + "100000000002#~#RIYA MENON#~#36000#~#18000#~#18000#~#18000#~#2160#~#1499#~#661#~#3#~#0\r\n"
    );
  });
});

describe("labour incentive rules", () => {
  it("counts the days the matrix says", () => {
    const a = { present: 25, half: 1, weeklyOff: 4, holiday: 1 };
    expect(labourDaysCounted(a, {})).toBe(25.5);
    expect(labourDaysCounted(a, { countWeeklyOff: true })).toBe(29.5);
    expect(labourDaysCounted(a, { countWeeklyOff: true, countHoliday: true })).toBe(30.5);
  });

  it("works out the period and the payroll month", () => {
    const dec = labourIncentivePeriod("MONTH", 2026, 12);
    expect([dayKey(dec.start), dayKey(dec.end), dec.label]).toEqual(["2026-12-01", "2026-12-31", "December 2026"]);
    expect(labourPayout(0, dec.end)).toEqual({ year: 2026, month: 12 });
    expect(labourPayout(13, dec.end)).toEqual({ year: 2027, month: 1 });
    expect(labourPayout(3, dec.end)).toEqual({ year: 2027, month: 3 });
    const fy = labourIncentivePeriod("FINANCIAL_YEAR", 2026, 1);
    expect([dayKey(fy.start), dayKey(fy.end)]).toEqual(["2026-04-01", "2027-03-31"]);
    expect(labourPayout(3, fy.end)).toEqual({ year: 2027, month: 3 });
    expect(labourPayout(13, fy.end)).toEqual({ year: 2027, month: 4 });
  });
});

describe("labour month", () => {
  it("counts only recorded days as payable, and another contractor's days apart", () => {
    const day = (over: Partial<Parameters<typeof summarizeLabourMonth>[0][number]> = {}) => ({ kind: "WORKING" as const, onRolls: true, future: false, ...over });
    const rec = (status: string, contractorId = "A", overtimeMinutes = 0) => ({ record: { status, contractorId, overtimeMinutes } });
    const days = [
      day(rec("PRESENT", "A", 60)),
      day(rec("HALF_DAY")),
      day(rec("ABSENT")),
      day(), // working day nobody marked
      day({ future: true }),
      day({ kind: "WEEKLY_OFF" }),
      day({ kind: "HOLIDAY", ...rec("PRESENT", "B", 30) }), // worked the holiday for B
      day({ onRolls: false }), // left
      day({ onRolls: false, ...rec("PRESENT", "B") }), // left since, but this day is still paid
    ];
    const all = summarizeLabourMonth(days);
    expect(all.codes).toEqual(["P", "HD", "A", "-", "", "WO", "P", "", "P"]);
    expect(all.summary).toEqual({ present: 3, halfDays: 1, absent: 1, weeklyOffs: 1, holidays: 0, unmarked: 1, otherContractor: 0, paidOffDays: 0, payableDays: 3.5, overtimeMinutes: 90 });
    const a = summarizeLabourMonth(days, "A");
    expect(a.codes).toEqual(["P", "HD", "A", "-", "", "WO", "OC", "", "OC"]);
    expect(a.summary).toMatchObject({ present: 1, payableDays: 1.5, otherContractor: 2, overtimeMinutes: 60 });
  });
});

describe("factory forms", () => {
  it("works out age and leave with wages by law", () => {
    expect(ageOn(toDay("2008-12-05"), toDay("2026-12-04"))).toBe(17);
    expect(ageOn(toDay("2008-12-04"), toDay("2026-12-04"))).toBe(18);
    expect(ageOn(null, toDay("2026-12-04"))).toBeNull();
    const year = { daysFromJoining: 365, joinedDuringYear: false };
    expect(statutoryLeave({ ...year, daysWorked: 290, daysCounted: 290 })).toEqual({ qualifies: true, days: 15 }); // 14.5 counts as 15
    expect(statutoryLeave({ ...year, daysWorked: 230, daysCounted: 239 })).toEqual({ qualifies: false, days: 0 });
    expect(statutoryLeave({ ...year, daysWorked: 230, daysCounted: 240 })).toEqual({ qualifies: true, days: 12 });
    // Joined on 1 October: 92 days left, two-thirds is 62.
    expect(statutoryLeave({ daysWorked: 70, daysCounted: 70, daysFromJoining: 92, joinedDuringYear: true })).toEqual({ qualifies: true, days: 4 });
  });
});

describe("half days: which half was worked", () => {
  const day = { startTime: "09:30", endTime: "18:30" };
  const night = { startTime: "22:00", endTime: "06:00" };

  it("reads the half from the punches", () => {
    expect(halfFromTimes(day, "09:30", "14:00")).toBe("FIRST");
    expect(halfFromTimes(day, "14:00", "18:30")).toBe("SECOND");
    expect(halfFromTimes(day, "08:45", "13:15")).toBe("FIRST");
    // More of the time in the 2nd half (the middle is 14:00).
    expect(halfFromTimes(day, "12:00", "19:00")).toBe("SECOND");
    // Only a check-in: the half it falls in.
    expect(halfFromTimes(day, "15:00", "")).toBe("SECOND");
    expect(halfFromTimes(day, "", "")).toBe("");
  });

  it("reads night shifts on their own clock", () => {
    expect(halfFromTimes(night, "22:00", "02:00")).toBe("FIRST");
    expect(halfFromTimes(night, "02:00", "06:00")).toBe("SECOND");
    expect(halfFromTimes(night, "01:30", "")).toBe("FIRST");
  });

  it("swaps halves", () => {
    expect(otherHalf("FIRST")).toBe("SECOND");
    expect(otherHalf("SECOND")).toBe("FIRST");
    expect(otherHalf("")).toBe("");
  });
});
