/** Shared by the daily and monthly labour attendance screens. */

export const LABOUR_STATUSES = [
  { value: "PRESENT", label: "Present" },
  { value: "ABSENT", label: "Absent" },
  { value: "HALF_DAY", label: "Half day" },
  { value: "WEEKLY_OFF", label: "Weekly off" },
  { value: "HOLIDAY", label: "Holiday" },
];

function minutesOf(t: string): number | null {
  const m = /^(\d{2}):(\d{2})$/.exec(t);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/** Worked and overtime minutes for typed times, as the server works them out: time beyond the shift's length. */
export function liveTimes(checkIn: string, checkOut: string, shiftMinutes: number, minOvertime: number): { worked: number; overtime: number } {
  const a = minutesOf(checkIn);
  const b = minutesOf(checkOut);
  if (a === null || b === null) return { worked: 0, overtime: 0 };
  const worked = b >= a ? b - a : b + 24 * 60 - a;
  const over = Math.max(0, worked - shiftMinutes);
  return { worked, overtime: over > 0 && over >= minOvertime ? over : 0 };
}
