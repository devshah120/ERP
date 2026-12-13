import type { DayKind } from "./calendar";

/*
 * The sandwich rule: weekly offs and holidays with leave or absence on both sides count like the days
 * around them. Pure; the callers say what each day was.
 *
 *  - Employees, leave (leave.ts): inside one leave request, the off days between its first and last
 *    working day are leave days too (Attendance Settings → Sandwich rule, `sandwichLeave`).
 *  - Employees, absence (summarizeMonth): off days between two days of absence or unpaid leave are
 *    loss of pay (`sandwichAbsent`).
 *  - Contract labour (labourSandwich.ts): a contractor that pays weekly offs / holidays withholds them
 *    when the worker did not work on both sides (or on either side), per the contractor's terms.
 */

/** Which kinds of off day the rule reaches. */
export interface SandwichKinds {
  weeklyOffs: boolean;
  holidays: boolean;
}

/** How a day reads for the rule: an off day, a day not worked (absent, unpaid), or anything else. */
export type SandwichState = "OFF" | "ABSENT" | "OTHER";

/** Days before a month that a run of off days at its start looks back over for the absence before it. */
export const SANDWICH_LOOKBACK_DAYS = 7;

export function sandwichable(kind: DayKind | string | undefined, k: SandwichKinds): boolean {
  return (kind === "WEEKLY_OFF" && k.weeklyOffs) || (kind === "HOLIDAY" && k.holidays);
}

/** A run of consecutive off days and the day on either side (null at the edge of what was given). */
export interface OffRun {
  from: number;
  to: number;
  before: SandwichState | null;
  after: SandwichState | null;
}

/** Every run of consecutive OFF days, with the state of the day just before and just after it. */
export function offRuns(states: SandwichState[]): OffRun[] {
  const runs: OffRun[] = [];
  let i = 0;
  while (i < states.length) {
    if (states[i] !== "OFF") {
      i += 1;
      continue;
    }
    const from = i;
    while (i + 1 < states.length && states[i + 1] === "OFF") i += 1;
    runs.push({ from, to: i, before: from > 0 ? states[from - 1] : null, after: i + 1 < states.length ? states[i + 1] : null });
    i += 1;
  }
  return runs;
}

/**
 * Leave: the off days of a request's range lying between its first and last working day, of the kinds
 * the rule reaches. None when the request has fewer than two working days.
 */
export function sandwichedLeaveDays<T extends { kind: DayKind }>(days: T[], kinds: SandwichKinds): T[] {
  const first = days.findIndex((d) => d.kind === "WORKING");
  let last = -1;
  for (let i = days.length - 1; i >= 0; i--) {
    if (days[i].kind === "WORKING") {
      last = i;
      break;
    }
  }
  if (first < 0 || last <= first) return [];
  return days.slice(first + 1, last).filter((d) => sandwichable(d.kind, kinds));
}
