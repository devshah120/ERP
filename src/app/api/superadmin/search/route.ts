import { NextRequest } from "next/server";
import { Types } from "mongoose";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { ok } from "@/lib/http/response";
import { requirePlatform, ctxCan } from "@/lib/platform/auth";
import { escapeRegex } from "@/lib/platform/query";
import { Business } from "@/models/Business";
import { User } from "@/models/User";
import { PlatformAdmin, PlatformAuditLog } from "@/models/platform";
import "@/models";

/**
 * The command palette's search. Each group is searched only when the
 * administrator may open it, so results never show what the role can't see.
 */
export const GET = withApiHandler(async (req: NextRequest) => {
  const ctx = await requirePlatform(req);
  const q = (new URL(req.url).searchParams.get("q") ?? "").trim().slice(0, 80);
  if (q.length < 2) return ok({ organizations: [], administrators: [], audit: [] });
  const rx = { $regex: escapeRegex(q), $options: "i" };
  const isId = Types.ObjectId.isValid(q) && q.length === 24;

  const orgs = ctxCan(ctx, "orgs.view")
    ? (async () => {
        const owners = await User.find({ $or: [{ name: rx }, { email: rx }] }, { businessId: 1 }).limit(20).lean();
        const ownerIds = [...new Set(owners.map((o) => String(o.businessId)))].map((id) => new Types.ObjectId(id));
        const rows = await Business.find(
          isId ? { _id: new Types.ObjectId(q) } : { $or: [{ legalName: rx }, { tradeName: rx }, { email: rx }, { domain: rx }, { gstin: rx }, { _id: { $in: ownerIds } }] },
          { legalName: 1, tradeName: 1, email: 1, status: 1, plan: 1 }
        )
          .limit(8)
          .lean();
        return rows.map((b) => ({ id: b._id.toString(), title: b.legalName, subtitle: `${b.email} · ${b.plan ?? ""}`, status: b.status }));
      })()
    : Promise.resolve([]);

  const admins = ctxCan(ctx, "admins.view")
    ? PlatformAdmin.find({ $or: [{ name: rx }, { email: rx }] }, { name: 1, email: 1, roleKey: 1 })
        .limit(5)
        .lean()
        .then((rows) => rows.map((a) => ({ id: a._id.toString(), title: a.name, subtitle: `${a.email} · ${a.roleKey}` })))
    : Promise.resolve([]);

  const audit = ctxCan(ctx, "audit.view")
    ? PlatformAuditLog.find(isId ? { $or: [{ _id: new Types.ObjectId(q) }, { targetId: q }] } : { $or: [{ action: rx }, { targetLabel: rx }, { actorEmail: rx }] }, { action: 1, targetLabel: 1, actorEmail: 1, createdAt: 1 })
        .sort({ createdAt: -1 })
        .limit(5)
        .lean()
        .then((rows) => rows.map((e) => ({ id: e._id.toString(), title: e.action, subtitle: `${e.targetLabel ?? ""} · ${e.actorEmail}`, createdAt: e.createdAt })))
    : Promise.resolve([]);

  const [organizations, administrators, auditRows] = await Promise.all([orgs, admins, audit]);
  return ok({ organizations, administrators, audit: auditRows });
});
