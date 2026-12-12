import { Types } from "mongoose";
import { PlatformAuditLog } from "@/models/platform";
import { dateFilter, escapeRegex } from "./query";

/** The administrative log's filters, shared by the list and the CSV export. */
export function auditFilter(sp: URLSearchParams): Record<string, unknown> {
  const filter: Record<string, unknown> = {};
  const q = sp.get("q")?.trim();
  if (q) {
    const rx = { $regex: escapeRegex(q), $options: "i" };
    filter.$or = [{ actorEmail: rx }, { action: rx }, { targetLabel: rx }, { targetId: q }, { message: rx }];
  }
  const action = sp.get("action")?.trim();
  if (action) filter.action = action.endsWith(".") ? { $regex: `^${escapeRegex(action)}` } : action;
  const actorId = sp.get("actorId");
  if (actorId && Types.ObjectId.isValid(actorId)) filter.actorId = new Types.ObjectId(actorId);
  const businessId = sp.get("businessId");
  if (businessId && Types.ObjectId.isValid(businessId)) filter.businessId = new Types.ObjectId(businessId);
  const success = sp.get("success");
  if (success === "1" || success === "0") filter.success = success === "1";
  const created = dateFilter(sp.get("from"), sp.get("to"));
  if (created) filter.createdAt = created;
  return filter;
}

export function auditView(e: {
  _id: Types.ObjectId;
  actorId?: Types.ObjectId | null;
  actorEmail: string;
  actorRole: string;
  action: string;
  targetType: string;
  targetId?: string | null;
  targetLabel?: string | null;
  businessId?: Types.ObjectId | null;
  before?: unknown;
  after?: unknown;
  ip?: string;
  userAgent?: string;
  success: boolean;
  message?: string;
  createdAt: Date;
}) {
  return {
    id: e._id.toString(),
    actorId: e.actorId?.toString() ?? null,
    actorEmail: e.actorEmail,
    actorRole: e.actorRole,
    action: e.action,
    targetType: e.targetType,
    targetId: e.targetId ?? null,
    targetLabel: e.targetLabel ?? null,
    businessId: e.businessId?.toString() ?? null,
    before: e.before ?? null,
    after: e.after ?? null,
    ip: e.ip ?? null,
    userAgent: e.userAgent ?? null,
    success: e.success,
    message: e.message ?? null,
    createdAt: e.createdAt,
  };
}

export async function distinctAuditActions(): Promise<string[]> {
  return (await PlatformAuditLog.distinct("action")).sort();
}
