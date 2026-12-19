import { Schema } from "mongoose";
import { defineMasterModel } from "./shared/masterSchema";

/*
 * Fines and deductions for damage or loss (Code on Wages, 2019, sections 18,
 * 19 and 21): one row per fine imposed or damage / loss recovered, with the
 * show-cause hearing the law requires before either. Read by the Register of
 * Fines and the Register of Deductions for Damage or Loss
 * (src/lib/hr/wageCodeReports.ts). Tenant-scoped by businessId.
 */

export const FINE_TYPES = ["FINE", "DAMAGE_LOSS"] as const;
export type FineType = (typeof FINE_TYPES)[number];

const money = { type: Schema.Types.Decimal128, default: "0" };

export const HrFine = defineMasterModel(
  "HrFine",
  {
    code: { type: String, required: true, trim: true, uppercase: true },
    type: { type: String, enum: FINE_TYPES, required: true, default: "FINE" },
    employeeId: { type: Schema.Types.ObjectId, ref: "Employee", required: true },
    /** Date of the act or omission, or of the damage or loss. */
    offenceDate: { type: Date, required: true },
    /** The act or omission fined, or the particulars of the damage or loss. */
    particulars: { type: String, required: true, trim: true },
    showCauseGiven: { type: Boolean, default: false },
    showCauseDate: { type: Date, default: null },
    /** Name of the person in whose presence the employee's explanation was heard. */
    heardInPresenceOf: { type: String, trim: true },
    /** The wage period the fine or deduction is imposed in. */
    wageYear: { type: Number, required: true },
    wageMonth: { type: Number, required: true, min: 1, max: 12 },
    /** Wages payable for that period; 0 = read from the payslip. */
    wagesPayable: money,
    amount: money,
    /** Instalments a damage or loss deduction is recovered in (a fine is never in instalments). */
    instalments: { type: Number, default: 1, min: 1 },
    /** Date the fine was realised, or the last recovery for damage / loss. */
    realisedOn: { type: Date, default: null },
    /** Recovery dates and amounts as entered, e.g. "07-11-2026 ₹500; 07-12-2026 ₹500". */
    recoveryDetails: { type: String, trim: true },
    remarks: { type: String, trim: true },
  },
  { uniqueField: "code", indexes: [{ employeeId: 1 }, { wageYear: 1, wageMonth: 1 }, { type: 1 }] }
);
