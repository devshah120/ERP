"use client";

import { useMemo, type ReactNode } from "react";
import { useAuth } from "@/app/(app)/AuthProvider";
import { getRequiredPermission } from "@/app/(app)/navigation";
import { HR_REPORTS, HR_REPORT_CATEGORIES } from "@/lib/hr/reportCatalog";
import AccessDenied from "@/components/ui/AccessDenied";
import CatalogHub, { type HubGroup } from "@/components/ui/CatalogHub";
import { IconUsers, IconWallet, IconClipboard, IconFactory, IconBox, IconShield, IconBank, IconPercent, IconBook, IconFile } from "@/components/icons";

const ICONS: Record<string, HubGroup["icon"]> = {
  people: IconUsers,
  payroll: IconWallet,
  "pf-trust": IconBank,
  assets: IconBox,
  "wage-code": IconBook,
  factories: IconFactory,
  pf: IconShield,
  esi: IconShield,
  "pt-bonus": IconPercent,
  tax: IconFile,
};

/** The tab a report sits under inside its group; reports not listed are only under "All". */
const TAB_OF: Record<string, string> = {
  headcount: "People",
  exits: "People",
  "join-left-report": "People",
  "increment-report": "People",
  "birthday-report": "People",
  "attendance-summary": "Attendance",
  "yearly-attendance": "Attendance",
  "weekoff-working": "Attendance",
  "leave-calendar": "Leave",
  "leave-register": "Leave",
  "leave-balance-register": "Leave",
  "salary-register": "Salary",
  "salary-breakdown": "Salary",
  "bank-transfer": "Salary",
  "ctc-report": "Salary",
  "employee-salary-summary": "Summaries",
  "department-summary": "Summaries",
  "company-monthwise-summary": "Summaries",
  "gender-summary": "Summaries",
  "ot-monthwise-summary": "Summaries",
  "attendance-incentive": "Incentive & loans",
  "loans-outstanding": "Incentive & loans",
  "wage-employee-register": "Forms A–D",
  "wages-register": "Forms A–D",
  "deduction-register": "Forms A–D",
  "muster-roll": "Forms A–D",
  "fines-register": "Fines & deductions",
  "damage-loss-register": "Fines & deductions",
  "advance-register": "Fines & deductions",
  "overtime-register": "Overtime",
  "wage-code-check": "Overtime",
  "pf-statement": "Returns",
  "pf-summary": "Returns",
  "pf-form-6a": "Returns",
  "pf-ledger": "Returns",
  "pf-form-5": "Forms",
  "pf-form-2": "Forms",
  "pf-left-employees": "Forms",
  "pf-form-10c": "Forms",
  "pf-form-19": "Forms",
  "pf-kyc": "Members",
  "pf-coverage": "Members",
  "esi-statement": "Returns",
  "esi-company-summary": "Returns",
  "esi-form-5": "Returns",
  "esic-register": "Members",
  "esi-coverage": "Members",
  "pt-return": "PT",
  "pt-summary": "PT",
  "bonus-register": "Bonus",
  "form-16": "TDS",
  "form-24q": "TDS",
  "tax-calculation-sheet": "Tax planning",
  "tax-projection": "Tax planning",
  "tax-declaration": "Tax planning",
};

/**
 * The report cards of one hub: HR Reports (section "hr", which also gets any
 * report in no group) or Compliance Reports. Each card shows only with its
 * own permission; any report can be pinned.
 */
export default function ReportHub({ section, scope, header, deniedDetail }: { section: "hr" | "compliance"; scope: string; header: ReactNode; deniedDetail: string }) {
  const { hasPermission, canReach } = useAuth();

  const groups = useMemo(() => {
    const listed = new Set(HR_REPORT_CATEGORIES.flatMap((c) => c.keys));
    const mine = HR_REPORT_CATEGORIES.filter((c) => (c.section ?? "hr") === section).map((c) => ({ key: c.key, label: c.label, icon: ICONS[c.key] ?? IconClipboard, keys: [...c.keys] }));
    const all = section === "hr" ? [...mine, { key: "other", label: "Other reports", icon: IconFactory, keys: HR_REPORTS.filter((r) => !listed.has(r.key)).map((r) => r.key) }] : mine;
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
  }, [hasPermission, canReach, section]);

  return (
    <>
      {header}
      {groups.length === 0 ? (
        <AccessDenied detail={deniedDetail} />
      ) : (
        <CatalogHub
          scope={scope}
          groups={groups}
          navLabel="Report groups"
          searchPlaceholder="Search reports…"
          noun="report"
          tip="Press the pin on a report to keep it under Pinned, at the top of this page. Pins are kept on this browser."
        />
      )}
    </>
  );
}
