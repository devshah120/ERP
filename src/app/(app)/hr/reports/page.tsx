"use client";

import { useMemo } from "react";
import Link from "next/link";
import { useAuth } from "@/app/(app)/AuthProvider";
import { getRequiredPermission } from "@/app/(app)/navigation";
import { HR_REPORTS, HR_REPORT_CATEGORIES } from "@/lib/hr/reportCatalog";
import PageHeader from "@/components/ui/PageHeader";
import AccessDenied from "@/components/ui/AccessDenied";
import CatalogHub, { type HubGroup } from "@/components/ui/CatalogHub";
import { IconUsers, IconWallet, IconClipboard, IconFactory, IconBox, IconShield } from "@/components/icons";

const ICONS: Record<string, HubGroup["icon"]> = { people: IconUsers, payroll: IconWallet, statutory: IconShield, "pf-forms": IconShield, "pf-trust": IconWallet, tax: IconClipboard, forms: IconClipboard, "wage-code": IconShield, assets: IconBox };

/** The tab a report sits under inside its group; reports not listed are only under "All". */
const TAB_OF: Record<string, string> = {
  headcount: "People",
  exits: "People",
  "attendance-summary": "Attendance",
  "yearly-attendance": "Attendance",
  "weekoff-working": "Attendance",
  "leave-calendar": "Leave",
  "leave-register": "Leave",
  "salary-register": "Salary",
  "salary-breakdown": "Salary",
  "bank-transfer": "Salary",
  "attendance-incentive": "Incentive & loans",
  "loans-outstanding": "Incentive & loans",
  "pf-statement": "PF",
  "pf-left-employees": "PF",
  "esi-statement": "ESIC",
  "esic-register": "ESIC",
  "pt-return": "PT",
  "pf-loan-outstanding": "PF loans",
  "pf-loan-deduction": "PF loans",
  "pf-loan-bank-statement": "PF loans",
  "pf-loan-register": "PF loans",
  "pf-ledger": "PF ledger",
  "pf-summary": "PF ledger",
  "form-16": "TDS",
  "form-24q": "TDS",
  "tax-calculation-sheet": "Tax planning",
  "tax-projection": "Tax planning",
  "tax-declaration": "Tax planning",
  "form-10": "Factories Act",
  "form-12": "Factories Act",
  "form-15": "Factories Act",
  "form-16-leave-book": "Factories Act",
  "advance-register": "Wages & bonus",
  "bonus-register": "Wages & bonus",
  "wage-code-check": "Registers",
  "wage-employee-register": "Registers",
  "wages-register": "Registers",
  "deduction-register": "Registers",
  "overtime-register": "Registers",
  "damage-loss-register": "Registers",
};

/** Every HR report, grouped as HR looks for them; each card opens that report, and shows only with its own permission. Any report can be pinned. */
export default function HrReportsPage() {
  const { hasPermission, canReach } = useAuth();

  const groups = useMemo(() => {
    const listed = new Set(HR_REPORT_CATEGORIES.flatMap((c) => c.keys));
    const all = [
      ...HR_REPORT_CATEGORIES.map((c) => ({ key: c.key, label: c.label, icon: ICONS[c.key] ?? IconClipboard, keys: [...c.keys] })),
      { key: "other", label: "Other reports", icon: IconFactory, keys: HR_REPORTS.filter((r) => !listed.has(r.key)).map((r) => r.key) },
    ];
    return all
      .map((g): HubGroup => ({
        key: g.key,
        label: g.label,
        icon: g.icon,
        cards: g.keys.flatMap((k) => {
          const r = HR_REPORTS.find((x) => x.key === k);
          if (!r) return [];
          const href = `/hr/reports/${r.key}`;
          const perm = getRequiredPermission(href);
          if (!canReach(href) || (perm && !hasPermission(perm))) return [];
          return [{ href, title: r.label, description: r.description, tab: TAB_OF[r.key] }];
        }),
      }))
      .filter((g) => g.cards.length > 0);
  }, [hasPermission, canReach]);

  const canCustom = canReach("/hr/reports/custom") && hasPermission("hr-custom-reports.view");
  if (groups.length === 0 && !canCustom) return <AccessDenied detail="You don't have access to any HR report." />;

  return (
    <>
      <PageHeader
        title="HR Reports"
        description="Pick a group on the left, then the report to open. Pin the ones you run often."
        actions={
          canCustom && (
            <Link href="/hr/reports/custom" className="button buttonPrimary">
              Custom Report
            </Link>
          )
        }
      />
      {canCustom && (
        <Link href="/hr/reports/custom" className="crbHubBanner">
          <span className="crbHubBannerTitle">Need a report that isn&apos;t here?</span>
          <span className="crbHubBannerText">Build your own from employee, attendance, leave, payroll, advance, asset, incentive and contract labour fields, then save it to run again.</span>
        </Link>
      )}

      <CatalogHub
        scope="hr-reports"
        groups={groups}
        navLabel="Report groups"
        searchPlaceholder="Search reports…"
        noun="report"
        tip="Press the pin on a report to keep it under Pinned, at the top of this page. Pins are kept on this browser."
      />
    </>
  );
}
