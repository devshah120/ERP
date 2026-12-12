/**
 * The executive dashboard, from the database only. Revenue figures join in
 * Phase 2, when subscriptions carry prices; until then they are absent, not zero.
 */
import { Business } from "@/models/Business";
import { User } from "@/models/User";
import { LoginHistory } from "@/models/LoginHistory";
import { Employee, WORKING_STATUSES } from "@/models/hr";
import { PlatformAuditLog, PlatformLoginEvent } from "@/models/platform";
import { orgCounts, decorateOrgs, erpFilter, EXPIRING_WITHIN_DAYS } from "./orgs";
import { auditView } from "./auditQuery";
import { dayStart, dayEnd } from "./query";

const DAY = 24 * 60 * 60 * 1000;
export const RANGES = ["today", "7d", "30d", "90d", "year", "custom"] as const;
export type RangeKey = (typeof RANGES)[number];

export function resolveRange(key: string | null, from: string | null, to: string | null): { key: RangeKey; start: Date; end: Date } {
  const now = new Date();
  const todayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  switch (key) {
    case "today":
      return { key, start: todayStart, end: now };
    case "7d":
      return { key, start: new Date(todayStart.getTime() - 6 * DAY), end: now };
    case "90d":
      return { key, start: new Date(todayStart.getTime() - 89 * DAY), end: now };
    case "year":
      return { key, start: new Date(Date.UTC(now.getUTCFullYear(), 0, 1)), end: now };
    case "custom": {
      const s = dayStart(from);
      const e = dayEnd(to);
      if (s && e && s <= e) return { key, start: s, end: e };
      break;
    }
  }
  return { key: "30d", start: new Date(todayStart.getTime() - 29 * DAY), end: now };
}

function buckets(start: Date, end: Date) {
  const span = end.getTime() - start.getTime();
  const monthly = span > 92 * DAY;
  const out: { key: string; label: string }[] = [];
  if (monthly) {
    const d = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), 1));
    while (d <= end) {
      out.push({ key: d.toISOString().slice(0, 7), label: d.toLocaleDateString("en-GB", { month: "short", year: "2-digit", timeZone: "UTC" }) });
      d.setUTCMonth(d.getUTCMonth() + 1);
    }
  } else {
    const d = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate()));
    while (d <= end) {
      out.push({ key: d.toISOString().slice(0, 10), label: d.toLocaleDateString("en-GB", { day: "2-digit", month: "short", timeZone: "UTC" }) });
      d.setUTCDate(d.getUTCDate() + 1);
    }
  }
  return { monthly, out };
}

export async function executiveDashboard(range: { start: Date; end: Date }) {
  const now = new Date();
  const span = range.end.getTime() - range.start.getTime();
  const prevStart = new Date(range.start.getTime() - span);
  const { monthly, out: slots } = buckets(range.start, range.end);
  const fmt = monthly ? "%Y-%m" : "%Y-%m-%d";
  const yearAgo = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 11, 1));

  const [
    counts,
    erp,
    hrms,
    both,
    users,
    employees,
    newInRange,
    newPrev,
    trend,
    plans,
    countries,
    states,
    mau,
    recent,
    renewals,
    pending,
    activity,
    adminFailed24h,
    adminSuspicious7d,
  ] = await Promise.all([
    orgCounts(),
    Business.countDocuments(erpFilter()),
    Business.countDocuments({ products: "HRMS" }),
    Business.countDocuments({ products: { $all: ["ERP", "HRMS"] } }),
    User.countDocuments({}),
    Employee.countDocuments({ deletedAt: null, employmentStatus: { $in: [...WORKING_STATUSES] } }),
    Business.countDocuments({ createdAt: { $gte: range.start, $lte: range.end } }),
    Business.countDocuments({ createdAt: { $gte: prevStart, $lt: range.start } }),
    Business.aggregate<{ _id: string; n: number; erp: number; hrms: number }>([
      { $match: { createdAt: { $gte: range.start, $lte: range.end } } },
      {
        $group: {
          _id: { $dateToString: { format: fmt, date: "$createdAt" } },
          n: { $sum: 1 },
          hrms: { $sum: { $cond: [{ $in: ["HRMS", { $ifNull: ["$products", []] }] }, 1, 0] } },
          erp: { $sum: { $cond: [{ $or: [{ $in: ["ERP", { $ifNull: ["$products", []] }] }, { $eq: [{ $size: { $ifNull: ["$products", []] } }, 0] }] }, 1, 0] } },
        },
      },
    ]),
    Business.aggregate<{ _id: string | null; n: number }>([{ $group: { _id: "$plan", n: { $sum: 1 } } }, { $sort: { n: -1 } }]),
    Business.aggregate<{ _id: string | null; n: number }>([{ $group: { _id: "$country", n: { $sum: 1 } } }, { $sort: { n: -1 } }, { $limit: 10 }]),
    Business.aggregate<{ _id: string | null; n: number }>([
      { $match: { state: { $nin: [null, ""] } } },
      { $group: { _id: "$state", n: { $sum: 1 } } },
      { $sort: { n: -1 } },
      { $limit: 10 },
    ]),
    LoginHistory.aggregate<{ _id: string; users: number; orgs: number }>([
      { $match: { event: "LOGIN_SUCCESS", createdAt: { $gte: yearAgo } } },
      { $group: { _id: { m: { $dateToString: { format: "%Y-%m", date: "$createdAt" } }, u: "$userId", b: "$businessId" } } },
      { $group: { _id: "$_id.m", users: { $sum: 1 }, orgSet: { $addToSet: "$_id.b" } } },
      { $project: { users: 1, orgs: { $size: "$orgSet" } } },
    ]),
    Business.find().sort({ createdAt: -1 }).limit(8).lean(),
    Business.find({ subscriptionEndsAt: { $gte: now, $lte: new Date(now.getTime() + EXPIRING_WITHIN_DAYS * DAY) } }).sort({ subscriptionEndsAt: 1 }).limit(8).lean(),
    Business.find({ status: "PENDING_VERIFICATION" }).sort({ createdAt: -1 }).limit(8).lean(),
    PlatformAuditLog.find().sort({ createdAt: -1 }).limit(10).lean(),
    PlatformLoginEvent.countDocuments({ event: { $in: ["LOGIN_FAILED", "MFA_FAILED"] }, createdAt: { $gte: new Date(now.getTime() - DAY) } }),
    PlatformLoginEvent.countDocuments({ suspicious: true, createdAt: { $gte: new Date(now.getTime() - 7 * DAY) } }),
  ]);

  const trendBy = new Map(trend.map((t) => [t._id, t]));
  const months: string[] = [];
  for (let i = 11; i >= 0; i--) months.push(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1)).toISOString().slice(0, 7));
  const mauBy = new Map(mau.map((m) => [m._id, m]));

  return {
    kpis: {
      ...counts,
      erp,
      hrms,
      both,
      erpOnly: erp - both,
      hrmsOnly: hrms - both,
      users,
      employees,
      newInRange,
      newPrevRange: newPrev,
    },
    registrations: slots.map((s) => ({ key: s.key, label: s.label, total: trendBy.get(s.key)?.n ?? 0, erp: trendBy.get(s.key)?.erp ?? 0, hrms: trendBy.get(s.key)?.hrms ?? 0 })),
    registrationsMonthly: monthly,
    plans: plans.map((p) => ({ plan: p._id ?? "—", count: p.n })),
    countries: countries.map((c) => ({ name: c._id || "Not set", count: c.n })),
    states: states.map((s) => ({ name: s._id ?? "", count: s.n })),
    activeUsers: months.map((m) => ({
      month: m,
      label: new Date(`${m}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "short", year: "2-digit", timeZone: "UTC" }),
      users: mauBy.get(m)?.users ?? 0,
      organizations: mauBy.get(m)?.orgs ?? 0,
    })),
    recentRegistrations: await decorateOrgs(recent),
    upcomingRenewals: await decorateOrgs(renewals),
    pendingVerifications: await decorateOrgs(pending),
    recentActivity: activity.map(auditView),
    security: { adminFailed24h, adminSuspicious7d },
  };
}

export type ExecutiveDashboard = Awaited<ReturnType<typeof executiveDashboard>>;
