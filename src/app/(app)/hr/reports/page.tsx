"use client";

import { useMemo, useState, type ComponentType, type SVGProps } from "react";
import Link from "next/link";
import { useAuth } from "@/app/(app)/AuthProvider";
import { getRequiredPermission } from "@/app/(app)/navigation";
import { HR_REPORTS, HR_REPORT_CATEGORIES } from "@/lib/hr/reportCatalog";
import PageHeader from "@/components/ui/PageHeader";
import SearchBox from "@/components/ui/SearchBox";
import AccessDenied from "@/components/ui/AccessDenied";
import { EmptyState } from "@/components/ui/States";
import { IconUsers, IconWallet, IconClipboard, IconFactory, IconBox } from "@/components/icons";

type Card = { href: string; title: string; description: string };
type Category = { key: string; label: string; icon: ComponentType<SVGProps<SVGSVGElement>>; cards: Card[] };

const ICONS: Record<string, Category["icon"]> = { people: IconUsers, payroll: IconWallet, statutory: IconClipboard, forms: IconClipboard, assets: IconBox };

/** Every HR report, grouped as HR looks for them; each card opens that report, and shows only with its own permission. */
export default function HrReportsPage() {
  const { hasPermission, canReach } = useAuth();
  const [category, setCategory] = useState("");
  const [query, setQuery] = useState("");

  const visible = useMemo(() => {
    const listed = new Set(HR_REPORT_CATEGORIES.flatMap((c) => c.keys));
    const groups = [
      ...HR_REPORT_CATEGORIES.map((c) => ({ key: c.key, label: c.label, icon: ICONS[c.key] ?? IconClipboard, keys: [...c.keys] })),
      { key: "other", label: "Other reports", icon: IconFactory, keys: HR_REPORTS.filter((r) => !listed.has(r.key)).map((r) => r.key) },
    ];
    return groups
      .map((g): Category => ({
        key: g.key,
        label: g.label,
        icon: g.icon,
        cards: g.keys.flatMap((k) => {
          const r = HR_REPORTS.find((x) => x.key === k);
          if (!r) return [];
          const href = `/hr/reports/${r.key}`;
          const perm = getRequiredPermission(href);
          if (!canReach(href) || (perm && !hasPermission(perm))) return [];
          return [{ href, title: r.label, description: r.description }];
        }),
      }))
      .filter((c) => c.cards.length > 0);
  }, [hasPermission, canReach]);

  const canCustom = canReach("/hr/reports/custom") && hasPermission("hr-custom-reports.view");
  if (visible.length === 0 && !canCustom) return <AccessDenied detail="You don't have access to any HR report." />;

  const q = query.trim().toLowerCase();
  const active = visible.find((c) => c.key === category) ?? visible[0];
  const cards = q ? visible.flatMap((c) => c.cards).filter((c) => `${c.title} ${c.description}`.toLowerCase().includes(q)) : active?.cards ?? [];

  return (
    <>
      <PageHeader
        title="HR Reports"
        description="Choose a report. Pick a group on the left, then the report to open."
        actions={
          <>
            {canCustom && (
              <Link href="/hr/reports/custom" className="button buttonPrimary">
                Custom Report
              </Link>
            )}
            <SearchBox value={query} onChange={setQuery} placeholder="Search reports…" width="16rem" />
          </>
        }
      />
      {canCustom && (
        <Link href="/hr/reports/custom" className="crbHubBanner">
          <span className="crbHubBannerTitle">Need a report that isn&apos;t here?</span>
          <span className="crbHubBannerText">Build your own from employee, attendance, leave, payroll, advance, asset, incentive and contract labour fields, then save it to run again.</span>
        </Link>
      )}

      <div className="hrSettingsLayout">
        <nav className="hrSettingsNav" aria-label="Report groups">
          {visible.map((c) => (
            <button key={c.key} type="button" aria-current={!q && active?.key === c.key} onClick={() => (setCategory(c.key), setQuery(""))}>
              <span style={{ display: "inline-flex", alignItems: "center", gap: "0.5rem" }}>
                <c.icon /> {c.label}
              </span>
              <span className="cellMuted">{c.cards.length}</span>
            </button>
          ))}
        </nav>

        <div>
          {cards.length === 0 ? (
            <EmptyState title="No report matches" description="Try another word, or clear the search." />
          ) : (
            <div className="hrSettingsCards">
              {cards.map((c) => (
                <Link key={c.href} href={c.href} className="hrSettingsCard">
                  <div className="hrSettingsCardTitle">{c.title}</div>
                  <div className="hrSettingsCardDesc">{c.description}</div>
                </Link>
              ))}
            </div>
          )}
        </div>
      </div>
    </>
  );
}
