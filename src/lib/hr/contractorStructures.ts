import { Types } from "mongoose";
import { z } from "zod";
import { AppError } from "@/lib/errors/AppError";
import { recordAudit } from "@/lib/services/auditService";
import { SalaryStructure } from "@/models/hr";
import { Contractor } from "@/models/contractLabour";
import type { AuthContext } from "@/lib/auth/context";
import { holdForApproval, approvalFingerprint } from "@/lib/approvals/service";
import { CALC_TYPE_LABELS, structureProblems, type StructureCalcType, type StructureLine } from "./salaryStructureMath";
import { headNames, loadSalaryHeads } from "./salaryHeads";
import { loadBuiltInHeads } from "./payrollSettings";
import type { ApprovedRun } from "./attendance";
import { escapeRegex, objectId, pageQuery, type AnyDoc } from "./common";

/*
 * Assign Salary Structure to Contractors: puts labour contractors on a salary
 * structure in bulk (the same field as on the contractor's form). Labour
 * payroll then splits each worker's day wages into the structure's heads on
 * the wage sheet; drafts made before the change show as out of date.
 */

export const contractorStructureListSchema = z.object({
  query: z.string().trim().max(100).optional(),
  /** A structure id, "none" (wages not split) or blank (everyone). */
  structure: z.string().trim().regex(/^([a-f\d]{24}|none)?$/i).optional(),
  ...pageQuery,
});

export const contractorStructureAssignSchema = z.object({
  ids: z.array(objectId).min(1, "Choose at least one contractor").max(1000),
  /** null = wages not split. */
  salaryStructureId: objectId.nullable(),
});

const baseFilter = (ctx: AuthContext) => ({ businessId: ctx.businessId, deletedAt: null, contractStatus: { $ne: "ENDED" } });

/** "Basic 50% of gross · HRA balance" for the structure chips. */
function describeLines(lines: StructureLine[], names: Map<string, string>): string {
  return lines
    .map((l) => {
      const head = names.get(l.component) ?? l.component;
      if (l.calcType === "BALANCE") return `${head} balance`;
      if (l.calcType === "FIXED") return `${head} ₹${l.value}`;
      return `${head} ${l.value}${CALC_TYPE_LABELS[l.calcType as StructureCalcType]}`;
    })
    .join(" · ");
}

/** Contractors with the structure each is on, and the structures to choose from with their headcount. */
export async function contractorStructures(ctx: AuthContext, params: z.infer<typeof contractorStructureListSchema>) {
  const base = baseFilter(ctx);
  const filter: Record<string, unknown> = { ...base };
  if (params.structure === "none") filter.salaryStructureId = null;
  else if (params.structure) filter.salaryStructureId = new Types.ObjectId(params.structure);
  if (params.query) {
    const rx = { $regex: escapeRegex(params.query), $options: "i" };
    filter.$or = [{ name: rx }, { contractorCode: rx }, { firmName: rx }, { workLocation: rx }];
  }

  const [rows, total, structures, counts, builtIn, added] = await Promise.all([
    Contractor.find(filter, { contractorCode: 1, name: 1, firmName: 1, workLocation: 1, defaultDailyWage: 1, salaryStructureId: 1 })
      .sort({ name: 1 })
      .skip((params.page - 1) * params.pageSize)
      .limit(params.pageSize)
      .lean<AnyDoc[]>(),
    Contractor.countDocuments(filter),
    SalaryStructure.find({ businessId: ctx.businessId, deletedAt: null }).sort({ name: 1 }).lean<AnyDoc[]>(),
    Contractor.aggregate([{ $match: base }, { $group: { _id: "$salaryStructureId", n: { $sum: 1 } } }]),
    loadBuiltInHeads(ctx.businessId),
    loadSalaryHeads(ctx.businessId),
  ]);
  const names = headNames(added);
  for (const [code, rule] of Object.entries(builtIn)) names.set(code, rule.label);
  const headcount = new Map((counts as AnyDoc[]).map((c) => [c._id ? String(c._id) : "none", c.n as number]));

  return {
    items: rows.map((r) => ({
      id: String(r._id),
      code: (r.contractorCode ?? "") as string,
      name: r.name as string,
      firm: (r.firmName ?? "") as string,
      location: (r.workLocation ?? "") as string,
      dailyWage: r.defaultDailyWage ? String(r.defaultDailyWage) : "0",
      salaryStructureId: r.salaryStructureId ? String(r.salaryStructureId) : null,
    })),
    total,
    structures: structures.map((s) => ({
      id: String(s._id),
      code: s.code as string,
      name: s.name as string,
      active: s.status === "ACTIVE",
      lines: describeLines((s.lines ?? []) as StructureLine[], names),
      count: headcount.get(String(s._id)) ?? 0,
    })),
    withoutStructure: headcount.get("none") ?? 0,
  };
}

/** Puts the chosen contractors on a salary structure (or off one with null). */
export async function assignContractorStructure(ctx: AuthContext, input: z.infer<typeof contractorStructureAssignSchema>, opts: ApprovedRun = {}) {
  const ids = [...new Set(input.ids)].map((id) => new Types.ObjectId(id));
  let structure: AnyDoc = null;
  if (input.salaryStructureId) {
    structure = await SalaryStructure.findOne({ _id: input.salaryStructureId, businessId: ctx.businessId, deletedAt: null }, { name: 1, status: 1, lines: 1 }).lean<AnyDoc>();
    if (!structure) throw AppError.badRequest("That salary structure was not found; reload the page", "STRUCTURE_NOT_FOUND");
    if (structure.status !== "ACTIVE") throw AppError.badRequest(`The salary structure "${structure.name}" is inactive`, "STRUCTURE_INACTIVE");
    const problems = structureProblems((structure.lines ?? []) as StructureLine[]);
    if (problems.length > 0) throw AppError.badRequest(`"${structure.name}" can't split wages yet: ${problems[0][1]}`, "STRUCTURE_INVALID");
  }
  const found = await Contractor.find({ businessId: ctx.businessId, _id: { $in: ids }, deletedAt: null }, { name: 1, contractorCode: 1 }).lean<AnyDoc[]>();
  if (found.length !== ids.length) throw AppError.badRequest("Some of these contractors were not found; reload the page", "NOT_FOUND");
  const target = structure ? `the "${structure.name}" salary structure` : "no salary structure (wages not split)";

  if (!opts.approved) {
    const who = found
      .slice(0, 10)
      .map((c) => `${c.contractorCode ?? ""} ${c.name}`.trim())
      .join(", ") + (found.length > 10 ? ` and ${found.length - 10} more` : "");
    const held = await holdForApproval(ctx, {
      document: "hr-contractor-salary-structure",
      targetKey: `contractor-structure:${approvalFingerprint(ids.map(String).sort())}`,
      summary: `Put ${ids.length} contractor(s) on ${target}`,
      details: [
        { label: "Salary structure", value: structure ? structure.name : "None (wages not split)" },
        { label: "Contractors", value: String(ids.length) },
        { label: "Who", value: who },
      ],
      payload: input,
    });
    if (held) return held;
  }

  const res = await Contractor.updateMany(
    { businessId: ctx.businessId, _id: { $in: ids }, deletedAt: null },
    { salaryStructureId: structure ? structure._id : null, updatedBy: ctx.userId }
  );
  await recordAudit({
    businessId: ctx.businessId,
    userId: ctx.userId,
    action: "UPDATE",
    module: "hr.contractors",
    documentType: "Contractor",
    newValue: { salaryStructure: structure ? structure.name : "None", contractors: ids.length },
    reason: "Salary structure assigned",
  });
  return { updated: res.modifiedCount, structure: structure ? (structure.name as string) : null };
}
