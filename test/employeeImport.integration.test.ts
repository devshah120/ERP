import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import mongoose, { Types } from "mongoose";
import ExcelJS from "exceljs";
import type { AuthContext } from "@/lib/auth/context";

process.env.JWT_ACCESS_SECRET = "test-access-secret-0123456789-0123456789-0123456789";
process.env.JWT_REFRESH_SECRET = "test-refresh-secret-0123456789-0123456789-0123456789";

let replSet: MongoMemoryReplSet;

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 }, instanceOpts: [{ launchTimeout: 60_000 }] });
  process.env.MONGODB_URI = replSet.getUri("employee-import-test");
  await mongoose.connect(process.env.MONGODB_URI);
}, 120_000);

afterAll(async () => {
  await mongoose.disconnect();
  await replSet.stop();
});

/** Employee import: template (Excel and CSV), validation against the form's rules, and commit. */
describe("Employee import", () => {
  const businessId = new Types.ObjectId();
  const ctx = { userId: new Types.ObjectId(), businessId, roleId: new Types.ObjectId(), permissions: ["*"], branchIds: [], warehouseIds: [], products: ["HRMS"] } as unknown as AuthContext;
  const live = { businessId, deletedAt: null, status: "ACTIVE" };

  const csv = (lines: string[]) => new File([lines.join("\r\n")], "employees.csv", { type: "text/csv" });
  const HEADER = [
    "Employee Name", "Employee Code", "Mobile Number", "Gender", "Date of Joining", "Probation End Date", "Confirmation Date",
    "Department", "Designation", "Grade", "Shift", "Holiday Calendar", "Work Location", "Salary Structure", "Gross Salary", "Reports To", "Employment Type", "OT Applicable",
  ].join(",");
  const row = (o: Record<string, string>) =>
    [
      o.name ?? "Asha Verma", o.code ?? "", o.phone ?? "9820011221", o.gender ?? "FEMALE", o.joined ?? "2026-04-01", o.probation ?? "2026-09-30", o.confirm ?? "2026-10-01",
      o.dept ?? "Human Resources", o.desig ?? "Executive", o.grade ?? "G1", o.shift ?? "General", o.calendar ?? "Default", o.location ?? "Head office",
      o.structure ?? "Standard", o.amount ?? "30000", o.manager ?? "", o.type ?? "", o.ot ?? "",
    ].join(",");

  const preview = async (lines: string[]) => {
    const { parseImportFile, previewImport } = await import("@/lib/import/service");
    return previewImport("hr-employees", await parseImportFile(csv(lines)), ctx);
  };

  beforeAll(async () => {
    const { HrDepartment, Designation, HrGrade, Shift, HolidayCalendar, SalaryStructure } = await import("@/models/hr");
    await HrDepartment.collection.insertOne({ ...live, code: "DEP-1", name: "Human Resources" });
    await Designation.collection.insertOne({ ...live, code: "DSG-1", name: "Executive" });
    await HrGrade.collection.insertOne({ ...live, code: "G1", name: "Grade One" });
    await Shift.collection.insertOne({ ...live, name: "General" });
    await HolidayCalendar.collection.insertOne({ ...live, code: "HC-1", name: "Default" });
    await SalaryStructure.create({ businessId, code: "STD", name: "Standard", lines: [{ component: "BASIC", calcType: "BALANCE", value: 0 }] });
  });

  it("builds the Excel template with the workspace's own lists and drop-downs", async () => {
    const { buildImportTemplate } = await import("@/lib/import/service");
    const { getImportDefinition } = await import("@/lib/import/registry");
    const def = getImportDefinition("hr-employees")!;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await buildImportTemplate(def, ctx)) as unknown as ArrayBuffer);

    expect(wb.worksheets.map((w) => w.name)).toEqual(["Instructions", "Data", "Lists"]);
    const data = wb.getWorksheet("Data")!;
    expect(data.getRow(1).values).toEqual([undefined, ...def.fields.map((f) => f.header)]);
    // The sample row names things that exist here, so it imports as it is.
    const header = (name: string) => def.fields.findIndex((f) => f.header === name) + 1;
    expect(data.getRow(2).getCell(header("Department")).value).toBe("Human Resources");
    expect(data.getRow(2).getCell(header("Salary Structure")).value).toBe("Standard");
    expect(data.getRow(2).getCell(header("Reports To")).value ?? "").toBe("");
    expect(data.getCell(2, header("Gender")).dataValidation?.formulae?.[0]).toBe('"MALE,FEMALE,OTHER"');
    expect(data.getCell(5, header("Department")).dataValidation?.formulae?.[0]).toMatch(/^Lists!/);
    // Phone and dates stay text so nothing is reformatted.
    expect(data.getColumn(header("Mobile Number")).numFmt).toBe("@");
    // Required columns are marked.
    expect((data.getCell(1, header("Employee Name")).fill as ExcelJS.FillPattern).fgColor?.argb).toBe("FFB3261E");
  });

  it("builds the CSV template with the same columns", async () => {
    const { buildCsvTemplate, csvExamples, parseImportFile } = await import("@/lib/import/service");
    const { getImportDefinition } = await import("@/lib/import/registry");
    const def = getImportDefinition("hr-employees")!;
    const buffer = buildCsvTemplate(def, await csvExamples(def, ctx));
    expect(buffer.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))).toBe(true);

    const sheet = await parseImportFile(new File([new Uint8Array(buffer)], "t.csv"));
    expect(sheet.headers).toEqual(def.fields.map((f) => f.header));
    expect(sheet.rows).toHaveLength(1);
    expect(sheet.rows[0].cells["Department"]).toBe("Human Resources");
  });

  it("accepts a row with no reporting manager and works the salary heads out", async () => {
    const result = await preview([HEADER, row({})]);
    expect(result.errors).toEqual([]);
    expect(result.validRows).toBe(1);
    expect(result.rows[0].values).toMatchObject({ name: "Asha Verma", gender: "FEMALE", dateOfJoining: "2026-04-01" });
    expect(result.rows[0].values.reportingManagerId ?? "").toBe("");
    // Only the gross is in the file; the heads are worked out from the structure and shown in the preview.
    expect(result.rows[0].summary).toContain("Basic 30000");
  });

  it("reads dd-mm-yyyy dates, any case for choices, and ';' separated CSV", async () => {
    const { parseImportFile, previewImport } = await import("@/lib/import/service");
    const semi = [HEADER, row({ joined: "01-04-2026", probation: "30/09/2026", gender: "female", type: "full time", ot: "no" })].map((l) => l.replace(/,/g, ";"));
    const result = await previewImport("hr-employees", await parseImportFile(csv(semi)), ctx);
    expect(result.errors).toEqual([]);
    expect(result.rows[0].values).toMatchObject({ dateOfJoining: "2026-04-01", probationEndDate: "2026-09-30", gender: "FEMALE", employmentType: "FULL_TIME", otApplicable: false });
  });

  it("flags each problem on its own row and column, as the form would", async () => {
    const result = await preview([
      HEADER,
      row({ name: "Bad Date", joined: "31-02-2026" }),
      row({ name: "Bad Dept", dept: "Nowhere" }),
      row({ name: "Bad Gender", gender: "robot" }),
      row({ name: "No Salary", amount: "0" }),
      row({ name: "Unknown Boss", manager: "EMP-999" }),
      row({ name: "OT Without Setting", ot: "Yes" }),
      row({ name: "Fine One" }),
    ]);
    const by = (name: string) => result.errors.filter((e) => e.row === 2 + ["Bad Date", "Bad Dept", "Bad Gender", "No Salary", "Unknown Boss", "OT Without Setting", "Fine One"].indexOf(name));
    expect(by("Bad Date")[0]).toMatchObject({ column: "Date of Joining" });
    expect(by("Bad Dept")[0]).toMatchObject({ column: "Department" });
    expect(by("Bad Gender")[0]).toMatchObject({ column: "Gender" });
    expect(by("No Salary")[0]).toMatchObject({ column: "Gross Salary" });
    expect(by("Unknown Boss")[0]).toMatchObject({ column: "Reports To" });
    expect(by("OT Without Setting").length).toBeGreaterThan(0);
    expect(by("Fine One")).toEqual([]);
    expect(result.validRows).toBe(1);
  });

  it("refuses a file missing a required column", async () => {
    const result = await preview(["Employee Name,Mobile Number", "Asha Verma,9820011221"]);
    expect(result.missingHeaders).toEqual(expect.arrayContaining(["Department", "Salary Structure", "Date of Joining"]));
    expect(result.missingHeaders).not.toContain("Reports To");
  });

  it("imports the file, numbering codes and splitting salary, and treats a used code as a duplicate", async () => {
    const { parseImportFile, commitImport } = await import("@/lib/import/service");
    const { Employee } = await import("@/models/hr");
    const file = [HEADER, row({ name: "Boss One", code: "BOSS-1", phone: "9000000001" }), row({ name: "Worker Two", phone: "9000000002", manager: "BOSS-1" })];

    // The manager is in the same file but not saved yet: the first pass says so.
    expect((await preview(file)).errors.some((e) => e.column === "Reports To")).toBe(true);

    // Import the manager first, then the person under them.
    expect((await commitImport("hr-employees", await parseImportFile(csv(file.slice(0, 2))), ctx, { skipDuplicates: true })).imported).toBe(1);
    const second = await commitImport("hr-employees", await parseImportFile(csv([file[0], file[1], file[2]])), ctx, { skipDuplicates: true });
    expect(second).toMatchObject({ imported: 1, skippedDuplicates: 1 });

    const boss = await Employee.findOne({ businessId, employeeCode: "BOSS-1" }).lean<Record<string, unknown>>();
    const worker = await Employee.findOne({ businessId, name: "Worker Two" }).lean<Record<string, unknown>>();
    expect(boss?.reportingManagerId ?? null).toBeNull();
    expect(String(worker?.reportingManagerId)).toBe(String(boss?._id));
    expect(String(worker?.employeeCode)).toMatch(/^EMP-/);
    // "All basic" structure: the whole ₹30,000 is basic.
    expect(String(worker?.basic)).toBe("30000");
    expect(String(worker?.salaryAmount)).toBe("30000");
  });
});
