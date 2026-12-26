import { NextRequest } from "next/server";
import { withApiHandler } from "@/lib/http/withApiHandler";
import { requirePlatform } from "@/lib/platform/auth";
import { recordPlatformAudit } from "@/lib/platform/audit";
import { toCsv, csvResponse, ddmmyyyy } from "@/lib/platform/query";
import { orgListFilter, orgSort, decorateOrgs } from "@/lib/platform/orgs";
import { Business } from "@/models/Business";
import "@/models";

const MAX_ROWS = 20_000;

/** CSV of organizations with the list's filters. Counts and profile only, no business records. */
export const GET = withApiHandler(async (req: NextRequest) => {
  const ctx = await requirePlatform(req, "orgs.export");
  const sp = new URL(req.url).searchParams;
  const rows = await decorateOrgs(await Business.find(await orgListFilter(sp)).sort(orgSort(sp)).limit(MAX_ROWS).lean());
  await recordPlatformAudit(ctx, { action: "org.exported", targetType: "Business", after: { rows: rows.length, filter: Object.fromEntries(sp) } });
  const body = toCsv(
    ["Organization ID", "Legal name", "Trade name", "Workspace", "Owner", "Owner email", "Phone", "Country", "State", "City", "Products", "Plan", "Status", "Employee limit", "Active employees", "Users", "Registered", "Subscription ends", "Last activity", "Tags"],
    rows.map((o) => [
      o.id,
      o.legalName,
      o.tradeName,
      o.domain,
      o.ownerName ?? "",
      o.ownerEmail ?? "",
      o.ownerPhone ?? "",
      o.country,
      o.state,
      o.city,
      o.products.join(" + "),
      o.plan ?? "",
      o.status,
      o.maxEmployees ?? "Unlimited",
      o.employeeCount,
      o.userCount,
      ddmmyyyy(o.createdAt),
      o.subscriptionEndsAt ? ddmmyyyy(o.subscriptionEndsAt) : "No expiry",
      o.lastActivityAt ? ddmmyyyy(o.lastActivityAt, true) : "",
      o.tags.join(", "),
    ])
  );
  return csvResponse(`staffloom-organizations-${ddmmyyyy(new Date())}.csv`, body);
});
