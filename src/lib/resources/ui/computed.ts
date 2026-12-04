import { shiftHours } from "@/lib/hr/shiftHours";

/**
 * Read-only form values worked out from the rest of the form. Configs name
 * them instead of holding a function: server pages hand configs to client
 * components, and React refuses to pass functions across.
 */
const shift = (s: Record<string, unknown>) => shiftHours(String(s.startTime ?? ""), String(s.endTime ?? ""), { fullDayHours: 0, halfDayHours: 0 });

export const COMPUTED_FIELDS = {
  shiftFullDayHours: (s: Record<string, unknown>) => shift(s).fullDayHours,
  shiftHalfDayHours: (s: Record<string, unknown>) => shift(s).halfDayHours,
} satisfies Record<string, (state: Record<string, unknown>) => unknown>;

export type ComputedField = keyof typeof COMPUTED_FIELDS;
