import { NextRequest } from "next/server";
import { Types } from "mongoose";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { AppError } from "@/lib/errors/AppError";
import { requirePlatform, ctxCan, revokeSession, logSecurityEvent } from "@/lib/platform/auth";
import { recordPlatformAudit } from "@/lib/platform/audit";
import { PlatformSession, PlatformAdmin } from "@/models/platform";

/** Ends one session: your own, or anyone's with security.manage (never the owner's unless you are the owner). */
export const DELETE = withApiHandler(async (req: NextRequest, { params }) => {
  const ctx = await requirePlatform(req, undefined, { allowPending: true });
  const { id } = await params;
  if (!Types.ObjectId.isValid(id)) throw AppError.notFound("Session not found");
  const session = await PlatformSession.findById(id).lean();
  if (!session || session.revokedAt) throw AppError.notFound("Session not found");

  const own = session.adminId.equals(ctx.adminId);
  if (!own) {
    if (!ctxCan(ctx, "security.manage")) throw AppError.forbidden("Your console role doesn't allow this.", "SA_FORBIDDEN");
    const target = await PlatformAdmin.findById(session.adminId, { isOwner: 1, email: 1 }).lean();
    if (target?.isOwner && !ctx.isOwner) throw AppError.forbidden("Only the Platform Owner can end the owner's sessions.", "SA_OWNER_PROTECTED");
  }
  if (session._id.equals(ctx.sessionId)) throw AppError.badRequest("Use Sign out to end the session you're using.", "SA_CURRENT_SESSION");

  await revokeSession(session._id, own ? "ENDED_BY_SELF" : "FORCED_LOGOUT");
  const target = await PlatformAdmin.findById(session.adminId, { email: 1 }).lean();
  await logSecurityEvent("SESSION_REVOKED", { adminId: session.adminId, email: target?.email ?? "", meta: ctx, reason: `Ended by ${ctx.email}` });
  await recordPlatformAudit(ctx, { action: "session.revoked", targetType: "PlatformSession", targetId: session._id, targetLabel: target?.email ?? null });
  return ok(null, "Session ended");
});
