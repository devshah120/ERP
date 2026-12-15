import type { Types } from "mongoose";
import { PlatformAuditLog } from "@/models/platform";
import type { PlatformCtx } from "./auth";

export interface PlatformAuditInput {
  action: string;
  targetType: string;
  targetId?: string | Types.ObjectId | null;
  targetLabel?: string | null;
  businessId?: Types.ObjectId | string | null;
  before?: unknown;
  after?: unknown;
  success?: boolean;
  message?: string;
}

/**
 * Appends to the administrative log. Awaited (not fire-and-forget): an
 * action whose record can't be written is reported as failed by the caller's
 * error handling instead of happening unrecorded.
 */
export async function recordPlatformAudit(
  ctx: Pick<PlatformCtx, "adminId" | "email" | "roleKey" | "ip" | "userAgent"> | null,
  input: PlatformAuditInput
): Promise<void> {
  await PlatformAuditLog.create({
    actorId: ctx?.adminId ?? null,
    actorEmail: ctx?.email ?? "system",
    actorRole: ctx?.roleKey ?? "",
    action: input.action,
    targetType: input.targetType,
    targetId: input.targetId ? String(input.targetId) : null,
    targetLabel: input.targetLabel ?? null,
    businessId: input.businessId ?? null,
    before: input.before,
    after: input.after,
    ip: ctx?.ip,
    userAgent: ctx?.userAgent,
    success: input.success ?? true,
    message: input.message,
  });
}

/** Only the keys whose values differ, for compact before / after records. */
export function diffFields(before: Record<string, unknown>, after: Record<string, unknown>) {
  const b: Record<string, unknown> = {};
  const a: Record<string, unknown> = {};
  for (const k of Object.keys(after)) {
    const x = before[k];
    const y = after[k];
    if (JSON.stringify(x ?? null) !== JSON.stringify(y ?? null)) {
      b[k] = x ?? null;
      a[k] = y ?? null;
    }
  }
  return { before: b, after: a, changed: Object.keys(a) };
}
