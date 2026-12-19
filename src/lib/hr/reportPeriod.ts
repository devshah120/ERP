import { monthLabel } from "./common";

/**
 * The period a report was run for, as a register's heading prints it, from
 * the report's `needs` and the query the screen sent (year, month, fy, from, to).
 */
export function reportPeriodLabel(needs: string, sp: URLSearchParams, today = new Date()): string {
  const year = Number(sp.get("year")) || today.getUTCFullYear();
  const month = Number(sp.get("month")) || today.getUTCMonth() + 1;
  const fy = (y: number) => `${y}-${String((y + 1) % 100).padStart(2, "0")} (April ${y} to March ${y + 1})`;
  const from = sp.get("from");
  const to = sp.get("to");
  const ym = (v: string) => monthLabel(Number(v.slice(5, 7)), Number(v.slice(0, 4)));
  if (from && to) return from === to ? ym(from) : `${ym(from)} to ${ym(to)}`;
  switch (needs) {
    case "month":
      return monthLabel(month, year);
    case "year":
      return `January to December ${year}`;
    case "fy":
      return fy(year);
    case "period":
      return sp.get("fy") === "1" ? fy(year) : `January to December ${year}`;
    default:
      return today.toISOString().slice(0, 10).split("-").reverse().join("-");
  }
}
