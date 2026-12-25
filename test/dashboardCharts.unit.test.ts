import { describe, it, expect } from "vitest";
import { bucketsFor, chartFiltersSchema, DAILY_UP_TO } from "@/lib/hr/dashboardCharts";

const day = (s: string) => new Date(`${s}T00:00:00.000Z`);

describe("HR dashboard chart buckets", () => {
  it("draws short ranges day by day", () => {
    const { grain, buckets } = bucketsFor(day("2026-12-01"), day("2026-12-31"));
    expect(grain).toBe("day");
    expect(buckets).toHaveLength(31);
    expect(buckets[0]).toMatchObject({ key: "2026-12-01", label: "1 Dec" });
    expect(buckets[30].key).toBe("2026-12-31");
  });

  it("switches to months past the daily limit and clips the first and last month", () => {
    const from = day("2026-01-15");
    const to = new Date(from.getTime() + DAILY_UP_TO * 86_400_000); // one day past the limit
    const { grain, buckets } = bucketsFor(from, to);
    expect(grain).toBe("month");
    expect(buckets.map((b) => b.key)).toEqual(["2026-01", "2026-02", "2026-03"]);
    expect(buckets[0].start.toISOString().slice(0, 10)).toBe("2026-01-15");
    expect(buckets[1].end.toISOString().slice(0, 10)).toBe("2026-02-28");
    expect(buckets[2].end.getTime()).toBe(to.getTime());
    expect(buckets[0].label).toBe("Jan 26");
  });

  it("crosses the year end in month buckets", () => {
    const { buckets } = bucketsFor(day("2026-04-01"), day("2027-03-31"));
    expect(buckets).toHaveLength(12);
    expect(buckets[11]).toMatchObject({ key: "2027-03", label: "Mar 27" });
  });

  it("refuses a range that ends before it starts", () => {
    expect(chartFiltersSchema.safeParse({ from: "2026-12-10", to: "2026-12-01" }).success).toBe(false);
    expect(chartFiltersSchema.safeParse({ from: "2026-12-01", to: "2026-12-10" }).success).toBe(true);
  });
});
