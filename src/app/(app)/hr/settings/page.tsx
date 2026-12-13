"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useAuth } from "@/app/(app)/AuthProvider";
import { getRequiredPermission } from "@/app/(app)/navigation";
import { apiFetch, ApiError } from "@/lib/api/client";
import { WORKFORCE_GUIDE } from "@/lib/hr/payrollHelp";
import GuidedFlows from "@/components/help/GuidedFlows";
import PageHeader from "@/components/ui/PageHeader";
import CatalogHub, { type HubGroup } from "@/components/ui/CatalogHub";
import { useToast } from "@/components/ui/Toast";
import ConfirmDialog from "@/components/table/ConfirmDialog";
import { IconWallet, IconCalendar, IconBuilding, IconFactory, IconUsers, IconBook, IconPlus } from "@/components/icons";

/** Every HR setup screen, grouped as HR thinks of them. Each card links to an existing screen and shows with that screen's menu permission; `tab` is its tab inside the group. */
const CATEGORIES: HubGroup[] = [
  {
    key: "payroll",
    label: "Payroll",
    icon: IconWallet,
    cards: [
      { href: "/hr/settings/payroll", title: "Payroll Settings", description: "Monthly or annual salary entry, salary restrictions, employee defaults.", tab: "Salary" },
      { href: "/hr/settings/pf", title: "PF Settings", description: "Provident fund rates and the wage ceiling.", tab: "Statutory" },
      { href: "/hr/settings/esic", title: "ESIC Settings", description: "Employee State Insurance rates and gross limit.", tab: "Statutory" },
      { href: "/hr-pt-slabs", title: "PT Slabs", description: "Professional tax by monthly gross for your state.", tab: "Statutory" },
      { href: "/hr-salary-structures", title: "Salary Structures", description: "Split a gross into basic, HRA, conveyance and allowances.", tab: "Salary" },
      { href: "/hr-salary-heads", title: "Salary Heads", description: "Add your own fixed heads (DA, Medical, LTA…) for structures to split into.", tab: "Salary" },
      { href: "/hr-pay-components", title: "Pay Components", description: "Monthly extras: bonus, overtime, incentive, recoveries.", tab: "Extras" },
      { href: "/hr-incentive-matrices", title: "Incentive Matrix", description: "Yearly attendance incentive slabs.", tab: "Extras" },
    ],
  },
  {
    key: "attendance",
    label: "Attendance & Leave",
    icon: IconCalendar,
    cards: [
      { href: "/hr-shifts", title: "Shifts", description: "Shift timings, grace and weekly offs.", tab: "Shifts" },
      { href: "/hr/shifts/assign/employees", title: "Assign Shift to Employees", description: "Put employees on a shift in bulk.", tab: "Shifts" },
      { href: "/hr/shifts/roster", title: "Shift Rotation", description: "Pick each employee's shift, weekly off and location day by day.", tab: "Shifts" },
      { href: "/hr-holiday-calendars", title: "Holiday Calendars", description: "Holiday lists per state or location.", tab: "Holidays" },
      { href: "/hr/holidays/assign", title: "Assign Holiday Calendar", description: "Which employees follow which calendar.", tab: "Holidays" },
      { href: "/hr-leave-types", title: "Leave Types", description: "Casual, sick, earned leave and their quotas.", tab: "Leave" },
      { href: "/hr-leave-groups", title: "Leave Groups", description: "Bundles of leave entitlements.", tab: "Leave" },
      { href: "/hr-grade-leave-groups", title: "Assign Leave Group to Grade", description: "Leave entitlement by grade.", tab: "Leave" },
      { href: "/hr/attendance/settings", title: "Attendance Settings", description: "Half days, backdated marking, correction rules and shift rounding.", tab: "Attendance" },
      { href: "/hr-attendance-reasons", title: "Attendance Reg. Reasons", description: "Reasons offered on correction requests.", tab: "Attendance" },
      { href: "/hr-ot-settings", title: "OT Settings", description: "Overtime pay rules to assign to employees.", tab: "Attendance" },
      { href: "/hr-ot-matrices", title: "OT Day Matrix", description: "Turn a day's overtime hours into OT days, paid or credited as comp-off.", tab: "Attendance" },
    ],
  },
  {
    key: "company",
    label: "Company",
    icon: IconBuilding,
    cards: [
      { href: "/hr-departments", title: "Departments", description: "Departments and their heads." },
      { href: "/hr-designations", title: "Designations", description: "Job titles." },
      { href: "/hr-grades", title: "Grades", description: "Bands that decide leave entitlement." },
    ],
  },
  {
    key: "contract",
    label: "Contract Labour",
    icon: IconFactory,
    cards: [
      { href: "/hr-contractors", title: "Contractors", description: "Labour agencies, wage and overtime terms.", tab: "Masters" },
      { href: "/hr-contract-workers", title: "Workers", description: "Daily-wage workers and their contractors.", tab: "Masters" },
      { href: "/hr/shifts/assign/contractors", title: "Assign Shift to Contractors", description: "Shift timings that decide overtime.", tab: "Rules" },
      { href: "/hr/contract-labour/salary-structure", title: "Assign Salary Structure", description: "Split contractors' day wages into heads (basic, DA…) on the wage sheet.", tab: "Rules" },
      { href: "/hr-labour-incentive-matrices", title: "Labour Incentive Matrix", description: "Extra days' wages for days worked, e.g. 30 days → 1 day.", tab: "Rules" },
    ],
  },
];

/** HR Settings: every HR setup screen in one place, the guided flows (payroll setup, monthly payroll, TDS, gratuity), and which module suits which worker. */
export default function HrSettingsPage() {
  const { hasPermission } = useAuth();
  const toast = useToast();
  // The guided flows and the "which module for whom" table are off the page unless it is opened with #flows (the Help and account menus link there).
  const [showGuide, setShowGuide] = useState(false);
  useEffect(() => {
    const sync = () => setShowGuide(window.location.hash.startsWith("#flows"));
    sync();
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);
  const [confirmDemo, setConfirmDemo] = useState(false);
  const [busy, setBusy] = useState(false);
  const [demoError, setDemoError] = useState<string | null>(null);

  const visible = useMemo(
    () =>
      CATEGORIES.map((c) => ({
        ...c,
        cards: c.cards.filter((card) => {
          const perm = getRequiredPermission(card.href);
          return !perm || hasPermission(perm);
        }),
      })).filter((c) => c.cards.length > 0),
    [hasPermission]
  );

  async function createDemo() {
    setBusy(true);
    setDemoError(null);
    try {
      const res = await apiFetch<{ created: string[] }>("/api/hr/payroll-setup/demo", { method: "POST", body: "{}" });
      toast.success(res.created.length > 0 ? `Created ${res.created.join(" and ")}` : "The demo data is already there");
      setConfirmDemo(false);
    } catch (err) {
      setDemoError(err instanceof ApiError ? err.message : "Could not create the demo data");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader
        title="HR Settings"
        description="Set up payroll, attendance, leave and contract labour. Press the ? next to any screen’s title to see how it works."
        actions={
          <>
            {hasPermission("hr-salary-structures.create") && hasPermission("hr-pt-slabs.create") && (
              <button type="button" className="button buttonSecondary" onClick={() => setConfirmDemo(true)}>
                <IconPlus /> Create demo data
              </button>
            )}
          </>
        }
      />

      <CatalogHub
        scope="hr-settings"
        groups={visible}
        navLabel="Setting groups"
        searchPlaceholder="Search settings…"
        noun="setting"
        tip={<>Pin the screens you set up most and they stay under Pinned. Press the ? next to any screen’s title to see how it works.</>}
      />

      {showGuide && (
        <>
        <GuidedFlows />

        <section className="formSection" style={{ marginTop: "1rem" }}>
          <div className="formSectionHead">
            <div className="formSectionTitle" style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
              <IconUsers /> Which module for whom
            </div>
            <div className="formSectionDesc">Monthly staff go through payroll. Contractors and daily-wage workers go through Contract Labour.</div>
          </div>
          <div className="formSectionBody">
            <div className="tableWrap" style={{ boxShadow: "none" }}>
              <table className="table hrWorkforceTable">
                <thead>
                  <tr>
                    <th>Who</th>
                    <th>Use</th>
                    <th>How they are paid</th>
                    <th>Set up</th>
                  </tr>
                </thead>
                <tbody>
                  {WORKFORCE_GUIDE.map((w) => (
                    <tr key={w.who}>
                      <td style={{ fontWeight: 600 }}>{w.who}</td>
                      <td>
                        <Link className="textLink" href={w.href}>
                          {w.module}
                        </Link>
                      </td>
                      <td>{w.pay}</td>
                      <td>
                        <ol style={{ margin: 0, paddingLeft: "1.1rem" }}>
                          {w.setup.map((s) => (
                            <li key={s}>{s}</li>
                          ))}
                        </ol>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="hrGuideNote">
              <IconBook /> Example: a ₹30,000-a-month accountant goes in Employees with the “Standard Staff” structure. A loader paid ₹600 a day through a labour agency goes in Contract Labour → Workers under that agency.
            </p>
          </div>
        </section>
        </>
      )}

      {confirmDemo && (
        <ConfirmDialog
          title="Create demo payroll data?"
          message="Adds the salary structure “Standard Staff (demo)” (basic 50% of gross, HRA 40% of basic, conveyance ₹1,600, special allowance the rest) and two Gujarat PT slabs. The slabs are created inactive so they don't change anyone's PT until you activate them. Anything already created is left alone."
          confirmLabel="Create demo data"
          tone="primary"
          busy={busy}
          error={demoError}
          onConfirm={createDemo}
          onCancel={() => setConfirmDemo(false)}
        />
      )}
    </>
  );
}
