import { describe, it, expect, beforeAll } from "vitest";

process.env.MONGODB_URI = "mongodb://localhost:27017/unused";
process.env.JWT_ACCESS_SECRET = "test-access-secret-0123456789-0123456789-0123456789";
process.env.JWT_REFRESH_SECRET = "test-refresh-secret-0123456789-0123456789-0123456789";

import {
  LICENCE_MODULES,
  MAPPED_HR_PERMISSION_MODULES,
  modulesForPermission,
  normalizeModules,
  permissionInModules,
  withDependencies,
} from "@/lib/licence/modules";
import { ALL_PERMISSION_KEYS } from "@/lib/auth/permissionCatalog";
import { HR_REPORTS } from "@/lib/hr/reportCatalog";
import { grants } from "@/lib/products";

describe("licence modules", () => {
  it("maps every HR permission module to a licence module", () => {
    const hrModules = new Set([...ALL_PERMISSION_KEYS].map((k) => k.split(".")[0]).filter((m) => m.startsWith("hr-") && !m.startsWith("hr-report-")));
    const unmapped = [...hrModules].filter((m) => !MAPPED_HR_PERMISSION_MODULES.includes(m));
    expect(unmapped).toEqual([]);
  });

  it("gives every HR report a module that exists", () => {
    for (const r of HR_REPORTS) {
      const mods = modulesForPermission(`hr-report-${r.key}.view`);
      expect(mods.length).toBe(1);
      expect(LICENCE_MODULES).toContain(mods[0]);
    }
  });

  it("leaves ERP and core permissions to the product rules", () => {
    expect(modulesForPermission("sales-invoices.view")).toEqual([]);
    expect(modulesForPermission("users.view")).toEqual([]);
    expect(permissionInModules("users.view", [])).toBe(true);
  });

  it("pulls in what a module depends on", () => {
    expect(withDependencies(["PAYROLL"])).toEqual(["CORE_HR", "ATTENDANCE", "LEAVE", "PAYROLL"]);
    expect(withDependencies(["CONTRACT_LABOUR"])).toEqual(["CORE_HR", "ATTENDANCE", "CONTRACT_LABOUR"]);
    expect(withDependencies(["nonsense"])).toEqual([]);
  });

  it("reads a workspace with no stored modules as having all of them", () => {
    expect(normalizeModules(undefined)).toEqual([...LICENCE_MODULES]);
    expect(normalizeModules([])).toEqual([...LICENCE_MODULES]);
    expect(normalizeModules(["LEAVE"])).toEqual(["CORE_HR", "ATTENDANCE", "LEAVE"]);
  });

  it("refuses a screen whose module was not licensed, even to the owner", () => {
    const people = withDependencies(["LEAVE"]);
    expect(permissionInModules("hr-employees.view", people)).toBe(true);
    expect(permissionInModules("hr-leaves.view", people)).toBe(true);
    expect(permissionInModules("hr-payroll.view", people)).toBe(false);
    expect(permissionInModules("hr-report-salary-register.view", people)).toBe(false);
    expect(permissionInModules("hr-report-leave-register.view", people)).toBe(true);
    expect(grants(["*"], ["HRMS"], "hr-payroll.view", people)).toBe(false);
    expect(grants(["*"], ["HRMS"], "hr-leaves.view", people)).toBe(true);
  });

  it("keeps the employee form's lookups available without Attendance or Payroll", () => {
    const core = withDependencies(["CORE_HR"]);
    for (const k of ["hr-shifts", "hr-holiday-calendars", "hr-ot-settings", "hr-salary-structures", "hr-salary-heads", "hr-grades", "hr-departments", "hr-designations"]) {
      expect(permissionInModules(`${k}.view`, core)).toBe(true);
    }
  });

  it("needs the portal's own licence plus the module whose data it shows", () => {
    expect(permissionInModules("hr-self-leave.view", withDependencies(["LEAVE"]))).toBe(false);
    expect(permissionInModules("hr-self-leave.view", withDependencies(["LEAVE", "SELF_SERVICE"]))).toBe(true);
    expect(permissionInModules("hr-self-payslips.view", withDependencies(["LEAVE", "SELF_SERVICE"]))).toBe(false);
  });
});

describe("licence encryption and keys", () => {
  let crypto: typeof import("@/lib/licence/crypto");
  beforeAll(async () => {
    crypto = await import("@/lib/licence/crypto");
  });

  const payload = { v: 1, id: "abc-12345678", company: { name: "Acme Textiles", email: "owner@acme-secret.test" }, modules: ["CORE_HR"] };

  it("hides stored fields and refuses a changed block", () => {
    const blob = crypto.encryptStored({ email: "owner@acme-secret.test", modules: ["PAYROLL"] });
    expect(Buffer.from(blob, "base64url").toString("utf8")).not.toContain("acme-secret");
    expect(crypto.decryptStored<{ email: string }>(blob).email).toBe("owner@acme-secret.test");
    const flipped = blob.slice(0, -2) + (blob.endsWith("AA") ? "BB" : "AA");
    expect(() => crypto.decryptStored(flipped)).toThrowError(/could not be read/);
  });

  it("signs a key, hides what it says and reads it back", () => {
    const text = crypto.makeKeyText(payload);
    expect(text.startsWith("NXL1.")).toBe(true);
    expect(Buffer.from(text.split(".")[1], "base64url").toString("utf8")).not.toContain("acme-secret");
    expect(crypto.readKeyText(text)).toEqual(payload);
    // Wrapped in lines and pasted back, it still reads.
    expect(crypto.readKeyText(crypto.wrapKeyText(text))).toEqual(payload);
  });

  it("refuses an edited, truncated or foreign key", () => {
    const text = crypto.makeKeyText(payload);
    const [prefix, body, sig] = text.split(".");
    const edited = `${prefix}.${body.slice(0, 20)}${body[20] === "A" ? "B" : "A"}${body.slice(21)}.${sig}`;
    for (const bad of [edited, text.slice(0, -10), `${prefix}.${body}`, "hello", "", `XXXX.${body}.${sig}`]) {
      expect(() => crypto.readKeyText(bad)).toThrowError(/not valid/);
    }
  });
});

import { APPROVAL_DOCUMENTS, documentLicensed } from "@/lib/approvals/catalog";

describe("approval documents follow the licensed modules", () => {
  const doc = (key: string) => APPROVAL_DOCUMENTS.find((d) => d.key === key)!;
  it("hides payroll, leave and labour documents a licence leaves out; ERP and everything stays", () => {
    const core = ["CORE_HR"];
    expect(documentLicensed(doc("hr-employee-create"), core)).toBe(true);
    expect(documentLicensed(doc("hr-payroll"), core)).toBe(false);
    expect(documentLicensed(doc("hr-leave"), core)).toBe(false);
    expect(documentLicensed(doc("hr-labour-payroll"), core)).toBe(false);
    expect(documentLicensed(doc("hr-contractor-salary-structure"), ["CORE_HR", "ATTENDANCE", "CONTRACT_LABOUR"])).toBe(false);
    expect(documentLicensed(doc("sales-invoices"), core)).toBe(true);
    expect(documentLicensed(doc("hr-payroll"), undefined)).toBe(true);
  });
});
