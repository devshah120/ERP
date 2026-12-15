"use client";

import Decimal from "decimal.js";
import { formatMoney } from "@/lib/format/number";
import type { PayslipResult } from "@/lib/hr/payrollMath";
import { headsTotal, type PreviewRules, type SalaryPreview } from "@/lib/hr/salaryForm";
import { BUILT_IN_HEADS, COMPONENT_FIELD, COMPONENT_LABELS, normalizeExtraHeads, orderHeads } from "@/lib/hr/salaryStructureMath";

/*
 * The employee form's salary as one sheet: the structure's earnings on the
 * left, the month's deductions on the right, totals side by side and the net
 * payable under them. Deductions come from the payroll's own maths
 * (previewPayslip → computePayslip), so they are what the payslip will show
 * for a full month without loss of pay, loans or one-off pay.
 */

interface Row {
  key: string;
  label: string;
  /** How the amount is worked out, or why nothing is deducted. */
  note?: string;
  amount: Decimal | null;
}

const NOT_IN_STRUCTURE = "Not in this structure";
const pct = (rate: Decimal.Value) => `${new Decimal(rate || 0).times(100).toDecimalPlaces(2).toString()}%`;
const fmt = (d: Decimal) => formatMoney(d.toFixed(2), d.isInteger() ? 0 : 2);

export default function SalaryBreakdown({
  state,
  salary,
  rules,
  rulesError,
  payslip,
  headName,
}: {
  /** The form as shown: typed values with the heads split by the structure. */
  state: Record<string, unknown>;
  salary: SalaryPreview;
  /** null while loading (or when it couldn't be loaded: see `rulesError`). */
  rules: PreviewRules | null;
  rulesError: string | null;
  payslip: PayslipResult | null;
  /** An added head's name by code. */
  headName: (code: string) => string;
}) {
  const builtInLabel = (code: (typeof BUILT_IN_HEADS)[number]) => rules?.rules.heads?.[code]?.label || COMPONENT_LABELS[code];

  // Earnings: the structure's heads (and any head that still holds an amount), in the structure's line order.
  const listed: (Row & { code: string })[] = [];
  for (const code of BUILT_IN_HEADS) {
    const field = COMPONENT_FIELD[code];
    const amount = amountOf(state[field]);
    const rule = salary.rules[field];
    if (rule === NOT_IN_STRUCTURE && amount.isZero()) continue;
    listed.push({ key: field, code, label: builtInLabel(code), note: rule, amount });
  }
  const extras = new Map(normalizeExtraHeads(state.extraHeads).map((h) => [h.code, h.amount]));
  for (const code of new Set([...Object.keys(salary.extraRules), ...extras.keys()])) {
    listed.push({ key: `x-${code}`, code, label: headName(code), note: salary.extraRules[code] ?? NOT_IN_STRUCTURE, amount: extras.get(code) ?? new Decimal(0) });
  }
  const earnings: Row[] = orderHeads(listed, salary.order);
  const gross = headsTotal(state);

  const line = (code: string) => payslip?.deductions.find((l) => l.code === code)?.amount ?? null;
  const r = rules?.rules;
  const deductions: Row[] = r
    ? [
        {
          key: "PF",
          label: "PF (employee)",
          amount: line("PF"),
          note: !state.pfApplicable ? "Not ticked below" : !r.pfEnabled ? "Off in PF Settings" : line("PF") ? `${pct(r.pfEmployeeRate)} of ₹${fmt(payslip!.pfWages)}` : "No PF wages",
        },
        {
          key: "ESI",
          label: "ESI (employee)",
          amount: line("ESI"),
          note: !state.esiApplicable
            ? "Not ticked below"
            : !r.esiEnabled
              ? "Off in ESIC Settings"
              : line("ESI")
                ? `${pct(r.esiEmployeeRate)} of ₹${fmt(payslip!.esiWages)}`
                : `${r.esiOn === "BASIC" ? "Basic" : "Gross"} above ₹${fmt(new Decimal(r.esiGrossLimit))}`,
        },
        {
          key: "PT",
          label: "Professional tax",
          amount: line("PT"),
          note: !state.ptApplicable ? "Not ticked below" : r.ptSlabs.length > 0 ? "By PT slab" : "Fixed, per month",
        },
        { key: "TDS", label: "Income tax (TDS)", amount: line("TDS"), note: line("TDS") ? "Per month" : "None" },
      ]
    : [];
  const totalDeductions = payslip?.totalDeductions ?? null;
  const net = payslip?.netPay ?? null;
  const employer = payslip?.employerContributions ?? [];
  const employerTotal = employer.reduce((t, l) => t.plus(l.amount), new Decimal(0));

  // Pad the shorter side so both totals sit on the same line, as on a salary sheet.
  const rows = Math.max(earnings.length, deductions.length, 1);
  const pad = (n: number) =>
    Array.from({ length: Math.max(0, rows - n) }, (_, i) => (
      <tr key={`pad-${i}`} aria-hidden className="salarySheetPad">
        <td>&nbsp;</td>
        <td />
      </tr>
    ));

  return (
    <div className="fieldSpanFull salarySheet" data-field="salaryBreakdown">
      <div className="salarySheetCols">
        <table className="salarySheetTable">
          <thead>
            <tr>
              <th>Earning component</th>
              <th>Per month (₹)</th>
            </tr>
          </thead>
          <tbody>
            {earnings.length === 0 ? (
              <tr>
                <td colSpan={2} className="hint">
                  This structure has no heads
                </td>
              </tr>
            ) : (
              earnings.map((row) => (
                <tr key={row.key}>
                  <td>
                    {row.label}
                    {row.note && <span className="salarySheetNote">{row.note}</span>}
                  </td>
                  <td>{fmt(row.amount ?? new Decimal(0))}</td>
                </tr>
              ))
            )}
            {pad(Math.max(earnings.length, 1))}
          </tbody>
          <tfoot>
            <tr>
              <td>Gross earnings</td>
              <td>{fmt(gross)}</td>
            </tr>
          </tfoot>
        </table>

        <table className="salarySheetTable">
          <thead>
            <tr>
              <th>Deduction component</th>
              <th>Per month (₹)</th>
            </tr>
          </thead>
          <tbody>
            {!r ? (
              <tr>
                <td colSpan={2} className={rulesError ? "fieldError" : "hint"}>
                  {rulesError ? `Deductions can't be shown: ${rulesError}` : "Working out deductions…"}
                </td>
              </tr>
            ) : (
              deductions.map((row) => (
                <tr key={row.key} className={row.amount ? undefined : "salarySheetNil"}>
                  <td>
                    {row.label}
                    {row.note && <span className="salarySheetNote">{row.note}</span>}
                  </td>
                  <td>{row.amount ? fmt(row.amount) : "—"}</td>
                </tr>
              ))
            )}
            {pad(r ? deductions.length : 1)}
          </tbody>
          <tfoot>
            <tr>
              <td>Total deductions</td>
              <td>{totalDeductions ? fmt(totalDeductions) : "—"}</td>
            </tr>
          </tfoot>
        </table>
      </div>

      <div className="salarySheetNet">
        <div>
          <span className="salarySheetNetLabel">Net payable</span>
          <span className="salarySheetNote">Gross earnings − total deductions, for a full month without loss of pay</span>
        </div>
        <strong>{net ? `₹${fmt(net)}` : "—"}</strong>
      </div>

      {employer.length > 0 && (
        <p className="hint salarySheetEmployer">
          Employer&apos;s share, paid on top and not deducted from pay: {employer.map((l) => `${l.label} ₹${fmt(l.amount)}`).join(" · ")} · Cost to company ₹{fmt(gross.plus(employerTotal))}
        </p>
      )}
      <p className="hint salarySheetEmployer">Loan or advance instalments, loss of pay and one-off pay are worked out when payroll runs.</p>
    </div>
  );
}

function amountOf(v: unknown): Decimal {
  const s = String(v ?? "").trim();
  return /^-?\d+(\.\d+)?$/.test(s) ? new Decimal(s) : new Decimal(0);
}
