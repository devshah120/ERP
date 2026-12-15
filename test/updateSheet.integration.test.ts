import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import mongoose, { Types } from "mongoose";
import type { AuthContext } from "@/lib/auth/context";

process.env.JWT_ACCESS_SECRET = "test-access-secret-0123456789-0123456789-0123456789";
process.env.JWT_REFRESH_SECRET = "test-refresh-secret-0123456789-0123456789-0123456789";

let replSet: MongoMemoryReplSet;

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 }, instanceOpts: [{ launchTimeout: 60_000 }] });
  process.env.MONGODB_URI = replSet.getUri("update-sheet-test");
  await mongoose.connect(process.env.MONGODB_URI);
}, 120_000);

afterAll(async () => {
  await mongoose.disconnect();
  await replSet.stop();
});

/** The Update sheet (saved records with their Record ID) and the import read from a master's form. */
describe("Update sheet", () => {
  const businessId = new Types.ObjectId();
  const ctx = { userId: new Types.ObjectId(), businessId, roleId: new Types.ObjectId(), permissions: ["*"], branchIds: [], warehouseIds: [], products: ["ERP", "HRMS"] } as unknown as AuthContext;

  const csv = (text: string) => new File([text], "sheet.csv", { type: "text/csv" });
  const service = () => import("@/lib/import/service");
  const definition = async (resource: string) => (await import("@/lib/import/definitions")).importDefinitionFor(resource)!;

  /** The Update sheet as CSV text, as the download gives it. */
  const updateSheet = async (resource: string) => {
    const { updateSheetRows, buildCsvTemplate } = await service();
    const def = await definition(resource);
    return buildCsvTemplate(def, undefined, await updateSheetRows(def, ctx)).toString("utf8").replace(/^﻿/, "");
  };
  const preview = async (resource: string, text: string) => {
    const { parseImportFile, previewImport } = await service();
    return previewImport(resource, await parseImportFile(csv(text)), ctx);
  };
  const commit = async (resource: string, text: string) => {
    const { parseImportFile, commitImport } = await service();
    return commitImport(resource, await parseImportFile(csv(text)), ctx, { existing: "update" });
  };

  it("every master with a form can be imported, with the form's columns", async () => {
    const { RESOURCE_UI } = await import("@/lib/resources/ui/registry");
    const { getResource } = await import("@/lib/resources/registry");
    for (const key of Object.keys(RESOURCE_UI)) {
      if (!getResource(key)) continue;
      expect(await definition(key), key).toBeTruthy();
    }
    const grades = await definition("hr-grades");
    expect(grades.derived).toBe(true);
    expect(grades.duplicateKey?.path).toBe("code");
    expect(grades.fields.map((f) => f.header)).toEqual(["Code", "Name", "Record status", "Description"]);
    // A letter template's body is rich text, so its sheet only changes saved templates.
    expect((await definition("hr-letter-templates")).updateOnly).toBe(true);
  });

  it("lists saved records with their Record ID; uploaded unchanged it changes nothing", async () => {
    await commit("hr-designations", ["Designation,Code,Description,Status", "Executive,EXE,,", "Manager,MGR,Leads a team,", "Trainee,,,INACTIVE"].join("\r\n"));
    const sheet = await updateSheet("hr-designations");
    const lines = sheet.trim().split("\r\n");
    expect(lines[0]).toBe("Record ID,Designation,Code,Description,Status");
    expect(lines).toHaveLength(4);
    expect(lines[1]).toMatch(/^[a-f\d]{24},Executive,EXE,,ACTIVE$/);

    const again = await preview("hr-designations", sheet);
    expect(again.errorRows).toBe(0);
    expect(again.validRows).toBe(0);
    expect(again.updateRows).toBe(0);
    expect(again.unchangedRows).toBe(3);
  });

  it("changes a record's name and status through its Record ID, and refuses a name another record has", async () => {
    const sheet = await updateSheet("hr-designations");
    const edited = sheet.replace(",Executive,EXE,,ACTIVE", ",Senior Executive,EXE,,INACTIVE");
    const p = await preview("hr-designations", edited);
    expect(p.errorRows).toBe(0);
    expect(p.updateRows).toBe(1);
    const row = p.rows.find((r) => (r.changes?.length ?? 0) > 0)!;
    expect(row.changes!.map((c) => `${c.column}: ${c.from} → ${c.to}`)).toEqual(["Designation: Executive → Senior Executive", "Status: ACTIVE → INACTIVE"]);

    const done = await commit("hr-designations", edited);
    expect(done).toMatchObject({ imported: 0, updated: 1 });
    const { Designation } = await import("@/models/hr");
    const saved = await Designation.findOne({ businessId, code: "EXE" }).lean<{ name: string; status: string }>();
    expect(saved).toMatchObject({ name: "Senior Executive", status: "INACTIVE" });

    const clash = (await updateSheet("hr-designations")).replace(",Senior Executive,EXE,", ",Manager,EXE,");
    const refused = await preview("hr-designations", clash);
    expect(refused.errorRows).toBe(1);
    expect(refused.errors[0].message).toMatch(/already belongs to another record/);

    const unknown = await preview("hr-designations", `Record ID,Designation,Code,Description,Status\r\n${new Types.ObjectId()},Ghost,,,`);
    expect(unknown.errors[0]).toMatchObject({ column: "Record ID" });
  });

  it("a master without a hand-written import: adds rows from the form's columns and updates them by Record ID", async () => {
    const added = await commit("hr-grades", ["Code,Name,Record status,Description", "G1,Staff,ACTIVE,", "G2,Officer,,Middle grade"].join("\r\n"));
    expect(added.imported).toBe(2);

    const sheet = await updateSheet("hr-grades");
    expect(sheet.split("\r\n")[0]).toBe("Record ID,Code,Name,Record status,Description");
    const renamed = sheet.replace(",G2,Officer,ACTIVE,Middle grade", ",G2,Senior Officer,ACTIVE,Middle grade");
    const p = await preview("hr-grades", renamed);
    expect(p.updateRows).toBe(1);
    expect((await commit("hr-grades", renamed)).updated).toBe(1);

    const { HrGrade } = await import("@/models/hr");
    expect((await HrGrade.findOne({ businessId, code: "G2" }).lean<{ name: string }>())!.name).toBe("Senior Officer");
    // The plain template (no Record ID) still finds the saved grade by its code.
    const byCode = await preview("hr-grades", "Code,Name,Record status,Description\r\nG1,Staff Grade,,");
    expect(byCode.updateRows).toBe(1);
  });

  it("writes a linked record by name, so the sheet reads back to the same link", async () => {
    const brDef = await definition("branches");
    const brHeader = brDef.fields.map((f) => f.header);
    expect(brDef.fields.map((f) => f.path)).toEqual(["code", "name", "isDefault", "status", "address"]);
    await commit("branches", [brHeader.join(","), "HO,Head Office,Yes,,", "SRT,Surat,No,,"].join("\r\n"));
    const whDef = await definition("warehouses");
    const branchHeader = whDef.fields.find((f) => f.path === "branchId")!.header;
    const header = whDef.fields.map((f) => f.header);
    const row = (values: Record<string, string>) => header.map((h) => values[h] ?? "").join(",");
    const codeHeader = whDef.fields.find((f) => f.path === "code")!.header;
    const nameHeader = whDef.fields.find((f) => f.path === "name")!.header;
    const added = await commit("warehouses", [header.join(","), row({ [codeHeader]: "WH1", [nameHeader]: "Main store", [branchHeader]: "Surat" })].join("\r\n"));
    expect(added.imported).toBe(1);

    const sheet = await updateSheet("warehouses");
    expect(sheet).toContain(",Surat,");
    expect((await preview("warehouses", sheet)).updateRows).toBe(0);
    const moved = await preview("warehouses", sheet.replace(",Surat,", ",Head Office,"));
    expect(moved.rows[0].changes).toEqual([{ column: branchHeader, from: "Surat", to: "Head Office" }]);
  });
});
