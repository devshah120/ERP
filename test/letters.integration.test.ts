import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import mongoose, { Types } from "mongoose";
import type { AuthContext } from "@/lib/auth/context";

/** These flows run without approval schemes, so nothing is held for approval; narrows the module's result type. */
function applied<T>(r: T): Exclude<T, { pendingApproval: true }> {
  if (r && typeof r === "object" && (r as { pendingApproval?: unknown }).pendingApproval === true) throw new Error("Unexpectedly held for approval");
  return r as Exclude<T, { pendingApproval: true }>;
}

process.env.JWT_ACCESS_SECRET = "test-access-secret-0123456789-0123456789-0123456789";
process.env.JWT_REFRESH_SECRET = "test-refresh-secret-0123456789-0123456789-0123456789";

let replSet: MongoMemoryReplSet;

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 }, instanceOpts: [{ launchTimeout: 60_000 }] });
  process.env.MONGODB_URI = replSet.getUri("letters-test");
  await mongoose.connect(process.env.MONGODB_URI);
}, 120_000);

afterAll(async () => {
  await mongoose.disconnect();
  await replSet.stop();
});

/** Letter templates, Letter Generation and Issued Letters, end to end. */
describe("HR letters", () => {
  const businessId = new Types.ObjectId();
  const ctx = { userId: new Types.ObjectId(), businessId, roleId: new Types.ObjectId(), permissions: ["*"], branchIds: [], warehouseIds: [], products: ["HRMS"] } as unknown as AuthContext;
  const ids: Record<string, string> = {};
  const money = (v: string) => Types.Decimal128.fromString(v);

  beforeAll(async () => {
    await import("@/models");
    const { Business } = await import("@/models/Business");
    const { Employee, HrDepartment, Designation, EmploymentChange } = await import("@/models/hr");
    await Business.collection.insertOne({ _id: businessId, legalName: "Demo Engineering Industries Pvt. Ltd.", tradeName: "Demo Engineering", address: "Plot 4, GIDC", city: "Vadodara", state: "Gujarat", logoUrl: "/api/business/logo?v=1" });
    const dept = await HrDepartment.create({ businessId, code: "PRD", name: "Production" });
    const [eng, sr] = await Designation.create([
      { businessId, code: "ENG", name: "Engineer" },
      { businessId, code: "SENG", name: "Senior Engineer" },
    ]);
    const base = { businessId, deletedAt: null, status: "ACTIVE", departmentId: dept._id, employmentType: "FULL_TIME", hra: money("0"), conveyance: money("0"), specialAllowance: money("0"), otherAllowance: money("0"), extraHeads: [] };
    const emps = await Employee.collection.insertMany([
      { ...base, employeeCode: "EMP-1", name: "Asha Verma", gender: "FEMALE", designationId: sr._id, employmentStatus: "CONFIRMED", dateOfJoining: new Date("2024-04-01"), probationEndDate: new Date("2024-10-01"), basic: money("30000") },
      { ...base, employeeCode: "EMP-2", name: "Ravi Shah", gender: "MALE", designationId: eng._id, employmentStatus: "PROBATION", dateOfJoining: new Date("2026-06-15"), basic: money("20000") },
      { ...base, employeeCode: "EMP-3", name: "Old Timer", gender: "MALE", designationId: eng._id, employmentStatus: "RESIGNED", dateOfJoining: new Date("2020-01-01"), dateOfExit: new Date("2026-11-30"), basic: money("25000") },
    ]);
    ids.asha = String(emps.insertedIds[0]);
    ids.ravi = String(emps.insertedIds[1]);
    ids.old = String(emps.insertedIds[2]);
    // Asha: joined at 25,000 as Engineer, promoted and raised to 30,000 from 1 Oct 2026.
    const values = (basic: string, designationId: Types.ObjectId) => ({ departmentId: dept._id, designationId, basic: money(basic), hra: money("0"), conveyance: money("0"), specialAllowance: money("0"), otherAllowance: money("0"), extraHeads: [] });
    await EmploymentChange.collection.insertMany([
      { businessId, employeeId: emps.insertedIds[0], effectiveDate: new Date("2024-04-01"), changeType: "JOINED", source: "BASELINE", values: values("25000", eng._id), changedFields: [], applied: true, createdAt: new Date("2024-04-01") },
      { businessId, employeeId: emps.insertedIds[0], effectiveDate: new Date("2026-10-01"), changeType: "SALARY_REVISION", source: "HISTORY", values: values("30000", sr._id), changedFields: ["basic", "designationId"], applied: true, createdAt: new Date("2026-09-20") },
    ]);
  });

  it("saves a template with its HTML cleaned, and refuses an empty one", async () => {
    const { getResource } = await import("@/lib/resources/registry");
    const { createResourceRecord } = await import("@/lib/resources/handlers");
    const def = getResource("hr-letter-templates")!;
    expect(def.permissions.view).toBe("hr-letter-templates.view");

    const res = await createResourceRecord(def, ctx, {
      code: "inc-01",
      name: "Increment letter",
      letterType: "INCREMENT",
      status: "ACTIVE",
      body: '<p onclick="steal()">Dear {{Initial}} {{EmployeeName}},</p><script>alert(1)</script><p>Your gross goes from {{PreviousGross}} to {{RevisedGross}} ({{IncrementPercent}}) from {{RevisionDate}}. You were {{PreviousDesignation}}, now {{Designation}}.</p>{{SalaryTable}}<p>{{CompanyLogo50}} {{LetterNo}} / {{LetterDate}}</p>',
    });
    const doc = (res as { doc: Record<string, unknown> }).doc;
    expect(doc.code).toBe("INC-01");
    expect(doc.body).not.toContain("script");
    expect(doc.body).not.toContain("onclick");
    ids.increment = String(doc.id);

    await expect(createResourceRecord(def, ctx, { code: "EMPTY", name: "Empty", letterType: "OTHER", body: "<p><br></p>" })).rejects.toThrow(/empty/);

    const appt = await createResourceRecord(def, ctx, { code: "APPT", name: "Appointment", letterType: "APPOINTMENT", body: "<p>{{EmployeeName}} joins on {{JoiningDate}}.</p>" });
    ids.appointment = String((appt as { doc: Record<string, unknown> }).doc.id);
    const rel = await createResourceRecord(def, ctx, { code: "REL", name: "Relieving", letterType: "RELIEVING", body: "<p>{{EmployeeName}} served {{ServicePeriod}}, relieved on {{ExitDate}}.</p>" });
    ids.relieving = String((rel as { doc: Record<string, unknown> }).doc.id);
  });

  it("offers the people the kind of letter is for, filtered on its own date", async () => {
    const { letterCandidates, letterCandidatesSchema } = await import("@/lib/hr/letters");
    const list = async (p: Record<string, string>) => letterCandidates(ctx, letterCandidatesSchema.parse(p));

    const appt = await list({ templateId: ids.appointment });
    expect(appt.items.map((i) => i.code)).toEqual(["EMP-1", "EMP-2"]); // working people only
    const joinedThisYear = await list({ templateId: ids.appointment, fromDate: "2026-01-01", toDate: "2026-12-31" });
    expect(joinedThisYear.items.map((i) => i.code)).toEqual(["EMP-2"]);

    const relieving = await list({ templateId: ids.relieving });
    expect(relieving.items.map((i) => i.code)).toEqual(["EMP-3"]); // leaving people only

    const raised = await list({ templateId: ids.increment, fromDate: "2026-10-01", toDate: "2026-10-31" });
    expect(raised.template.dateBasis).toBe("REVISION");
    expect(raised.items.map((i) => i.code)).toEqual(["EMP-1"]);
    expect(new Date(raised.items[0].basisDate!).toISOString().slice(0, 10)).toBe("2026-10-01");
  });

  it("previews an increment letter with the change it is about", async () => {
    const { previewLetter } = await import("@/lib/hr/letters");
    const p = await previewLetter(ctx, { templateId: ids.increment, employeeId: ids.asha, letterDate: "2026-10-05", fromDate: "2026-10-01", toDate: "2026-10-31" });
    expect(p.html).toContain("Dear Ms. Asha Verma,");
    expect(p.html).toContain("from 25,000.00 to 30,000.00 (20%) from 01 Oct 2026");
    expect(p.html).toContain("You were Engineer, now Senior Engineer.");
    expect(p.html).toContain("Gross salary");
    expect(p.html).toContain('<img src="/api/business/logo?v=1"');
    expect(p.html).toContain("(numbered on save)");
    expect(p.headerUrl).toBeNull();
  });

  it("refuses an employee the letter is not for", async () => {
    const { issueLetters } = await import("@/lib/hr/letters");
    await expect(issueLetters(ctx, { templateId: ids.relieving, employeeIds: [ids.asha], letterDate: "2026-12-01" })).rejects.toMatchObject({ code: "EMPLOYEE_NOT_ELIGIBLE" });
  });

  it("issues numbered letters that reprint as issued, and cancels one", async () => {
    const { issueLetters, lettersForPrint, listIssuedLetters, issuedListSchema, cancelIssuedLetter, letterCandidates, letterCandidatesSchema } = await import("@/lib/hr/letters");
    const { LetterTemplate } = await import("@/models/letters");
    const res = applied(await issueLetters(ctx, { templateId: ids.appointment, employeeIds: [ids.ravi, ids.asha], letterDate: "2026-12-01" }));
    expect(res.issued).toBe(2);
    expect(res.letterNos).toEqual(["LTR-000001", "LTR-000002"]); // numbered in name order: Asha, then Ravi

    const again = applied(await issueLetters(ctx, { templateId: ids.relieving, employeeIds: [ids.old], letterDate: "2026-12-01" }));
    expect(again.letterNos).toEqual(["LTR-000003"]);

    // The template changes; the issued letter doesn't.
    await LetterTemplate.updateOne({ _id: ids.appointment }, { body: "<p>Changed</p>" });
    const printed = await lettersForPrint(ctx, [res.ids[1], res.ids[0]]);
    expect(printed.items.map((l) => l.employeeName)).toEqual(["Ravi Shah", "Asha Verma"]);
    expect(printed.items[0].html).toBe("<p>Ravi Shah joins on 15 Jun 2026.</p>");

    const rel = await lettersForPrint(ctx, again.ids);
    expect(rel.items[0].html).toContain("served 6 years 10 months, relieved on 30 Nov 2026");

    const candidates = await letterCandidates(ctx, letterCandidatesSchema.parse({ templateId: ids.appointment }));
    expect(candidates.items.find((i) => i.code === "EMP-2")?.issued?.letterNo).toBe("LTR-000002");

    await cancelIssuedLetter(ctx, res.ids[0], { reason: "Wrong date" });
    await expect(cancelIssuedLetter(ctx, res.ids[0], { reason: "Again" })).rejects.toMatchObject({ code: "ALREADY_CANCELLED" });
    const issued = await listIssuedLetters(ctx, issuedListSchema.parse({ status: "ISSUED" }));
    expect(issued.items.map((l) => l.letterNo).sort()).toEqual(["LTR-000002", "LTR-000003"]);
    const all = await listIssuedLetters(ctx, issuedListSchema.parse({ query: "asha" }));
    expect(all.items).toHaveLength(1);
    expect(all.items[0].status).toBe("CANCELLED");
  });

  it("refuses an inactive template", async () => {
    const { LetterTemplate } = await import("@/models/letters");
    const { issueLetters } = await import("@/lib/hr/letters");
    await LetterTemplate.updateOne({ _id: ids.appointment }, { status: "INACTIVE" });
    await expect(issueLetters(ctx, { templateId: ids.appointment, employeeIds: [ids.ravi], letterDate: "2026-12-01" })).rejects.toMatchObject({ code: "TEMPLATE_INACTIVE" });
  });
});
