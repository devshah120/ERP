import { describe, it, expect } from "vitest";
import { seasonFor, seasonById, indiaToday, SEASON_IDS } from "@/lib/seasons";

const on = (y: number, m: number, d: number) => seasonFor(new Date(y, m - 1, d)).id;

describe("seasonFor", () => {
  it("picks fixed-date festivals inside their windows", () => {
    expect(on(2026, 12, 25)).toBe("christmas");
    expect(on(2026, 12, 20)).toBe("christmas");
    expect(on(2026, 12, 31)).toBe("newyear");
    expect(on(2027, 1, 2)).toBe("newyear");
    expect(on(2027, 1, 14)).toBe("sankranti");
    expect(on(2027, 1, 26)).toBe("republic");
    expect(on(2027, 8, 15)).toBe("independence");
  });

  it("follows the lunar tables for Diwali and Holi", () => {
    expect(on(2026, 11, 5)).toBe("diwali"); // Dhanteras
    expect(on(2026, 11, 10)).toBe("diwali"); // Bhai Dooj
    expect(on(2026, 11, 11)).toBe("autumn");
    expect(on(2027, 3, 22)).toBe("holi");
    expect(on(2026, 3, 4)).toBe("holi");
  });

  it("falls back to the time of year", () => {
    expect(on(2027, 1, 5)).toBe("winter");
    expect(on(2027, 2, 20)).toBe("spring");
    expect(on(2027, 5, 10)).toBe("summer");
    expect(on(2027, 7, 20)).toBe("monsoon");
    expect(on(2027, 10, 5)).toBe("autumn");
    // a year beyond the lunar tables still gets a season
    expect(on(2040, 11, 1)).toBe("autumn");
  });

  it("names the coming year on New Year's Eve", () => {
    expect(seasonFor(new Date(2026, 11, 31)).title).toBe("Happy New Year 2027");
    expect(seasonFor(new Date(2027, 0, 1)).title).toBe("Happy New Year 2027");
  });

  it("previews any season by id", () => {
    for (const id of SEASON_IDS) expect(seasonById(id)?.id).toBe(id);
    expect(seasonById("nope")).toBeNull();
  });
});

describe("season display", () => {
  it("splits the greeting into kicker and headline", () => {
    const s = seasonFor(new Date(2026, 11, 25));
    expect([s.kicker, s.headline, s.title]).toEqual(["Merry", "Christmas", "Merry Christmas"]);
    expect(s.scene).toBe("christmas");
    expect(s.sky).toHaveLength(4);
  });
});

describe("indiaToday", () => {
  it("reads the date in India, not the server's zone", () => {
    // 20:00 UTC on 24 Dec is 01:30 on 25 Dec in India.
    const d = indiaToday(new Date(Date.UTC(2026, 11, 24, 20, 0)));
    expect([d.getFullYear(), d.getMonth() + 1, d.getDate()]).toEqual([2026, 12, 25]);
  });
});
