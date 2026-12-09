import { describe, it, expect } from "vitest";
import { HR_RESOURCES } from "@/lib/resources/hrRegistry";

const def = HR_RESOURCES["hr-employees"];

describe("employee previous experience and qualifications", () => {
  it("drops blank rows and stores experience dates as dates", () => {
    const parsed = def.updateSchema.parse({
      previousExperience: [
        { company: "Acme Textiles", designation: "Accountant", fromDate: "2019-04-01", toDate: "2022-03-31", reasonForLeaving: "Growth" },
        { company: "  " },
      ],
      qualifications: [{ qualification: "B.Com", institution: "Gujarat University", yearOfPassing: "2018", grade: "72%" }, { qualification: "" }],
    }) as Record<string, unknown>;
    expect(parsed.previousExperience).toHaveLength(1);
    expect(parsed.qualifications).toHaveLength(1);

    const doc = def.toDocument!(parsed);
    const exp = (doc.previousExperience as Record<string, unknown>[])[0];
    expect(exp.fromDate).toBeInstanceOf(Date);
    expect((exp.toDate as Date).toISOString().slice(0, 10)).toBe("2022-03-31");
    expect((doc.qualifications as Record<string, unknown>[])[0]).toMatchObject({ qualification: "B.Com", yearOfPassing: "2018" });
  });

  it("refuses an end date before the start and a malformed year", () => {
    const bad = def.updateSchema.safeParse({
      previousExperience: [{ company: "Acme", fromDate: "2022-01-01", toDate: "2021-01-01" }],
      qualifications: [{ qualification: "MBA", yearOfPassing: "18" }],
    });
    expect(bad.success).toBe(false);
    const paths = bad.error!.issues.map((i) => i.path.join("."));
    expect(paths).toContain("previousExperience.0.toDate");
    expect(paths).toContain("qualifications.0.yearOfPassing");
  });

  it("leaves both lists alone on an edit that doesn't send them", () => {
    const parsed = def.updateSchema.parse({ name: "Asha Rao" }) as Record<string, unknown>;
    expect(parsed.previousExperience).toBeUndefined();
    expect(parsed.qualifications).toBeUndefined();
  });
});
