"use client";

import SimpleListView, { type SimpleListConfig } from "@/components/table/SimpleListView";

const config: SimpleListConfig = {
  title: "All Registers",
  description: "Every shift at every counter, with its takings and whether the cash count matched.",
  apiPath: "/api/pos/registers",
  basePath: "/pos/registers",
  searchPlaceholder: "Search register number or counter…",
  dateFilter: true,
  statusOptions: [
    { value: "OPEN", label: "Open" },
    { value: "CLOSED", label: "Closed" },
  ],
  emptyText: "No registers opened yet",
  columns: [
    { key: "registerNumber", label: "Register", link: true, filter: true },
    { key: "counterName", label: "Counter", filter: true },
    { key: "openedByName", label: "Cashier", filter: true },
    { key: "openedAt", label: "Opened", type: "datetime" },
    { key: "closedAt", label: "Closed", type: "datetime", filter: true },
    { key: "orderCount", label: "Sales", type: "number" },
    { key: "salesTotal", label: "Takings", type: "money" },
    { key: "cashDifference", label: "Cash over / short", type: "money", filter: true },
    { key: "status", label: "Status", type: "status" },
  ],
};

export default function PosRegistersPage() {
  return <SimpleListView config={config} />;
}