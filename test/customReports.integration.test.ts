import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import mongoose, { Types } from "mongoose";
import type { AuthContext } from "@/lib/auth/context";
import type { ReportConfig } from "@/lib/hr/customReports/types";

let replSet: MongoMemoryReplSet;

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 }, instanceOpts: [{ launchTimeout: 60_000 }] });
  process.env.MONGODB_URI = replSet.getUri("custom-reports-test");
  await mongoose.connect(process.env.MONGODB_URI);
}, 120_000);

afterAll(async () => {
  await mongoose.disconnect();
  await replSet.stop();
});

/** Custom Report Builder: real data in, the right rows, totals and access out. */
describe("Custom report builder", () => {
  const businessId = new Types.ObjectId();
  const owner = { userId: new Types.ObjectId(), businessId, roleId: new Types.ObjectId(), permissions: ["*"], branchIds: [], warehouseIds: [], products: ["HRMS"] } as unknown as AuthContext;
  // HR clerk: may see employees and attendance, not payroll.
  const clerk = { ...owner, userId: new Types.ObjectId(), permissions: ["hr-custom-reports.view", "hr-custom-reports.create", "hr-employees.view", "hr-attendance.view"] } as unknown as AuthContext;

  const config = (over: Partial<ReportConfig>): ReportConfig => ({
    name: "Test",
    description: "",
    category: "EMPLOYEE",
    modules: ["employee"],
    columns: [],
    displayType: "DETAILED",
    period: { kind: "THIS_MONTH" },
    filters: [],
    groupBy: [],
    aggregations: [],
    sort: null,
    includeExited: false,
    visibility: "PRIVATE",
    ...over,
  });
  const col = (key: string) => ({ key, label: "", width: 0 });
  const run = async (ctx: AuthContext, c: ReportConfig) => {
    const { runReport } = await import("@/lib/hr/customReports/engine");
    return runReport(ctx, c, { page: 1, pageSize: 50 });
  };

  it("sets up two departments, three employees and some attendance", async () => {
    const { Employee, HrDepartment, Attendance } = await import("@/models/hr");
    const live = { businessId, deletedAt: null, status: "ACTIVE" };
    const add = async (model: unknown, doc: object) => (await (model as { collection: { insertOne: (d: object) => Promise<{ insertedId: unknown }> } }).collection.insertOne(doc)).insertedId as Types.ObjectId;
    const sales = await add(HrDepartment, { ...live, code: "SAL", name: "Sales" });
    const ops = await add(HrDepartment, { ...live, code: "OPS", name: "Operations" });
    const pay = (basic: number, hra: number) => ({ basic: mongoose.Types.Decimal128.fromString(String(basic)), hra: mongoose.Types.Decimal128.fromString(String(hra)) });
    const asha = await add(Employee, { ...live, employeeCode: "E1", name: "Asha", departmentId: sales, employmentStatus: "CONFIRMED", dateOfJoining: new Date("2020-01-01"), ...pay(20000, 8000) });
    await add(Employee, { ...live, employeeCode: "E2", name: "Ravi", departmentId: sales, employmentStatus: "CONFIRMED", dateOfJoining: new Date("2021-01-01"), ...pay(15000, 5000.5) });
    await add(Employee, { ...live, employeeCode: "E3", name: "Meera", departmentId: ops, employmentStatus: "CONFIRMED", dateOfJoining: new Date("2022-01-01"), ...pay(10000, 0) });
    await add(Employee, { ...live, employeeCode: "E4", name: "Left", departmentId: ops, employmentStatus: "RESIGNED", dateOfLeaving: new Date("2023-01-31"), ...pay(9000, 0) });
    for (const [d, late] of [["2026-03-02", 0], ["2026-03-03", 25], ["2026-03-04", 5]] as const) {
      await add(Attendance, { businessId, employeeId: asha, date: new Date(`${d}T00:00:00Z`), status: "PRESENT", checkIn: "09:30", checkOut: "18:00", workedMinutes: 480, lateMinutes: late, earlyMinutes: 0, overtimeMinutes: 0, source: "MANUAL" });
    }
  });

  it("lists working employees with a grand total of their gross, decimals intact", async () => {
    const r = await run(owner, config({ modules: ["employee", "salary-structure"], columns: [col("emp.code"), col("emp.name"), col("emp.department"), col("emp.monthlyGross")] }));
    expect(r.issues).toEqual([]);
    expect(r.rows.map((x) => x["emp.code"])).toEqual(["E1", "E2", "E3"]);
    expect(r.rows.map((x) => x["emp.monthlyGross"])).toEqual(["28000.00", "20000.50", "10000.00"]);
    expect(r.totals["emp.monthlyGross"]).toBe("58000.50");
    expect(r.total).toBe(3);

    const all = await run(owner, config({ includeExited: true, columns: [col("emp.code")] }));
    expect(all.rows.map((x) => x["emp.code"])).toEqual(["E1", "E2", "E3", "E4"]);
  });

  it("summarises by department and inserts subtotals in the detailed view", async () => {
    const base = { modules: ["employee", "salary-structure"], columns: [col("emp.name"), col("emp.department"), col("emp.monthlyGross")], groupBy: ["emp.department"] };
    const summary = await run(owner, config({ ...base, displayType: "SUMMARY", aggregations: [{ field: "emp.monthlyGross", fn: "sum" }, { field: "emp.monthlyGross", fn: "avg" }] }));
    expect(summary.rows).toEqual([
      { "emp.department": "Operations", "sum:emp.monthlyGross": "10000.00", "avg:emp.monthlyGross": "10000.00" },
      { "emp.department": "Sales", "sum:emp.monthlyGross": "48000.50", "avg:emp.monthlyGross": "24000.25" },
    ]);
    expect(summary.totals["sum:emp.monthlyGross"]).toBe("58000.50");

    const detailed = await run(owner, config(base));
    expect(detailed.rows.filter((x) => x._subtotal).map((x) => [x["emp.name"], x["emp.monthlyGross"]])).toEqual([
      ["Subtotal: Operations (1)", "10000.00"],
      ["Subtotal: Sales (2)", "48000.50"],
    ]);
  });

  it("filters with AND between groups and OR inside one", async () => {
    const r = await run(owner, config({
      columns: [col("emp.code")],
      filters: [
        { match: "ANY", rules: [{ field: "emp.name", op: "contains", value: "sh", value2: "" }, { field: "emp.name", op: "eq", value: "meera", value2: "" }] },
        { match: "ALL", rules: [{ field: "emp.department", op: "neq", value: "Operations", value2: "" }] },
      ],
    }));
    expect(r.rows.map((x) => x["emp.code"])).toEqual(["E1"]);
    expect(r.filterNote).toContain("Employee name");
  });

  it("lists one row per attendance day, filtered on late minutes, with no duplicated employees", async () => {
    const r = await run(owner, config({
      modules: ["employee", "attendance-late"],
      period: { kind: "MONTH", from: "2026-03" },
      columns: [col("emp.code"), col("att.date"), col("att.lateMinutes")],
      filters: [{ match: "ALL", rules: [{ field: "att.lateMinutes", op: "gt", value: "0", value2: "" }] }],
    }));
    expect(r.issues).toEqual([]);
    expect(r.rows.map((x) => [x["emp.code"], x["att.date"], x["att.lateMinutes"]])).toEqual([
      ["E1", "2026-03-03", 25],
      ["E1", "2026-03-04", 5],
    ]);
    expect(r.totals["att.lateMinutes"]).toBe("30");
  });

  it("refuses two record lists in one report", async () => {
    await expect(run(owner, config({
      modules: ["attendance-daily", "leave-application"],
      period: { kind: "MONTH", from: "2026-03" },
      columns: [col("att.date"), col("leave.from")],
    }))).rejects.toThrow();
  });

  it("drops payroll columns for someone without payroll rights and hides payroll modules", async () => {
    const { catalogFor } = await import("@/lib/hr/customReports/engine");
    const cat = await catalogFor(clerk, "EMPLOYEE");
    expect(cat.modules.map((m) => m.key)).toContain("attendance-daily");
    expect(cat.modules.map((m) => m.key)).not.toContain("salary-structure");
    expect(cat.fields["emp.monthlyGross"]).toBeUndefined();

    const r = await run(clerk, config({ modules: ["employee", "salary-structure"], columns: [col("emp.code"), col("emp.monthlyGross")] }));
    expect(r.columns.map((c) => c.key)).toEqual(["emp.code"]);
    expect(r.issues.some((i) => i.level === "warning")).toBe(true);
  });

  it("builds contractor reports: workers under each contractor, and monthly wage rows", async () => {
    const { Contractor, ContractWorker } = await import("@/models/contractLabour");
    const live = { businessId, deletedAt: null, status: "ACTIVE" };
    const c1 = (await Contractor.collection.insertOne({ ...live, contractorCode: "C1", name: "Build Co", contractStatus: "ACTIVE" })).insertedId;
    await ContractWorker.collection.insertOne({ ...live, workerCode: "W1", name: "Ramesh", contractorIds: [c1] });
    await ContractWorker.collection.insertOne({ ...live, workerCode: "W2", name: "Suresh", contractorIds: [c1] });

    const { catalogFor } = await import("@/lib/hr/customReports/engine");
    const cat = await catalogFor(owner, "CONTRACTOR");
    expect(cat.modules.map((m) => m.key)).toEqual(expect.arrayContaining(["contractor", "worker", "attendance", "wages"]));

    const list = await run(owner, config({ category: "CONTRACTOR", modules: ["contractor", "worker"], columns: [col("c.code"), col("w.code"), col("w.name")] }));
    expect(list.issues).toEqual([]);
    expect(list.rows.map((x) => [x["c.code"], x["w.code"]])).toEqual([["C1", "W1"], ["C1", "W2"]]);

    // No attendance in March: no wage rows, and no error.
    const wages = await run(owner, config({ category: "CONTRACTOR", modules: ["contractor", "wages"], period: { kind: "MONTH", from: "2026-03" }, columns: [col("c.code"), col("w.code"), col("lm.wages")] }));
    expect(wages.issues).toEqual([]);
    expect(wages.rows).toEqual([]);
  });

  it("saves, lists, duplicates and deletes reports, keeping private ones private", async () => {
    const svc = await import("@/lib/hr/customReports/service");
    const saved = await svc.createReport(clerk, config({ name: "Late comers", modules: ["employee"], columns: [col("emp.code")] }));
    await expect(svc.createReport(clerk, config({ name: "late comers", columns: [col("emp.code")] }))).rejects.toThrow();

    const mine = await svc.listReports(clerk, { q: "", sort: "updated" } as never);
    expect(mine.map((x) => x.name)).toEqual(["Late comers"]);

    const other = { ...clerk, userId: new Types.ObjectId() } as AuthContext;
    expect(await svc.listReports(other, { q: "", sort: "updated" } as never)).toEqual([]);

    const copy = await svc.duplicateReport(clerk, String(saved.id));
    expect(copy.name).toBe("Late comers (copy)");

    const out = await svc.runSaved(clerk, String(saved.id), 1, 50);
    expect(out.rows.map((x) => x["emp.code"])).toEqual(["E1", "E2", "E3"]);

    await svc.deleteReport(clerk, String(copy.id));
    expect((await svc.listReports(clerk, { q: "", sort: "updated" } as never)).map((x) => x.name)).toEqual(["Late comers"]);
  });
});
