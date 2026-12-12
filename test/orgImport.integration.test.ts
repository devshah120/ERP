import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import mongoose, { Types } from "mongoose";
import type { AuthContext } from "@/lib/auth/context";

process.env.JWT_ACCESS_SECRET = "test-access-secret-0123456789-0123456789-0123456789";
process.env.JWT_REFRESH_SECRET = "test-refresh-secret-0123456789-0123456789-0123456789";

let replSet: MongoMemoryReplSet;

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 }, instanceOpts: [{ launchTimeout: 60_000 }] });
  process.env.MONGODB_URI = replSet.getUri("org-import-test");
  await mongoose.connect(process.env.MONGODB_URI);
}, 120_000);

afterAll(async () => {
  await mongoose.disconnect();
  await replSet.stop();
});

/** Department and Designation import: templates, validation, duplicates (name and code), commit. */
describe("Department and Designation import", () => {
  const businessId = new Types.ObjectId();
  const ctx = { userId: new Types.ObjectId(), businessId, roleId: new Types.ObjectId(), permissions: ["*"], branchIds: [], warehouseIds: [], products: ["HRMS"] } as unknown as AuthContext;

  const csv = (lines: string[]) => new File([lines.join("\r\n")], "org.csv", { type: "text/csv" });
  const preview = async (resource: string, lines: string[]) => {
    const { parseImportFile, previewImport } = await import("@/lib/import/service");
    return previewImport(resource, await parseImportFile(csv(lines)), ctx);
  };
  const commit = async (resource: string, lines: string[], existing: "update" | "skip" = "update") => {
    const { parseImportFile, commitImport } = await import("@/lib/import/service");
    return commitImport(resource, await parseImportFile(csv(lines)), ctx, { existing });
  };

  const DEPT = "Department,Code,Department Head,Cost Centre,Description,Status";
  const DESIG = "Designation,Code,Description,Status";

  beforeAll(async () => {
    const { Employee } = await import("@/models/hr");
    await Employee.collection.insertOne({ businessId, deletedAt: null, status: "ACTIVE", employeeCode: "EMP-000001", name: "Asha Verma" });
  });

  it("both masters offer an import, and the templates carry their columns", async () => {
    const { getImportDefinition } = await import("@/lib/import/registry");
    const { buildCsvTemplate, csvExamples, parseImportFile } = await import("@/lib/import/service");
    for (const [key, headers] of [
      ["hr-departments", DEPT],
      ["hr-designations", DESIG],
    ] as const) {
      const def = getImportDefinition(key)!;
      expect(def).toBeTruthy();
      const sheet = await parseImportFile(new File([new Uint8Array(buildCsvTemplate(def, await csvExamples(def, ctx)))], "t.csv"));
      expect(sheet.headers.join(",")).toBe(headers);
      expect(sheet.rows).toHaveLength(1);
    }
  });

  it("imports designations, numbers them automatically, and shows the same file again as duplicates", async () => {
    const lines = [DESIG, "Senior Executive,,Leads a team,", "Executive,,,INACTIVE", "Manager,MGR,,"];
    const first = await preview("hr-designations", lines);
    expect(first.errorRows).toBe(0);
    expect(first.validRows).toBe(3);

    const done = await commit("hr-designations", lines);
    expect(done.imported).toBe(3);

    const { Designation } = await import("@/models/hr");
    const saved = await Designation.find({ businessId }).sort({ name: 1 }).lean<{ name: string; code: string; status: string }[]>();
    expect(saved.map((d) => d.name)).toEqual(["Executive", "Manager", "Senior Executive"]);
    expect(saved.find((d) => d.name === "Manager")!.code).toBe("MGR");
    expect(saved.find((d) => d.name === "Executive")!.status).toBe("INACTIVE");
    expect(saved.find((d) => d.name === "Senior Executive")!.status).toBe("ACTIVE");
    expect(saved.find((d) => d.name === "Senior Executive")!.code).toMatch(/^DSG-/);

    const again = await preview("hr-designations", lines);
    expect(again.duplicateRows).toBe(3);
    expect(again.validRows).toBe(0);
    expect((await commit("hr-designations", lines)).imported).toBe(0);
    expect(await Designation.countDocuments({ businessId })).toBe(3);
  });

  it("treats a code that is already taken as a duplicate even under a new name", async () => {
    const res = await preview("hr-designations", [DESIG, "Chief Manager,MGR,,"]);
    expect(res.errorRows).toBe(0);
    expect(res.duplicateRows).toBe(1);
  });

  it("updates the records a file's rows point at, keeping what a blank cell leaves out", async () => {
    const { Designation } = await import("@/models/hr");
    // Found by name: the description changes, the blank status and code stay as stored.
    const lines = [DESIG, "Executive,,Runs the counter,"];
    const res = await preview("hr-designations", lines);
    expect(res).toMatchObject({ errorRows: 0, validRows: 0, duplicateRows: 1, updateRows: 1, unchangedRows: 0 });
    expect(res.rows[0].changes).toEqual([{ column: "Description", from: "—", to: "Runs the counter" }]);

    // Left alone when the user chooses so.
    expect(await commit("hr-designations", lines, "skip")).toMatchObject({ imported: 0, updated: 0, skippedDuplicates: 1 });
    expect((await Designation.findOne({ businessId, name: "Executive" }).lean<{ description?: string }>())!.description ?? "").toBe("");

    expect(await commit("hr-designations", lines)).toMatchObject({ imported: 0, updated: 1, skippedDuplicates: 0 });
    const exec = await Designation.findOne({ businessId, name: "Executive" }).lean<{ description: string; status: string; code: string }>();
    expect(exec).toMatchObject({ description: "Runs the counter", status: "INACTIVE" });
    expect(exec!.code).toMatch(/^DSG-/);
    expect((await preview("hr-designations", lines)).unchangedRows).toBe(1);

    // A row whose name and code belong to two different records can't tell which one it means.
    const clash = await preview("hr-designations", [DESIG, "Executive,MGR,,"]);
    expect(clash.errorRows).toBe(1);
  });

  it("refuses a name or code repeated inside one file, and a too-short name", async () => {
    const res = await preview("hr-designations", [DESIG, "Analyst,AN1,,", "analyst,,,", "Auditor,AN1,,", "X,,,"]);
    const byRow = (n: number) => res.rows.find((r) => r.row === n)!;
    expect(byRow(2).errors).toHaveLength(0);
    expect(byRow(3).errors.some((e) => e.column === "Designation")).toBe(true);
    expect(byRow(4).errors.some((e) => e.column === "Code")).toBe(true);
    expect(byRow(5).errors.length).toBeGreaterThan(0);
  });

  it("imports departments with an optional head found by employee code or name", async () => {
    const lines = [DEPT, "Human Resources,,EMP-000001,CC-10,People team,", "Finance,FIN,Asha Verma,,,", "Operations,,,,,INACTIVE"];
    const res = await preview("hr-departments", lines);
    expect(res.errorRows).toBe(0);
    expect(res.validRows).toBe(3);

    expect((await commit("hr-departments", lines)).imported).toBe(3);
    const { HrDepartment, Employee } = await import("@/models/hr");
    const asha = await Employee.findOne({ businessId, employeeCode: "EMP-000001" }).lean<{ _id: Types.ObjectId }>();
    const rows = await HrDepartment.find({ businessId }).lean<{ name: string; code: string; headEmployeeId?: Types.ObjectId; costCenter?: string; status: string }[]>();
    const hr = rows.find((d) => d.name === "Human Resources")!;
    expect(String(hr.headEmployeeId)).toBe(String(asha!._id));
    expect(hr.costCenter).toBe("CC-10");
    expect(hr.code).toMatch(/^DEP-/);
    expect(String(rows.find((d) => d.name === "Finance")!.headEmployeeId)).toBe(String(asha!._id));
    expect(rows.find((d) => d.name === "Finance")!.code).toBe("FIN");
    expect(rows.find((d) => d.name === "Operations")!.headEmployeeId ?? null).toBeNull();
    expect(rows.find((d) => d.name === "Operations")!.status).toBe("INACTIVE");
  });

  it("flags a head that is not an employee yet, and nothing is saved while a row has an error", async () => {
    const lines = [DEPT, "Legal,,EMP-999999,,,", "Stores,,,,,"];
    const res = await preview("hr-departments", lines);
    expect(res.errorRows).toBe(1);
    expect(res.rows[0].errors[0].column).toBe("Department Head");
    await expect(commit("hr-departments", lines)).rejects.toThrow(/Cannot import/);
    const { HrDepartment } = await import("@/models/hr");
    expect(await HrDepartment.countDocuments({ businessId, name: { $in: ["Legal", "Stores"] } })).toBe(0);
  });

  it("a department and a designation with the same name do not clash", async () => {
    const res = await preview("hr-designations", [DESIG, "Finance,,,"]);
    expect(res.duplicateRows).toBe(0);
    expect(res.validRows).toBe(1);
  });
});
