import { Types } from "mongoose";
import { AppError } from "@/lib/errors/AppError";
import { LabourPayrollRun } from "@/models/contractLabour";
import { monthLabel, type AnyDoc } from "./common";

/*
 * Once a contractor's wages for a month are approved (or paid), what they were
 * worked out from is frozen: that contractor's attendance in the month and the
 * incentive paid with it. Cancelling the labour payroll opens it again.
 */

export interface LabourLock {
  runNumber: string;
  contractor: string;
  status: string;
}

export const labourLockKey = (contractorId: unknown, year: number, month: number) => `${contractorId}:${year}-${month}`;

/** The approved and paid labour payrolls of these months, by contractor and month. */
export async function labourLocks(businessId: Types.ObjectId, months: { year: number; month: number }[]): Promise<Map<string, LabourLock>> {
  const unique = [...new Map(months.map((m) => [`${m.year}-${m.month}`, { year: m.year, month: m.month }])).values()];
  if (unique.length === 0) return new Map();
  const runs = await LabourPayrollRun.find(
    { businessId, status: { $in: ["APPROVED", "PAID"] }, $or: unique },
    { runNumber: 1, status: 1, year: 1, month: 1, contractorId: 1, "contractor.name": 1 }
  ).lean<AnyDoc[]>();
  return new Map(
    runs.map((r) => [labourLockKey(r.contractorId, r.year, r.month), { runNumber: r.runNumber, contractor: r.contractor?.name ?? "This contractor", status: r.status }])
  );
}

const monthOf = (d: Date) => ({ year: d.getUTCFullYear(), month: d.getUTCMonth() + 1 });

/** Refuses attendance changes on days whose contractor's wages are approved: pass both the contractor a day leaves and the one it goes to. */
export async function assertLabourDaysOpen(businessId: Types.ObjectId, days: { contractorId: unknown; date: Date }[]): Promise<void> {
  const locks = await labourLocks(businessId, days.map((x) => monthOf(x.date)));
  for (const x of days) {
    const { year, month } = monthOf(x.date);
    const lock = locks.get(labourLockKey(x.contractorId, year, month));
    if (lock) {
      throw AppError.badRequest(
        `${lock.contractor}'s wages for ${monthLabel(month, year)} are already ${lock.status.toLowerCase()} (${lock.runNumber}), so that attendance is locked.${lock.status === "APPROVED" ? " Cancel that labour payroll first to change it." : ""}`,
        "PAYROLL_LOCKED"
      );
    }
  }
}
