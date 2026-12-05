import { describe, it, expect } from "vitest";
import { HELP_FLOWS, flowsForTopic, helpFlow } from "@/lib/hr/helpFlows";
import { PAYROLL_HELP } from "@/lib/hr/payrollHelp";
import { appTourSteps, flowTourSteps, PAGE_HEADER } from "@/lib/tour/steps";
import { getCreatePermission, getRequiredPermission } from "@/app/(app)/navigation";

describe("guided flows", () => {
  it("has unique flow keys and the TDS and gratuity flows", () => {
    const keys = HELP_FLOWS.map((f) => f.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toEqual(expect.arrayContaining(["payroll-setup", "monthly-payroll", "tds", "gratuity"]));
  });

  it("points every step at a screen that has a permission, so tours can skip what a role can't open", () => {
    for (const flow of HELP_FLOWS) {
      for (const step of flow.steps) {
        const perm = getRequiredPermission(step.href) ?? getCreatePermission(step.href);
        expect(perm, `${flow.key} → ${step.href}`).toBeTruthy();
      }
    }
  });

  it("finds the flows a screen is a step of", () => {
    const onEmployees = flowsForTopic("hr-employees").map((f) => f.flow.key);
    expect(onEmployees).toEqual(expect.arrayContaining(["payroll-setup", "tds", "gratuity"]));
    expect(flowsForTopic("gratuity")).toEqual([{ flow: helpFlow("gratuity"), index: 1 }]);
    expect(flowsForTopic("no-such-screen")).toEqual([]);
  });

  it("has drawer text for the screens the TDS and gratuity flows open", () => {
    for (const key of ["payroll", "payroll-vouchers", "form-16", "gratuity", "fnf", "payroll-approve", "payroll-disburse"]) {
      expect(PAYROLL_HELP[key]?.purpose, key).toBeTruthy();
    }
  });
});

describe("tour steps", () => {
  it("plays a flow as an overview then one stop per screen", () => {
    const steps = flowTourSteps("gratuity", () => true);
    expect(steps[0].id).toBe("gratuity-intro");
    expect(steps[0].bullets).toEqual(helpFlow("gratuity")!.steps.map((s) => s.label));
    expect(steps.slice(1).map((s) => s.path)).toEqual(helpFlow("gratuity")!.steps.map((s) => s.href));
    expect(steps.find((s) => s.id === "gratuity")?.target).toBe(PAGE_HEADER);
    expect(steps.find((s) => s.id === "hr-employees")?.target).toBe('[data-field="dateOfJoining"]');
  });

  it("drops screens the user can't open but keeps off-app steps, explained where they are", () => {
    // HRMS-only workspace: no journal entries screen.
    const steps = flowTourSteps("tds", (href) => href !== "/account-vouchers" && href !== "/hr/payroll/vouchers");
    const ids = steps.map((s) => s.id);
    expect(ids).not.toContain("payroll-vouchers");
    const deposit = steps.find((s) => s.id === "tds-deposit");
    expect(deposit).toBeDefined();
    expect(deposit?.path).toBeUndefined();
    expect(deposit?.target).toBeUndefined();
  });

  it("returns nothing for an unknown flow or when no screen can be opened", () => {
    expect(flowTourSteps("nope", () => true)).toEqual([]);
    expect(flowTourSteps("payroll-setup", () => false)).toEqual([]);
  });

  it("shows HR steps in the app tour only to HRMS workspaces", () => {
    const erp = appTourSteps({ firstName: "Asha", hasErp: true, hasHr: false, canOpen: () => true }).map((s) => s.id);
    const hr = appTourSteps({ firstName: "Asha", hasErp: false, hasHr: true, canOpen: () => true }).map((s) => s.id);
    expect(erp).not.toContain("help");
    expect(erp).not.toContain("flows");
    expect(hr).toEqual(expect.arrayContaining(["help", "flows"]));
    expect(hr[0]).toBe("welcome");
    expect(hr[hr.length - 1]).toBe("done");
  });
});
