"use client";

import SimpleListView, { type SimpleListConfig } from "@/components/table/SimpleListView";
import { formatMoney } from "@/lib/format/number";

const config: SimpleListConfig = {
  title: "Expenses",
  description: "Rent, salaries, utilities and petty cash. Each one posts to the ledger as it is recorded.",
  apiPath: "/api/expenses",
  basePath: "/expenses",
  create: { label: "Record expense", href: "/expenses/new", permission: "expenses.create" },
  searchPlaceholder: "Search number, payee, head…",
  dateFilter: true,
  statusOptions: [
    { value: "POSTED", label: "Posted" },
    { value: "CANCELLED", label: "Cancelled" },
  ],
  emptyText: "No expenses recorded yet",
  columns: [
    { key: "expenseNumber", label: "Expense No", link: true, filter: true },
    { key: "expenseDate", label: "Date", type: "date" },
    { key: "expenseAccountName", label: "Expense head", filter: true },
    { key: "payee", label: "Paid to", filter: true },
    { key: "paidFromAccountName", label: "Paid from", filter: true },
    { key: "paymentMode", label: "Mode", filter: [
        { value: "CASH", label: "Cash" },
        { value: "BANK", label: "Bank" },
        { value: "UPI", label: "UPI" },
        { value: "CARD", label: "Card" },
        { value: "CHEQUE", label: "Cheque" },
      ] },
    { key: "totalAmount", label: "Amount", type: "money", filter: true },
    { key: "status", label: "Status", type: "status" },
  ],
  summary: (r) => (
    <span className="activeFilterNote">
      Total of posted expenses matching these filters: <strong>{formatMoney(String(r.totalAmount ?? "0"))}</strong>
    </span>
  ),
};

export default function ExpensesPage() {
  return <SimpleListView config={config} />;
}
