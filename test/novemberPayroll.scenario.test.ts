import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import mongoose, { Types } from "mongoose";
import ExcelJS from "exceljs";
import Decimal from "decimal.js";

process.env.JWT_ACCESS_SECRET = "test-access-secret-0123456789-0123456789-0123456789";
process.env.JWT_REFRESH_SECRET = "test-refresh-secret-0123456789-0123456789-0123456789";

let replSet: MongoMemoryReplSet;

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 }, instanceOpts: [{ launchTimeout: 60_000 }] });
  process.env.MONGODB_URI = replSet.getUri("november-payroll-scenario");
  await mongoose.connect(process.env.MONGODB_URI);
}, 120_000);

afterAll(async () => {
  await mongoose.disconnect();
  await replSet.stop();
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/*
 * November 2026 payroll, end to end, the way HR would do it: 50 employees and
 * 50 contractors with 50 contract workers, every master and every month's
 * figure uploaded from the app's own Excel templates (filled the way Excel
 * stores what a person types: numbers, dates, auto-linked e-mails), then the
 * employee payroll and the labour payroll generated, approved and paid. Every
 * payslip and wage slip is checked against arithmetic worked out here,
 * independently of payrollMath.ts / overtimeReport().
 */

const YEAR = 2026;
const MONTH = 11;
const DAYS = 30;
const D = (v: Decimal.Value) => new Decimal(v);
const r0 = (v: Decimal) => v.toDecimalPlaces(0, Decimal.ROUND_HALF_UP);
const r2 = (v: Decimal) => v.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
const pad = (n: number, w = 3) => String(n).padStart(w, "0");
const asText = (v: unknown) => new Decimal(String(v ?? "0")).toFixed(2);

/** A cell as Excel stores what someone typed in it. */
type Cell = string | number | Date | { text: string; hyperlink: string } | null;

/** Loads one of the app's templates, replaces its data rows with `rows` (by header) and returns it as an uploaded .xlsx. */
async function fillTemplate(template: Buffer, rows: Record<string, Cell>[], name: string): Promise<File> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(template as unknown as ArrayBuffer);
  const ws = wb.getWorksheet("Data")!;
  const headers = (ws.getRow(1).values as unknown[]).slice(1).map((v) => String(v ?? ""));
  const last = Math.max(ws.rowCount, rows.length + 1);
  for (let r = 2; r <= last; r++) {
    const values = rows[r - 2];
    headers.forEach((h, i) => {
      const cell = ws.getCell(r, i + 1);
      const v = values?.[h];
      cell.value = (v ?? null) as ExcelJS.CellValue;
      // Excel recognises a typed date and shows it as one.
      if (v instanceof Date) cell.numFmt = "dd-mm-yyyy";
    });
  }
  return new File([new Uint8Array(await wb.xlsx.writeBuffer())], name);
}

/** Edits the data rows of a filled-in template (attendance, variable pay) in place, row by row. */
async function editTemplate(template: Buffer, edit: (row: Record<string, Cell>) => Record<string, Cell> | void, name: string): Promise<File> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(template as unknown as ArrayBuffer);
  const ws = wb.getWorksheet("Data")!;
  const headers = (ws.getRow(1).values as unknown[]).slice(1).map((v) => String(v ?? ""));
  for (let r = 2; r <= ws.rowCount; r++) {
    const row = Object.fromEntries(headers.map((h, i) => [h, ws.getCell(r, i + 1).value as Cell]));
    // Below the data the template keeps empty rows with drop-downs for new entries.
    if (!row[headers[0]]) continue;
    const changed = edit(row);
    if (!changed) continue;
    for (const [h, v] of Object.entries(changed)) ws.getCell(r, headers.indexOf(h) + 1).value = v as ExcelJS.CellValue;
  }
  return new File([new Uint8Array(await wb.xlsx.writeBuffer())], name);
}

/**
 * Edits the monthly attendance template, a month grid: one row per employee (EmpCode, EmployeeName,
 * AttMonth, AttYear, Day1 … Day31). `edit` sees each filled-in day as a row with the employee's code, the
 * day's Date (DD-MM-YYYY) and its Status, and may return a new Status.
 */
async function editGridTemplate(template: Buffer, edit: (row: Record<string, Cell>) => { Status: Cell } | void, name: string): Promise<File> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(template as unknown as ArrayBuffer);
  const ws = wb.getWorksheet("Data")!;
  const headers = (ws.getRow(1).values as unknown[]).slice(1).map((v) => String(v ?? ""));
  const pad = (n: number) => String(n).padStart(2, "0");
  for (let r = 2; r <= ws.rowCount; r++) {
    const code = String(ws.getCell(r, 1).value ?? "");
    if (!code) continue;
    const month = Number(ws.getCell(r, headers.indexOf("AttMonth") + 1).value);
    const year = Number(ws.getCell(r, headers.indexOf("AttYear") + 1).value);
    headers.forEach((h, i) => {
      const day = /^Day(\d+)$/.exec(h);
      const status = ws.getCell(r, i + 1).value as Cell;
      if (!day || !status) return;
      const changed = edit({ "Employee Code": code, Date: `${pad(Number(day[1]))}-${pad(month)}-${year}`, Status: status });
      if (changed) ws.getCell(r, i + 1).value = changed.Status as ExcelJS.CellValue;
    });
  }
  return new File([new Uint8Array(await wb.xlsx.writeBuffer())], name);
}

/** The day of the month of a template's DD-MM-YYYY date. */
const dayOf = (v: Cell) => Number(String(v).slice(0, 2));

const mailto = (address: string) => ({ text: address, hyperlink: `mailto:${address}` });

/* ------------------------------------------------------------------ */
/* The people                                                          */
/* ------------------------------------------------------------------ */

const GROSS = [15000, 18000, 21000, 22250, 25000, 30000, 42000, 55000, 75000, 110000];
const PRESENT = [20, 22, 24, 25, 26, 28, 30];
const TDS: Record<number, number> = { 55000: 1500, 75000: 3500, 110000: 9000 };

interface Emp {
  i: number;
  code: string;
  gross: number;
  /** Days marked present (P). */
  present: number;
  /** Days marked half day (HD). */
  halfDays: number;
  joined: string;
  pf: boolean;
  esi: boolean;
  pt: boolean;
  tds: number;
  loan: boolean;
  advance: boolean;
}

const EMPS: Emp[] = Array.from({ length: 50 }, (_, i) => {
  const gross = GROSS[i % 10];
  const midJoiner = i === 47 ? "2026-11-11" : i === 48 ? "2026-11-16" : null;
  return {
    i,
    code: `NX${pad(i + 1)}`,
    gross,
    // Joined on the 11th: on the rolls 20 days, present all of them. Joined on the 16th: 12 of 15.
    present: i === 47 ? 20 : i === 48 ? 12 : PRESENT[i % 7],
    halfDays: i === 12 || i === 33 ? 1 : 0,
    joined: midJoiner ?? `20${String(20 + (i % 6)).padStart(2, "0")}-${String((i % 12) + 1).padStart(2, "0")}-01`,
    pf: i % 10 !== 8,
    // ESI ticked up to ₹22,250 (whose ESI gross is exactly the ₹21,000 limit), and on one ₹25,000 employee who is over it.
    esi: gross <= 22250 || i === 4,
    pt: i % 10 !== 9,
    tds: TDS[gross] ?? 0,
    loan: [0, 1, 9, 11, 21, 31, 41, 7].includes(i),
    advance: [3, 5, 13, 15, 23, 25, 33, 35, 43, 45].includes(i),
  };
});
const emp = (code: string) => EMPS.find((e) => e.code === code)!;

/** Variable pay typed into the Excel sheet, per component code. */
const VARIABLES: Record<string, (i: number) => string> = {
  BONUS: (i) => (i % 5 === 0 ? "5000" : ""),
  INCENTIVE: (i) => (i % 4 === 1 ? "1250.50" : ""),
  OT: (i) => (i % 3 === 2 ? "800" : ""),
  ARREAR: (i) => (i % 9 === 4 ? "2000" : ""),
  SHIFT_ALW: (i) => (i % 6 === 3 ? "600" : ""),
  CANTEEN: (i) => (i % 2 === 0 ? "450" : ""),
  OTHER_DED: (i) => (i % 8 === 6 ? "300" : ""),
  UNIFORM: (i) => (i % 11 === 7 ? "750" : ""),
};
const EARNING_CODES = ["BONUS", "INCENTIVE", "OT", "ARREAR", "SHIFT_ALW"];
const NO_ESI_CODES = ["BONUS"];

const WAGES = [450, 500, 550, 600, 650, 700, 800];
interface Worker {
  i: number;
  code: string;
  contractors: string[];
  ownWage: number;
  ownOtRate: number;
  present: number;
  halfDays: number;
}
const contractorCode = (i: number) => `LC${pad(i + 1)}`;
const CONTRACTORS = Array.from({ length: 50 }, (_, i) => ({
  i,
  code: contractorCode(i),
  wage: WAGES[i % 7],
  otType: i % 3 === 0 ? "FIXED" : "MULTIPLIER",
  otMultiple: i % 3 === 1 ? 2 : 1.5,
  otRate: 90,
}));
const WORKERS: Worker[] = Array.from({ length: 50 }, (_, i) => ({
  i,
  code: `LW${pad(i + 1)}`,
  // The last worker works for the last two contractors: days 1–10 for one, the rest for the other.
  contractors: i === 49 ? [contractorCode(48), contractorCode(49)] : [contractorCode(i)],
  ownWage: i % 5 === 0 ? 720 : 0,
  ownOtRate: i % 10 === 3 ? 120 : 0,
  present: PRESENT[(i + 3) % 7],
  halfDays: i === 12 ? 2 : 0,
}));
/** Overtime days: in 09:30, out 20:30 on days 1–3 = 2 hours over the 9-hour shift each. */
const OT_DAYS = 3;
const OT_MINUTES_PER_DAY = 120;

/* ------------------------------------------------------------------ */
/* Expected figures, worked out by hand                                */
/* ------------------------------------------------------------------ */

function expectedSplit(gross: number) {
  const g = D(gross);
  const basic = r0(g.times(50).div(100));
  const hra = r0(basic.times(40).div(100));
  const conv = D(1600);
  const da = r0(g.times(10).div(100));
  const med = D(1250);
  const special = g.minus(basic).minus(hra).minus(conv).minus(da).minus(med);
  return { basic, hra, conv, da, med, special };
}

function ptFor(gross: Decimal) {
  if (gross.lt(6000)) return D(0);
  if (gross.lt(9000)) return D(80);
  if (gross.lt(12000)) return D(150);
  return D(200);
}

describe("November 2026 payroll from Excel uploads (50 employees, 50 contractors)", () => {
  let businessId: Types.ObjectId;
  let ctx: Any;
  const loans = new Map<string, { emi: Decimal; outstanding: Decimal; startsLater?: boolean }>();
  const claims = new Map<string, Decimal>();
  let runId: string;

  const imp = () => import("@/lib/import/service");
  const res = async (key: string) => (await import("@/lib/resources/registry")).getResource(key)!;
  const create = async (key: string, body: Record<string, unknown>) => {
    const { createResourceRecord } = await import("@/lib/resources/handlers");
    const out = await createResourceRecord(await res(key), ctx, body);
    if (!("doc" in out)) throw new Error(`${key} was held for approval`);
    return out.doc as Any;
  };
  /** Template → filled .xlsx → preview (must be clean) → commit. */
  const importMaster = async (resource: string, rows: Record<string, Cell>[]) => {
    const { buildImportTemplate, parseImportFile, previewImport, commitImport } = await imp();
    const { getImportDefinition } = await import("@/lib/import/registry");
    const file = await fillTemplate(await buildImportTemplate(getImportDefinition(resource)!, ctx), rows, `${resource}.xlsx`);
    const sheet = await parseImportFile(file);
    const preview = await previewImport(resource, sheet, ctx);
    expect({ resource, errors: preview.errors, missing: preview.missingHeaders }).toEqual({ resource, errors: [], missing: [] });
    expect(preview.validRows).toBe(rows.length);
    return { preview, commit: await commitImport(resource, sheet, ctx, { skipDuplicates: false }) };
  };

  it("sets up the workspace and the payroll settings", async () => {
    const { provisionWorkspace } = await import("@/lib/services/provisioningService");
    const { User } = await import("@/models/User");
    const products = ["HRMS"] as Any;
    const out = await provisionWorkspace({
      legalName: "Nexora Textiles Pvt Ltd",
      ownerName: "Owner One",
      email: "owner@november-payroll.test",
      password: "Str0ng!Passw0rd",
      country: "India",
      currency: "INR",
      timeZone: "Asia/Kolkata",
      financialYearStartMonth: 4,
      products,
      plan: "GROWTH",
      maxEmployees: 200,
      subscriptionEndsAt: new Date(Date.now() + 365 * 24 * 3600 * 1000),
    } as Any);
    businessId = new Types.ObjectId(out.businessId);
    const owner = await User.findOne({ businessId }).lean<Any>();
    ctx = { userId: owner._id, businessId, roleId: owner.roleId, permissions: ["*"], branchIds: [], warehouseIds: [], products };

    // Settings as HR would save them on the settings screens.
    const { saveSettingsSection } = await import("@/lib/approvals/settingsApprovals");
    const { getPayrollSettings, statutoryRules } = await import("@/lib/hr/payrollSettings");
    await saveSettingsSection(ctx, "hr-payroll-settings", {
      salaryAmountBasis: "MONTHLY",
      restrictIfPfAccountMissing: true,
      restrictIfLeavesPending: true,
      showBankNameOnPayslip: true,
      reportingManagerMandatory: false,
      defaultPfApplicable: true,
      defaultEsiApplicable: false,
      defaultPtApplicable: true,
    });
    // The statutory PF ceiling is ₹25,000 from 17 September 2026.
    await saveSettingsSection(ctx, "hr-pf-settings", { pfApplicable: true, employeeRate: 12, employerRate: 12, wageCeiling: 25000, capAtCeiling: true });
    await saveSettingsSection(ctx, "hr-esic-settings", { esicApplicable: true, grossLimit: 21000, employeeRate: 0.75, employerRate: 3.25 });
    // Gujarat professional tax.
    for (const [min, max, amount] of [["0", "5999.99", "0"], ["6000", "8999.99", "80"], ["9000", "11999.99", "150"], ["12000", "0", "200"]]) {
      await create("hr-pt-slabs", { state: "Gujarat", minGross: min, maxGross: max, amount, februaryAmount: amount });
    }

    expect(await getPayrollSettings(businessId)).toMatchObject({ restrictIfPfAccountMissing: true, restrictIfLeavesPending: true, salaryAmountBasis: "MONTHLY" });
    const rules = await statutoryRules(businessId);
    expect(D(rules.pfEmployeeRate).toString()).toBe("0.12");
    expect(D(rules.pfWageCeiling).toString()).toBe("25000");
    expect(D(rules.esiEmployeeRate).toString()).toBe("0.0075");
    expect(D(rules.esiEmployerRate).toString()).toBe("0.0325");
    expect(rules.ptSlabs).toHaveLength(4);
  });

  it("adds the salary heads, a structure for employees and a separate one for contract labour", async () => {
    await create("hr-salary-heads", { code: "DA", name: "Dearness allowance", pfApplicable: true, esiApplicable: true, sortOrder: 1 });
    await create("hr-salary-heads", { code: "MED", name: "Medical allowance", pfApplicable: false, esiApplicable: false, sortOrder: 2 });
    await create("hr-salary-structures", {
      code: "STAFF-26",
      name: "Staff Salary 2026",
      roundingDecimals: 0,
      lines: [
        { component: "BASIC", calcType: "PERCENT_OF_GROSS", value: 50 },
        { component: "HRA", calcType: "PERCENT_OF_BASIC", value: 40 },
        { component: "CONV", calcType: "FIXED", value: 1600 },
        { component: "DA", calcType: "PERCENT_OF_GROSS", value: 10 },
        { component: "MED", calcType: "FIXED", value: 1250 },
        { component: "SPECIAL", calcType: "BALANCE", value: 0 },
      ],
    });
    await create("hr-salary-structures", {
      code: "LAB-26",
      name: "Labour Wages 2026",
      roundingDecimals: 2,
      lines: [
        { component: "BASIC", calcType: "PERCENT_OF_GROSS", value: 60 },
        { component: "DA", calcType: "BALANCE", value: 0 },
      ],
    });
    // Variable pay: the six seeded components plus one earning and one deduction of the workspace's own.
    await create("hr-pay-components", { code: "SHIFT_ALW", name: "Night shift allowance", kind: "EARNING", esiApplicable: true });
    await create("hr-pay-components", { code: "UNIFORM", name: "Uniform recovery", kind: "DEDUCTION", esiApplicable: false });
    const { PayComponent } = await import("@/models/hr");
    const codes = (await PayComponent.find({ businessId, deletedAt: null }).lean<Any[]>()).map((c) => c.code).sort();
    expect(codes).toEqual(Object.keys(VARIABLES).sort());
  });

  it("imports departments and designations from Excel", async () => {
    const depts = ["Production", "Quality", "Stores", "Maintenance"];
    const desigs = ["Operator", "Supervisor", "Line Manager", "Technician"];
    expect((await importMaster("hr-departments", depts.map((name) => ({ Department: name, Status: "ACTIVE" })))).commit.imported).toBe(4);
    expect((await importMaster("hr-designations", desigs.map((name) => ({ Designation: name })))).commit.imported).toBe(4);
  });

  it("imports 50 employees from Excel, the salary split from the structure", async () => {
    const depts = ["Production", "Quality", "Stores", "Maintenance"];
    const desigs = ["Operator", "Supervisor", "Line Manager", "Technician"];
    const rows = EMPS.map((e): Record<string, Cell> => ({
      "Employee Name": `Employee ${pad(e.i + 1)}`,
      "Employee Code": e.code,
      // Pasted from another sheet the mobile number arrives as a number.
      "Mobile Number": e.i % 2 ? String(9800000000 + e.i) : 9800000000 + e.i,
      Gender: e.i % 3 === 0 ? "female" : "MALE",
      "Date of Birth": `${String((e.i % 27) + 1).padStart(2, "0")}-06-199${e.i % 10}`,
      // Excel turns a typed e-mail address into a link.
      "Work Email": e.i % 4 === 0 ? mailto(`emp${e.i + 1}@nexora.example`) : `emp${e.i + 1}@nexora.example`,
      Department: depts[e.i % 4],
      Designation: desigs[e.i % 4],
      Grade: e.gross >= 55000 ? "L3" : "L4",
      Shift: "General Shift",
      "Work Location": "Surat plant",
      "Employment Type": "Full Time",
      "Employment Status": "CONFIRMED",
      "Date of Joining": e.joined,
      PAN: `ABCPE${pad(e.i + 1, 4)}K`,
      // Every PF member has a UAN, except NX050 whose number HR forgot.
      UAN: e.pf && e.code !== "NX050" ? String(100200300400 + e.i) : "",
      "ESI Number": e.esi ? String(3100000000 + e.i) : "",
      "Salary Payment Mode": e.i % 15 === 14 ? "CASH" : "BANK",
      "Bank Name": "HDFC Bank",
      // Typed as a number, as Excel keeps it in a General column.
      "Bank Account Number": 50100123450000 + e.i,
      IFSC: "HDFC0001234",
      "Loan Applicable": e.loan ? "Yes" : "No",
      "Advance Applicable": e.advance ? "yes" : "",
      "Salary Structure": "STAFF-26",
      "Gross Salary": e.i % 2 ? e.gross : String(e.gross),
      "PF Applicable": e.pf ? "Yes" : "No",
      "ESI Applicable": e.esi ? "Yes" : "No",
      "PT Applicable": e.pt ? "Yes" : "No",
      "Monthly TDS": e.tds ? e.tds : "",
    }));
    const { preview, commit } = await importMaster("hr-employees", rows);
    expect(commit.imported).toBe(50);
    expect(preview.rows[0].summary).toContain("Basic 7500");

    const { Employee } = await import("@/models/hr");
    const saved = await Employee.find({ businessId, deletedAt: null }).lean<Any[]>();
    expect(saved).toHaveLength(50);
    for (const e of EMPS) {
      const s = saved.find((x) => x.employeeCode === e.code)!;
      const split = expectedSplit(e.gross);
      expect({ code: e.code, basic: String(s.basic), hra: String(s.hra), conv: String(s.conveyance), special: String(s.specialAllowance) }).toEqual({
        code: e.code,
        basic: split.basic.toString(),
        hra: split.hra.toString(),
        conv: split.conv.toString(),
        special: split.special.toString(),
      });
      expect((s.extraHeads ?? []).map((h: Any) => `${h.code}:${String(h.amount)}`)).toEqual([`DA:${split.da}`, `MED:${split.med}`]);
      expect(String(s.workEmail)).toBe(`emp${e.i + 1}@nexora.example`);
      expect(String(s.phone)).toBe(String(9800000000 + e.i));
      expect(String(s.bankAccountNumber)).toBe(String(50100123450000 + e.i));
      expect([s.pfApplicable, s.esiApplicable, s.ptApplicable, s.loanApplicable === true, s.advanceApplicable === true]).toEqual([e.pf, e.esi, e.pt, e.loan, e.advance]);
    }
  });

  it("issues loans and advances, and an advance requested and approved", async () => {
    const { Employee } = await import("@/models/hr");
    const { createLoan, requestAdvance, decideAdvance, recordRepayment } = await import("@/lib/hr/money");
    const idOf = async (code: string) => String((await Employee.findOne({ businessId, employeeCode: code }).lean<Any>())._id);
    const issue = async (code: string, loanType: "LOAN" | "ADVANCE", amount: string, emi: string, start = MONTH) =>
      (await createLoan(ctx, { employeeId: await idOf(code), loanType, issueDate: "2026-10-20", amount, emiAmount: emi, startMonth: start, startYear: YEAR, reason: "Scenario" })) as { id: string };

    // An employee not marked "Advance applicable" can't be given one.
    await expect(issue("NX003", "ADVANCE", "5000", "1000")).rejects.toMatchObject({ code: "ADVANCE_NOT_APPLICABLE" });

    for (const code of ["NX002", "NX012", "NX022", "NX032", "NX042"]) {
      await issue(code, "LOAN", "60000", "5000");
      loans.set(code, { emi: D(5000), outstanding: D(60000) });
    }
    for (const code of ["NX004", "NX014", "NX024", "NX044"]) {
      await issue(code, "ADVANCE", "10000", "2500");
      loans.set(code, { emi: D(2500), outstanding: D(10000) });
    }
    // An instalment larger than what the ₹15,000 salary can bear after deductions.
    await issue("NX001", "LOAN", "50000", "20000");
    loans.set("NX001", { emi: D(20000), outstanding: D(50000) });
    // Recovery starts in December: nothing in November.
    await issue("NX008", "LOAN", "24000", "2000", 12);
    loans.set("NX008", { emi: D(2000), outstanding: D(24000), startsLater: true });
    // Mostly repaid: only ₹3,000 left of a ₹4,000 instalment.
    const last = await issue("NX010", "LOAN", "10000", "4000");
    await recordRepayment(ctx, last.id, { amount: "7000", note: "Paid in cash" });
    loans.set("NX010", { emi: D(4000), outstanding: D(3000) });

    // Requested by the employee's HR, approved for less than asked, recovered from November.
    for (const code of ["NX006", "NX016", "NX026", "NX036", "NX046"]) {
      const req = await requestAdvance(ctx, { employeeId: await idOf(code), loanType: "ADVANCE", amount: "12000", emiAmount: "3000", reason: "Festival" }, { self: false });
      const out = await decideAdvance(ctx, req.id, { action: "approve", amount: "8000", emiAmount: "4000", issueDate: "2026-10-28", startMonth: MONTH, startYear: YEAR, note: "" });
      expect(out.status).toBe("ACTIVE");
      loans.set(code, { emi: D(4000), outstanding: D(8000) });
    }
  });

  it("records expense claims: approved ones are paid with November's salary", async () => {
    const { Employee } = await import("@/models/hr");
    const { createClaim, decideClaim } = await import("@/lib/hr/money");
    const idOf = async (code: string) => String((await Employee.findOne({ businessId, employeeCode: code }).lean<Any>())._id);
    for (const [code, amount] of [["NX003", "1500"], ["NX010", "2350.75"], ["NX017", "800"], ["NX024", "4200"], ["NX031", "650"], ["NX038", "1200"], ["NX045", "999.99"]] as const) {
      const c = await createClaim(ctx, { employeeId: await idOf(code), claimDate: "2026-11-10", category: "TRAVEL", amount, description: "Client visit", billReference: "" }, { self: false });
      await decideClaim(ctx, c.id, "APPROVED", "");
      claims.set(code, D(amount));
    }
    // Pending, rejected, and one from December: none of them in November's pay.
    await createClaim(ctx, { employeeId: await idOf("NX005"), claimDate: "2026-11-12", category: "MEDICAL", amount: "500", description: "Medicines", billReference: "" }, { self: false });
    const rejected = await createClaim(ctx, { employeeId: await idOf("NX007"), claimDate: "2026-11-12", category: "OTHER", amount: "700", description: "Taxi", billReference: "" }, { self: false });
    await decideClaim(ctx, rejected.id, "REJECTED", "No bill");
    const december = await createClaim(ctx, { employeeId: await idOf("NX009"), claimDate: "2026-12-02", category: "FOOD", amount: "300", description: "Lunch", billReference: "" }, { self: false });
    await decideClaim(ctx, december.id, "APPROVED", "");
  });

  it("imports November's variable pay (additions and deductions) from the Excel template", async () => {
    const { variableTemplate, importVariables } = await import("@/lib/hr/variables");
    const { parseImportFile } = await imp();
    const file = await editTemplate(
      await variableTemplate(ctx, YEAR, MONTH),
      (row) => {
        const e = emp(String(row["Employee Code"]));
        // A figure with a thousands separator, as Excel shows it when typed as text.
        return Object.fromEntries(Object.entries(VARIABLES).map(([code, f]) => [code, f(e.i) === "1250.50" && e.i % 8 === 1 ? "1,250.50" : f(e.i) ? Number(f(e.i)) : null]));
      },
      "variables.xlsx"
    );
    const sheet = await parseImportFile(file);
    expect(sheet.rows).toHaveLength(50);
    const check = await importVariables(ctx, sheet, YEAR, MONTH, false);
    expect(check.errors).toEqual([]);
    const expectedAmounts = EMPS.reduce((t, e) => t + Object.values(VARIABLES).filter((f) => f(e.i)).length, 0);
    expect(check.amounts).toBe(expectedAmounts);
    const saved = await importVariables(ctx, sheet, YEAR, MONTH, true);
    expect(saved).toMatchObject({ committed: true, errors: [] });
  });

  it("imports November's attendance from the monthly Excel template: 20, 22 … 30 days present", async () => {
    const { attendanceImportTemplate, previewAttendanceImport, commitAttendanceImport, readAttendanceGrid } = await import("@/lib/hr/attendanceImport");
    const { parseImportGrid } = await imp();
    const target = { kind: "monthly" as const, year: YEAR, month: MONTH };
    const template = await attendanceImportTemplate(ctx, target, "xlsx");
    // The template is a month grid; only the employee's days on the rolls are filled in.
    const file = await editGridTemplate(
      template.buffer,
      (row) => {
        const e = emp(String(row["Employee Code"]));
        const joinedDay = e.joined.startsWith("2026-11") ? Number(e.joined.slice(8)) : 1;
        const n = dayOf(row.Date) - joinedDay + 1; // the employee's n-th day on the rolls
        if (n <= e.present) return { Status: "P" };
        if (n <= e.present + e.halfDays) return { Status: "HD" };
        return { Status: "A" };
      },
      "attendance-november.xlsx"
    );
    const sheet = readAttendanceGrid(await parseImportGrid(file), { year: YEAR, month: MONTH });
    const employedDays = EMPS.reduce((t, e) => t + (e.joined.startsWith("2026-11") ? DAYS - Number(e.joined.slice(8)) + 1 : DAYS), 0);
    // A grid has a cell for every day of the month; the blank ones before joining are skipped.
    expect(sheet.rows).toHaveLength(EMPS.length * DAYS);
    const preview = await previewAttendanceImport(ctx, target, sheet);
    expect(preview.errors).toEqual([]);
    expect(preview.rows.flatMap((r) => r.errors)).toEqual([]);
    const out = await commitAttendanceImport(ctx, target, sheet);
    expect(out).toMatchObject({ employees: 50, days: employedDays, held: 0 });
  });

  it("holds the payroll back while a PF member has no UAN (Payroll Settings), until it is added", async () => {
    const { createRun } = await import("@/lib/hr/payroll");
    await expect(createRun(ctx, { year: YEAR, month: MONTH, notes: "" })).rejects.toMatchObject({ code: "PF_ACCOUNT_MISSING", message: expect.stringContaining("NX050") });

    const { Employee } = await import("@/models/hr");
    const { updateResourceRecord } = await import("@/lib/resources/handlers");
    const nx050 = await Employee.findOne({ businessId, employeeCode: "NX050" }).lean<Any>();
    const out = await updateResourceRecord(await res("hr-employees"), ctx, String(nx050._id), { uanNumber: "100200300449" });
    expect("doc" in out).toBe(true);
    // An edit changes only what it sends: the salary, flags and status not in it stay as they were.
    const after = await Employee.findById(nx050._id).lean<Any>();
    expect(String(after.uanNumber)).toBe("100200300449");
    expect(String(after.basic)).toBe(expectedSplit(emp("NX050").gross).basic.toString());
    expect({ amount: String(after.salaryAmount), status: after.employmentStatus, pf: after.pfApplicable, tds: String(after.monthlyTds), mode: after.salaryPaymentMode }).toEqual({
      amount: String(emp("NX050").gross),
      status: nx050.employmentStatus,
      pf: true,
      tds: String(nx050.monthlyTds),
      mode: nx050.salaryPaymentMode,
    });

    const run = await createRun(ctx, { year: YEAR, month: MONTH, notes: "November 2026" });
    expect(run.payslips).toBe(50);
    runId = run.id;
  });

  it("works out every payslip: prorated heads, PF / ESI / PT / TDS, variable pay, loans and claims", async () => {
    const { Payslip, PayrollRun } = await import("@/models/hr");
    const slips = await Payslip.find({ businessId, payrollRunId: runId }).lean<Any[]>();
    expect(slips).toHaveLength(50);

    const totals = { gross: D(0), ded: D(0), net: D(0), employer: D(0), reimb: D(0) };
    const mismatches: string[] = [];
    for (const e of EMPS) {
      const slip = slips.find((s) => s.employee.code === e.code)!;
      const split = expectedSplit(e.gross);
      const lop = D(DAYS).minus(e.present).minus(D(e.halfDays).times(0.5));
      const payable = D(DAYS).minus(lop);
      const earn = (full: Decimal) => r2(full.times(payable).div(DAYS));
      const heads = { BASIC: earn(split.basic), HRA: earn(split.hra), CONV: earn(split.conv), SPECIAL: earn(split.special), DA: earn(split.da), MED: earn(split.med) };
      const vars = Object.fromEntries(Object.entries(VARIABLES).map(([code, f]) => [code, D(f(e.i) || 0)]));
      const varEarnings = EARNING_CODES.reduce((t, c) => t.plus(vars[c]), D(0));
      const gross = Object.values(heads).reduce((t, v) => t.plus(v), D(0)).plus(varEarnings);

      const deductions: Record<string, Decimal> = {};
      const employer: Record<string, Decimal> = {};
      if (e.pf) {
        const wages = Decimal.min(heads.BASIC.plus(heads.DA), 25000);
        deductions.PF = r0(wages.times(0.12));
        employer.PF_ER = r0(wages.times(0.12));
      }
      const esiGross = split.basic.plus(split.hra).plus(split.conv).plus(split.special).plus(split.da); // medical is outside ESI
      if (e.esi && esiGross.lte(21000)) {
        const wages = gross.minus(heads.MED).minus(NO_ESI_CODES.reduce((t, c) => t.plus(vars[c]), D(0)));
        deductions.ESI = wages.times(0.0075).toDecimalPlaces(0, Decimal.ROUND_CEIL);
        employer.ESI_ER = wages.times(0.0325).toDecimalPlaces(0, Decimal.ROUND_CEIL);
      }
      if (e.pt && ptFor(gross).gt(0)) deductions.PT = ptFor(gross);
      if (e.tds) deductions.TDS = D(e.tds);
      for (const c of ["CANTEEN", "OTHER_DED", "UNIFORM"]) if (vars[c].gt(0)) deductions[c] = vars[c];
      const loan = loans.get(e.code);
      if (loan && !loan.startsLater) {
        const room = gross.minus(Object.values(deductions).reduce((t, v) => t.plus(v), D(0)));
        const due = Decimal.min(loan.emi, loan.outstanding, room);
        if (due.gt(0)) deductions.LOAN = due;
      }
      const reimb = claims.get(e.code) ?? D(0);
      const totalDed = Object.values(deductions).reduce((t, v) => t.plus(v), D(0));
      const net = gross.plus(reimb).minus(totalDed);

      const sorted = (o: Record<string, string>) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));
      const lines = (list: Any[]) => sorted(Object.fromEntries((list ?? []).map((l: Any) => [l.code, asText(l.amount)])));
      const expectedEarnings = Object.fromEntries(
        [...Object.entries(heads), ...EARNING_CODES.map((c) => [c, vars[c]] as const), ...(reimb.gt(0) ? [["REIMB", reimb] as const] : [])].filter(([, v]) => v.gt(0)).map(([k, v]) => [k, v.toFixed(2)])
      );
      const got = {
        code: e.code,
        lop: slip.lopDays,
        payable: slip.payableDays,
        earnings: lines(slip.earnings),
        deductions: lines(slip.deductions),
        employer: lines(slip.employerContributions),
        gross: asText(slip.grossEarnings),
        net: asText(slip.netPay),
      };
      const want = {
        code: e.code,
        lop: lop.toNumber(),
        payable: payable.toNumber(),
        earnings: sorted(expectedEarnings),
        deductions: sorted(Object.fromEntries(Object.entries(deductions).map(([k, v]) => [k, v.toFixed(2)]))),
        employer: sorted(Object.fromEntries(Object.entries(employer).map(([k, v]) => [k, v.toFixed(2)]))),
        gross: gross.toFixed(2),
        net: net.toFixed(2),
      };
      if (JSON.stringify(got) !== JSON.stringify(want)) mismatches.push(`${e.code}\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`);
      totals.gross = totals.gross.plus(gross);
      totals.ded = totals.ded.plus(totalDed);
      totals.net = totals.net.plus(net);
      totals.reimb = totals.reimb.plus(reimb);
      totals.employer = totals.employer.plus(Object.values(employer).reduce((t, v) => t.plus(v), D(0)));
    }
    expect(mismatches).toEqual([]);

    const run = await PayrollRun.findById(runId).lean<Any>();
    expect({
      count: run.employeeCount,
      gross: asText(run.totalGross),
      ded: asText(run.totalDeductions),
      net: asText(run.totalNet),
      reimb: asText(run.totalReimbursements),
      employer: asText(run.totalEmployerContribution),
    }).toEqual({ count: 50, gross: totals.gross.toFixed(2), ded: totals.ded.toFixed(2), net: totals.net.toFixed(2), reimb: totals.reimb.toFixed(2), employer: totals.employer.toFixed(2) });

    // Spot checks a payroll clerk would make.
    const slip = (code: string) => slips.find((s) => s.employee.code === code)!;
    expect(slip("NX048")).toMatchObject({ lopDays: 10, payableDays: 20 }); // joined on the 11th
    expect(slip("NX013")).toMatchObject({ lopDays: 1.5, payableDays: 28.5, presentDays: 28.5 }); // 28 P + 1 HD
    expect(slip("NX005").deductions.map((l: Any) => l.code)).not.toContain("ESI"); // ESI ticked, but over the limit
    expect(slip("NX004").deductions.map((l: Any) => l.code)).toContain("ESI"); // ESI gross exactly ₹21,000
    expect(slip("NX008").deductions.map((l: Any) => l.code)).not.toContain("LOAN"); // recovery starts in December
    expect(asText(slip("NX009").reimbursements)).toBe("0.00"); // December claim waits
  });

  it("approves the payroll: loans recovered, claims reimbursed, the month locked", async () => {
    const { approveRun, markRunPaid } = await import("@/lib/hr/payroll");
    const { EmployeeLoan, ExpenseClaim, Payslip, Employee, LeaveApplication, LeaveType } = await import("@/models/hr");

    // Payroll Settings → "Restrict salary if leaves are pending": a November leave request still waiting blocks approval.
    const nx020 = await Employee.findOne({ businessId, employeeCode: "NX020" }).lean<Any>();
    const cl = await LeaveType.findOne({ businessId, code: "CL" }).lean<Any>();
    const pending = await LeaveApplication.create({ businessId, leaveNumber: "LV-TEST-1", employeeId: nx020._id, leaveTypeId: cl._id, fromDate: new Date(Date.UTC(2026, 10, 27)), toDate: new Date(Date.UTC(2026, 10, 27)), days: 1, status: "PENDING" });
    await expect(approveRun(ctx, runId)).rejects.toMatchObject({ code: "LEAVES_PENDING" });
    await LeaveApplication.updateOne({ _id: pending._id }, { status: "REJECTED" });

    expect(await approveRun(ctx, runId)).toMatchObject({ status: "APPROVED", unmarkedDaysPaid: 0 });

    const slips = await Payslip.find({ businessId, payrollRunId: runId }).lean<Any[]>();
    const emps = await Employee.find({ businessId }).lean<Any[]>();
    const codeOf = new Map(emps.map((e) => [String(e._id), e.employeeCode]));
    for (const loan of await EmployeeLoan.find({ businessId, status: { $in: ["ACTIVE", "CLOSED"] } }).lean<Any[]>()) {
      const code = codeOf.get(String(loan.employeeId))!;
      const slip = slips.find((s) => s.employee.code === code)!;
      const taken = (slip.deductions as Any[]).find((l) => l.code === "LOAN");
      const novRepayment = (loan.repayments as Any[]).find((r) => r.month === MONTH && r.year === YEAR);
      expect({ code, repaid: novRepayment ? asText(novRepayment.amount) : "none" }).toEqual({ code, repaid: taken ? asText(taken.amount) : "none" });
    }
    const closed = await EmployeeLoan.findOne({ businessId, employeeId: emps.find((e) => e.employeeCode === "NX010")!._id }).lean<Any>();
    expect(closed.status).toBe("CLOSED");
    expect(await ExpenseClaim.countDocuments({ businessId, status: "REIMBURSED", payrollRunId: new Types.ObjectId(runId) })).toBe(claims.size);

    // November is now locked against attendance and variable pay uploads.
    const { attendanceImportTemplate, commitAttendanceImport, readAttendanceGrid } = await import("@/lib/hr/attendanceImport");
    const { parseImportFile, parseImportGrid } = await imp();
    const target = { kind: "monthly" as const, year: YEAR, month: MONTH };
    const changed = await editGridTemplate((await attendanceImportTemplate(ctx, target, "xlsx")).buffer, (row) => (row["Employee Code"] === "NX001" && dayOf(row.Date) === 30 ? { Status: "P" } : undefined), "late.xlsx");
    await expect(commitAttendanceImport(ctx, target, readAttendanceGrid(await parseImportGrid(changed), target))).rejects.toMatchObject({ code: "IMPORT_HAS_ERRORS" });
    const { importVariables, variableTemplate } = await import("@/lib/hr/variables");
    const vars = await parseImportFile(await editTemplate(await variableTemplate(ctx, YEAR, MONTH), (row) => (row["Employee Code"] === "NX002" ? { BONUS: 99 } : undefined), "v.xlsx"));
    await expect(importVariables(ctx, vars, YEAR, MONTH, true)).rejects.toMatchObject({ code: "PAYROLL_LOCKED" });

    expect(await markRunPaid(ctx, runId, { paidOn: "2026-12-01", reference: "NEFT-NOV-26" })).toMatchObject({ status: "PAID" });
  });

  it("prints the month's payslips", async () => {
    const { runPayslipsForPrint } = await import("@/lib/hr/payroll");
    const { renderPayslipsPdf } = await import("@/lib/hr/payslipPdf");
    const print = await runPayslipsForPrint(ctx, runId);
    expect(print.slips).toHaveLength(50);
    const pdf = await renderPayslipsPdf(print.slips as Any, `Payslips ${print.period}`);
    expect(pdf.byteLength).toBeGreaterThan(10_000);
  });

  /* ---------------------------------------------------------------- */
  /* Contract labour                                                   */
  /* ---------------------------------------------------------------- */

  it("imports 50 contractors from Excel, all on the labour salary structure", async () => {
    const rows = CONTRACTORS.map((c): Record<string, Cell> => ({
      "Contractor Name": `Contractor ${pad(c.i + 1)}`,
      "Contractor Code": c.code,
      "Firm Name": `Labour Services ${pad(c.i + 1)}`,
      Mobile: 9900000000 + c.i,
      Email: c.i % 2 ? mailto(`contractor${c.i + 1}@labour.example`) : `contractor${c.i + 1}@labour.example`,
      Address: "Sachin GIDC, Surat",
      "Work Location": "Unit 2",
      // Typed as dates, Excel stores them as dates.
      "Contract From": new Date(Date.UTC(2026, 3, 1)),
      "Contract To": c.i % 2 ? new Date(Date.UTC(2027, 2, 31)) : "2027-03-31",
      "Labour Licence No": `CLRA/SRT/2026/${pad(c.i + 1)}`,
      "Licence Valid Until": new Date(Date.UTC(2027, 2, 31)),
      "Workers Allowed": 0,
      PAN: `ABCPC${pad(c.i + 1, 4)}L`,
      "Bank Name": "SBI",
      "Account Number": 30100000000 + c.i,
      IFSC: "SBIN0001234",
      "Day Wage": c.wage,
      "Salary Structure": "LAB-26",
      "Overtime Paid At": c.otType,
      "Overtime Multiple": c.otType === "MULTIPLIER" ? c.otMultiple : "",
      "Overtime Rate Per Hour": c.otType === "FIXED" ? c.otRate : "",
    }));
    expect((await importMaster("hr-contractors", rows)).commit.imported).toBe(50);
    const { Contractor } = await import("@/models/contractLabour");
    const saved = await Contractor.find({ businessId, deletedAt: null }).lean<Any[]>();
    expect(saved).toHaveLength(50);
    for (const c of CONTRACTORS) {
      const s = saved.find((x) => x.contractorCode === c.code)!;
      expect({ code: c.code, wage: String(s.defaultDailyWage), email: s.email, from: s.contractStartDate?.toISOString().slice(0, 10), structure: Boolean(s.salaryStructureId) }).toEqual({
        code: c.code,
        wage: String(c.wage),
        email: `contractor${c.i + 1}@labour.example`,
        from: "2026-04-01",
        structure: true,
      });
    }
  });

  it("imports 50 contract workers from Excel", async () => {
    const rows = WORKERS.map((w): Record<string, Cell> => ({
      Name: `Worker ${pad(w.i + 1)}`,
      "Mobile Number": 9700000000 + w.i,
      Contractors: w.contractors.join(", "),
      "Worker Code": w.code,
      Gender: w.i % 4 === 0 ? "FEMALE" : "MALE",
      "Date of Birth": new Date(Date.UTC(1990 + (w.i % 10), w.i % 12, 15)),
      "Aadhaar": 234500000000 + w.i,
      "Skill Category": ["UNSKILLED", "SEMI_SKILLED", "SKILLED", "HIGHLY_SKILLED"][w.i % 4],
      "Date of Joining": new Date(Date.UTC(2026, 0, 5)),
      "Day Wage": w.ownWage || "",
      "Overtime Rate Per Hour": w.ownOtRate || "",
    }));
    expect((await importMaster("hr-contract-workers", rows)).commit.imported).toBe(50);
    const { ContractWorker } = await import("@/models/contractLabour");
    expect(await ContractWorker.countDocuments({ businessId, deletedAt: null })).toBe(50);
    const shared = await ContractWorker.findOne({ businessId, workerCode: "LW050" }).lean<Any>();
    expect(shared.contractorIds).toHaveLength(2);
  });

  it("imports the workers' November attendance from the monthly Excel template, with overtime", async () => {
    const { labourAttendanceImportTemplate, previewLabourAttendanceImport, commitLabourAttendanceImport } = await import("@/lib/hr/labourAttendanceImport");
    const { parseImportFile } = await imp();
    const target = { kind: "monthly" as const, year: YEAR, month: MONTH };
    const template = await labourAttendanceImportTemplate(ctx, target, "xlsx");
    const byCode = new Map(WORKERS.map((w) => [w.code, w]));
    const file = await editTemplate(
      template.buffer,
      (row) => {
        const w = byCode.get(String(row["Worker Code"]))!;
        const n = dayOf(row.Date);
        const contractor = w.contractors.length > 1 && n > 10 ? w.contractors[1] : w.contractors[0];
        if (n <= OT_DAYS) return { "Contractor Code": contractor, Status: "P", In: "09:30", Out: "20:30" };
        if (n <= w.present) return { "Contractor Code": contractor, Status: "P", In: null, Out: null };
        if (n <= w.present + w.halfDays) return { "Contractor Code": contractor, Status: "HD", In: null, Out: null };
        return { "Contractor Code": contractor, Status: "A", In: null, Out: null };
      },
      "labour-november.xlsx"
    );
    const sheet = await parseImportFile(file);
    expect(sheet.rows).toHaveLength(50 * DAYS);
    const preview = await previewLabourAttendanceImport(ctx, target, sheet);
    expect(preview.errors).toEqual([]);
    expect(preview.rows.flatMap((r) => r.errors)).toEqual([]);
    const out = await commitLabourAttendanceImport(ctx, target, sheet);
    expect(out).toMatchObject({ held: 0 });
  });

  it("adds the month's labour incentive (25 days → 1 day's wage, 28 → 2)", async () => {
    const matrix = await create("hr-labour-incentive-matrices", {
      name: "Attendance bonus",
      period: "MONTH",
      basis: "DAYS",
      slabs: [
        { minValue: 25, incentiveDays: 1 },
        { minValue: 28, incentiveDays: 2 },
      ],
      payoutMonth: 0,
    });
    const { postLabourIncentive } = await import("@/lib/hr/labourIncentive");
    const out = (await postLabourIncentive(ctx, { matrixId: String(matrix._id ?? matrix.id), year: YEAR, month: MONTH, remove: false })) as Any;
    expect(out.pendingApproval).toBeUndefined();
  });

  it("generates the labour payroll and every wage slip adds up", async () => {
    const { generateLabourPayroll, saveLabourDeductions, getLabourRun } = await import("@/lib/hr/labourPayroll");
    const { LabourPayrollRun } = await import("@/models/contractLabour");
    const gen = await generateLabourPayroll(ctx, { year: YEAR, month: MONTH });
    expect(gen.created).toHaveLength(50);

    // Recoveries typed on the drafts: advance and canteen.
    const runs = await LabourPayrollRun.find({ businessId, year: YEAR, month: MONTH }).lean<Any[]>();
    const deductions = new Map<string, Decimal>();
    for (const run of runs) {
      const view = await getLabourRun(ctx, String(run._id));
      const rows = view.slips
        .map((s: Any) => {
          const w = WORKERS.find((x) => x.code === s.workerCode)!;
          const amount = w.i % 4 === 0 ? "500" : w.i % 6 === 1 ? "250" : "";
          return amount ? { workerId: s.workerId, amount, note: w.i % 4 === 0 ? "Advance recovery" : "Canteen" } : null;
        })
        .filter(Boolean) as Any[];
      for (const r of rows) deductions.set(`${(view.slips as Any[]).find((s) => s.workerId === r.workerId).workerCode}:${run.contractor.code}`, D(r.amount));
      if (rows.length) await saveLabourDeductions(ctx, String(run._id), { rows });
    }

    const mismatches: string[] = [];
    let total = D(0);
    for (const run of runs) {
      const view = await getLabourRun(ctx, String(run._id));
      const c = CONTRACTORS.find((x) => x.code === run.contractor.code)!;
      expect(view.run.salaryStructure).toEqual({ code: "LAB-26", name: "Labour Wages 2026" });
      expect(view.run.headsProblem ?? "").toBe("");
      for (const s of view.slips as Any[]) {
        const w = WORKERS.find((x) => x.code === s.workerCode)!;
        // The shared worker's days 1–10 are booked to the first contractor, the rest to the second.
        const shared = w.contractors.length > 1;
        const first = c.code === w.contractors[0];
        const presentDays = shared ? (first ? 10 : w.present - 10) : w.present;
        const halfDays = shared && first ? 0 : w.halfDays;
        const otMinutes = shared && !first ? 0 : OT_DAYS * OT_MINUTES_PER_DAY;
        const wage = D(w.ownWage || c.wage);
        const payable = D(presentDays).plus(D(halfDays).div(2));
        const wages = r2(wage.times(payable));
        const rate = w.ownOtRate ? D(w.ownOtRate) : c.otType === "FIXED" ? D(c.otRate) : r2(wage.div(9).times(c.otMultiple));
        const ot = r2(rate.times(otMinutes).div(60));
        const incentiveDays = payable.gte(28) ? 2 : payable.gte(25) ? 1 : 0;
        const incentive = r2(wage.times(incentiveDays));
        const gross = wages.plus(ot).plus(incentive);
        const ded = deductions.get(`${w.code}:${c.code}`) ?? D(0);
        const basic = r2(wages.times(60).div(100));
        const want = {
          slip: `${w.code}@${c.code}`,
          payable: payable.toNumber(),
          wages: wages.toFixed(2),
          otHours: D(otMinutes).div(60).toFixed(2),
          ot: ot.toFixed(2),
          incentive: incentive.toFixed(2),
          heads: { BASIC: basic.toFixed(2), DA: wages.minus(basic).toFixed(2) },
          gross: gross.toFixed(2),
          deduction: ded.toFixed(2),
          net: gross.minus(ded).toFixed(2),
        };
        const got = {
          slip: `${w.code}@${c.code}`,
          payable: Number(s.payableDays),
          wages: s.wages,
          otHours: s.overtimeHours,
          ot: s.overtimeAmount,
          incentive: s.incentiveAmount,
          heads: s.heads,
          gross: s.gross,
          deduction: s.deduction,
          net: s.netPay,
        };
        if (JSON.stringify(got) !== JSON.stringify(want)) mismatches.push(`\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`);
        total = total.plus(gross.minus(ded));
      }
    }
    expect(mismatches).toEqual([]);
    const after = await LabourPayrollRun.find({ businessId, year: YEAR, month: MONTH }).lean<Any[]>();
    expect(after.reduce((t, r) => t.plus(asText(r.totalNet)), D(0)).toFixed(2)).toBe(total.toFixed(2));
    expect(after.reduce((t, r) => t + r.workerCount, 0)).toBe(51); // the shared worker is on two sheets
  });

  it("approves and pays the labour payroll, which locks the contractors' attendance", async () => {
    const { approveLabourRun, payLabourRun } = await import("@/lib/hr/labourPayroll");
    const { LabourPayrollRun } = await import("@/models/contractLabour");
    const runs = await LabourPayrollRun.find({ businessId, year: YEAR, month: MONTH }).lean<Any[]>();
    for (const run of runs) expect(await approveLabourRun(ctx, String(run._id))).toMatchObject({ status: "APPROVED" });
    for (const run of runs.slice(0, 10)) expect(await payLabourRun(ctx, String(run._id), { paidOn: "2026-12-05", paymentMode: "BANK", reference: "NEFT" })).toMatchObject({ status: "PAID" });

    const { labourAttendanceImportTemplate, commitLabourAttendanceImport } = await import("@/lib/hr/labourAttendanceImport");
    const { parseImportFile } = await imp();
    const target = { kind: "monthly" as const, year: YEAR, month: MONTH };
    const changed = await editTemplate(
      (await labourAttendanceImportTemplate(ctx, target, "xlsx")).buffer,
      (row) => (row["Worker Code"] === "LW001" && dayOf(row.Date) === 30 ? { Status: "P" } : undefined),
      "labour-late.xlsx"
    );
    await expect(commitLabourAttendanceImport(ctx, target, await parseImportFile(changed))).rejects.toMatchObject({ code: "IMPORT_HAS_ERRORS" });
  });
});
