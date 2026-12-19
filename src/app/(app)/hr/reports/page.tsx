"use client";

import Link from "next/link";
import { useAuth } from "@/app/(app)/AuthProvider";
import PageHeader from "@/components/ui/PageHeader";
import { COMPLIANCE_REPORT_KEYS } from "@/lib/hr/reportCatalog";
import { hrReportPermission } from "@/lib/auth/permissionCatalog";
import ReportHub from "./ReportHub";

/** Every HR report that isn't a compliance register, grouped as HR looks for them; the statutory ones are on Compliance Reports. */
export default function HrReportsPage() {
  const { hasPermission, canReach } = useAuth();
  const canCustom = canReach("/hr/reports/custom") && hasPermission("hr-custom-reports.view");
  const canCompliance = canReach("/hr/reports/compliance") && [...COMPLIANCE_REPORT_KEYS].some((k) => hasPermission(hrReportPermission(k)));

  return (
    <ReportHub
      section="hr"
      scope="hr-reports"
      deniedDetail="You don't have access to any HR report here."
      header={
        <>
          <PageHeader
            title="HR Reports"
            description="Pick a group on the left, then the report to open. Pin the ones you run often."
            actions={
              <>
                {canCompliance && (
                  <Link href="/hr/reports/compliance" className="button buttonSecondary">
                    Compliance Reports
                  </Link>
                )}
                {canCustom && (
                  <Link href="/hr/reports/custom" className="button buttonPrimary">
                    Custom Report
                  </Link>
                )}
              </>
            }
          />
          {canCustom && (
            <Link href="/hr/reports/custom" className="crbHubBanner">
              <span className="crbHubBannerTitle">Need a report that isn&apos;t here?</span>
              <span className="crbHubBannerText">Build your own from employee, attendance, leave, payroll, advance, asset, incentive and contract labour fields, then save it to run again.</span>
            </Link>
          )}
        </>
      }
    />
  );
}
