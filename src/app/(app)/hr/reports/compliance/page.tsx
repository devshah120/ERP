"use client";

import Link from "next/link";
import PageHeader from "@/components/ui/PageHeader";
import ReportHub from "../ReportHub";

/** The statutory registers, returns and forms: Code on Wages, Factories Act, PF, ESIC, PT, bonus and TDS. Each prints in its form's layout (Register PDF). */
export default function ComplianceReportsPage() {
  return (
    <ReportHub
      section="compliance"
      scope="hr-compliance-reports"
      deniedDetail="You don't have access to any compliance report."
      header={
        <PageHeader
          title="Compliance Reports"
          description="Statutory registers, returns and forms. Open one, choose the period, then Register PDF prints it in the form's layout with your establishment details (Payroll Settings → Establishment details)."
          actions={
            <Link href="/hr/reports" className="button buttonSecondary">
              HR Reports
            </Link>
          }
        />
      }
    />
  );
}
