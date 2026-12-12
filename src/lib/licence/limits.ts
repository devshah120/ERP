import { Types } from "mongoose";
import { AppError } from "@/lib/errors/AppError";
import { effectiveLicence, type LicenceLimits } from "@/lib/licence/service";
import { Contractor, ContractWorker } from "@/models/contractLabour";
import { Employee, WORKING_STATUSES } from "@/models/hr";

/**
 * The three seat limits of a licence. Employees, contractors and contract
 * workers are separate entities, so each has its own limit (null = no limit).
 * Only active records count: exited, inactive and deleted ones free their seat.
 */
export type LimitKind = keyof LicenceLimits;

const KINDS: Record<LimitKind, { noun: string; code: string }> = {
  employees: { noun: "active employee", code: "EMPLOYEE_LIMIT_REACHED" },
  contractors: { noun: "active contractor", code: "CONTRACTOR_LIMIT_REACHED" },
  contractWorkers: { noun: "active contract worker", code: "CONTRACT_WORKER_LIMIT_REACHED" },
};

export const LIMIT_LABELS: Record<LimitKind, string> = { employees: "Employees", contractors: "Contractors", contractWorkers: "Contract workers" };

export type Usage = Record<LimitKind, number>;

/** How many seats of each kind are in use. */
export async function usageFor(businessId: Types.ObjectId): Promise<Usage> {
  const live = { businessId, deletedAt: null };
  const [employees, contractors, contractWorkers] = await Promise.all([
    Employee.countDocuments({ ...live, employmentStatus: { $in: WORKING_STATUSES } }),
    Contractor.countDocuments({ ...live, status: "ACTIVE" }),
    ContractWorker.countDocuments({ ...live, status: "ACTIVE" }),
  ]);
  return { employees, contractors, contractWorkers };
}

async function countOf(businessId: Types.ObjectId, kind: LimitKind): Promise<number> {
  const live = { businessId, deletedAt: null };
  if (kind === "employees") return Employee.countDocuments({ ...live, employmentStatus: { $in: WORKING_STATUSES } });
  if (kind === "contractors") return Contractor.countDocuments({ ...live, status: "ACTIVE" });
  return ContractWorker.countDocuments({ ...live, status: "ACTIVE" });
}

/** Refuses adding `adding` more records of a kind when that would pass the licence's limit. */
export async function assertWithinLimit(businessId: Types.ObjectId, kind: LimitKind, adding: number): Promise<void> {
  const limit = (await effectiveLicence(businessId)).limits[kind];
  if (limit === null || limit === undefined) return;
  const current = await countOf(businessId, kind);
  if (current + adding > limit) {
    const { noun, code } = KINDS[kind];
    throw AppError.forbidden(`Your licence allows ${limit} ${noun}${limit === 1 ? "" : "s"} and you have ${current}. Contact your provider to raise the limit.`, code);
  }
}
