import type { ClientSession } from "mongoose";
import Decimal from "decimal.js";
import { Voucher } from "@/models/Voucher";
import { postVoucher, reverseVoucherFor, type PostingEntry } from "@/lib/accounting/posting";
import { ensureChartOfAccounts } from "@/lib/accounting/chartOfAccounts";
import type { AuthContext } from "@/lib/auth/context";
import { toDay } from "./calendar";
import { alreadyPosted, guarded, payrollAccountingOn } from "./payrollPosting";
import { monthLabel, type AnyDoc } from "./common";

/*
 * Labour payroll into the general ledger, for workspaces that have ERP and a
 * chart of accounts (as payrollPosting.ts does for employees).
 *
 *   Approve   Dr Contract Labour Wages (wages + overtime + incentive)
 *               Cr Recoveries from Employees (deductions)
 *               Cr Contract Labour Payable (net)
 *   Pay       Dr Contract Labour Payable  /  Cr Bank or Cash
 *   Cancel    the approval entry is reversed
 */

const ACCRUAL = "LABOUR_PAYROLL";
const PAYMENT = "LABOUR_PAYROLL_PAYMENT";

const d = (v: unknown) => new Decimal(v ? String(v) : "0");

type Posted = { voucher: AnyDoc | null; skipped?: string };

export async function postLabourAccrual(ctx: AuthContext, run: AnyDoc, session: ClientSession): Promise<Posted> {
  if (!(await payrollAccountingOn(ctx, session))) return { voucher: null };
  if (await alreadyPosted(ctx.businessId, ACCRUAL, run._id, session)) return { voucher: null };
  await ensureChartOfAccounts(ctx.businessId, ctx.userId, session);
  const entries: PostingEntry[] = [
    { role: "LABOUR_EXPENSE", debit: d(run.totalGross), narration: "Wages, overtime and incentive" },
    { role: "SALARY_RECOVERIES", credit: d(run.totalDeductions), narration: "Recovered from workers" },
    { role: "LABOUR_PAYABLE", credit: d(run.totalNet), narration: run.contractor?.name },
  ];
  return guarded(() =>
    postVoucher({
      businessId: ctx.businessId,
      userId: ctx.userId,
      voucherType: "JOURNAL",
      voucherDate: new Date(Date.UTC(run.year, run.month, 0)),
      entries,
      narration: `Labour wages ${run.runNumber}: ${run.contractor?.name}, ${monthLabel(run.month, run.year)}`,
      referenceNumber: run.runNumber,
      source: { type: ACCRUAL, id: run._id, number: run.runNumber },
      session,
    })
  );
}

/** Only after the approval entry exists, so the payable it clears is there. */
export async function postLabourPayment(ctx: AuthContext, run: AnyDoc, session: ClientSession): Promise<Posted> {
  if (!(await payrollAccountingOn(ctx, session))) return { voucher: null };
  const accrued = await Voucher.exists({ businessId: ctx.businessId, sourceType: ACCRUAL, sourceId: run._id, status: "POSTED" }).session(session);
  if (!accrued || (await alreadyPosted(ctx.businessId, PAYMENT, run._id, session))) return { voucher: null };
  const net = d(run.totalNet);
  return guarded(() =>
    postVoucher({
      businessId: ctx.businessId,
      userId: ctx.userId,
      voucherType: "PAYMENT",
      voucherDate: toDay(run.paidAt),
      entries: [
        { role: "LABOUR_PAYABLE", debit: net, narration: run.contractor?.name },
        { role: run.paymentMode === "CASH" ? "CASH" : "BANK", credit: net, narration: "Labour wages paid" },
      ],
      narration: `Labour wages paid to ${run.contractor?.name} for ${monthLabel(run.month, run.year)}${run.paymentReference ? `, ref ${run.paymentReference}` : ""}`,
      referenceNumber: run.paymentReference || run.runNumber,
      source: { type: PAYMENT, id: run._id, number: run.runNumber },
      session,
    })
  );
}

export function reverseLabourAccrual(ctx: AuthContext, run: AnyDoc, reason: string, session: ClientSession) {
  return reverseVoucherFor({ businessId: ctx.businessId, userId: ctx.userId, sourceType: ACCRUAL, sourceId: run._id, reason, session });
}

/** The run's voucher numbers, and whether one is missing because the books were not ready at the time. */
export async function labourVoucherState(ctx: AuthContext, run: AnyDoc) {
  if (!(await payrollAccountingOn(ctx))) return { enabled: false, accrual: null, payment: null, missing: false };
  const rows = await Voucher.find(
    { businessId: ctx.businessId, sourceId: run._id, sourceType: { $in: [ACCRUAL, PAYMENT] } },
    { voucherNumber: 1, sourceType: 1 }
  ).lean<AnyDoc[]>();
  const number = (type: string): string | null => rows.find((v) => v.sourceType === type)?.voucherNumber ?? null;
  const accrual = number(ACCRUAL);
  const payment = number(PAYMENT);
  const accrualDue = ["APPROVED", "PAID"].includes(run.status) && d(run.totalGross).gt(0);
  const paymentDue = run.status === "PAID" && d(run.totalNet).gt(0);
  return { enabled: true, accrual, payment, missing: (accrualDue && !accrual) || (paymentDue && !payment) };
}
