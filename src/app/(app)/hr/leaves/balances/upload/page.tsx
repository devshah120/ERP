"use client";

import { useState } from "react";
import Link from "next/link";
import { useAuth } from "@/app/(app)/AuthProvider";
import PageHeader from "@/components/ui/PageHeader";
import AccessDenied from "@/components/ui/AccessDenied";
import LeaveBalanceImport from "@/components/hr/LeaveBalanceImport";

/** Change many employees' leave grants and carry-forward at once from an Excel sheet: check it first, then upload. */
export default function UploadLeaveBalancesPage() {
  const { hasPermission } = useAuth();
  const [year, setYear] = useState(new Date().getFullYear());

  if (!hasPermission("hr-leave-balance-upload.view")) return <AccessDenied detail="Uploading leave balances needs the Upload Leave Balances · view permission." />;

  return (
    <>
      <PageHeader
        title="Upload leave balances"
        description="Set many employees' leave for a year from Excel: the days granted and the days carried forward, per leave type. The file is checked first; nothing is saved until you upload."
        actions={
          <Link href="/hr/leaves/balances" className="button buttonSecondary">
            Leave balances
          </Link>
        }
      />
      <LeaveBalanceImport year={year} onYearChange={setYear} canEdit={hasPermission("hr-leave-balance-upload.edit")} />
    </>
  );
}
