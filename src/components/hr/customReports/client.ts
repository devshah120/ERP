"use client";

import { ApiError, refreshSession } from "@/lib/api/client";
import { trackActivity } from "@/lib/api/activity";
import { formatMoney, formatQuantity } from "@/lib/format/number";
import { monthText, type FieldType, type ReportConfig } from "@/lib/hr/customReports/types";

/** Posts the report and saves the file the server sends back (Excel, CSV or PDF), with the loading bar showing. */
export function downloadReport(url: string, init: RequestInit | null, fallbackName: string): Promise<void> {
  return trackActivity(() => download(url, init, fallbackName));
}

async function download(url: string, init: RequestInit | null, fallbackName: string): Promise<void> {
  const send = () => fetch(url, { ...(init ?? {}), credentials: "include", headers: init?.body ? { "Content-Type": "application/json" } : undefined });
  let res = await send();
  if (res.status === 401 && (await refreshSession())) res = await send();
  if (!res.ok) {
    let message = "Could not download the report";
    try {
      const body = await res.json();
      message = body.message ?? message;
    } catch {
      /* not JSON */
    }
    throw new ApiError(message, "DOWNLOAD_FAILED", undefined, res.status);
  }
  const blob = await res.blob();
  const name = /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") ?? "")?.[1] ?? fallbackName;
  const href = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = href;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}

export function exportConfig(config: ReportConfig, format: "xlsx" | "csv" | "pdf") {
  return downloadReport("/api/hr/custom-reports/export", { method: "POST", body: JSON.stringify({ config, format }) }, `report.${format}`);
}

/** A value as the table shows it. */
export function formatValue(v: unknown, type: FieldType): string {
  if (v === null || v === undefined || v === "") return "";
  if (type === "money") return formatMoney(String(v));
  if (type === "number") return /^-?\d+(\.\d+)?$/.test(String(v)) ? formatQuantity(String(v)) : String(v);
  if (type === "boolean") return v === true || v === "true" ? "Yes" : "No";
  if (type === "date" && /^\d{4}-\d{2}-\d{2}/.test(String(v))) {
    const s = String(v);
    return `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}`;
  }
  if (type === "month" && /^\d{4}-\d{2}$/.test(String(v))) return monthText({ year: Number(String(v).slice(0, 4)), month: Number(String(v).slice(5)) });
  return String(v);
}

export const isNumeric = (t: FieldType) => t === "money" || t === "number";
