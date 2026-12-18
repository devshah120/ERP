"use client";

import { useState } from "react";
import { apiFetch } from "@/lib/api/client";
import ConfirmDialog from "@/components/table/ConfirmDialog";
import { useToast } from "@/components/ui/Toast";
import { apiErrorText } from "@/components/hr/HrKit";
import type { VisitorPassRow } from "./VisitorKit";

export type VisitorAction = "approve" | "reject" | "checkout" | "cancel";

/** Who is acting: the desk (any visitor) or the host (their own visitors, from My Visitors). */
export type VisitorActor = "desk" | "host";

const WORDS: Record<VisitorAction, { title: string; confirm: string; tone: "primary" | "danger"; reason: boolean }> = {
  approve: { title: "Approve", confirm: "Approve", tone: "primary", reason: false },
  reject: { title: "Reject", confirm: "Reject", tone: "danger", reason: true },
  checkout: { title: "Check out", confirm: "Check out", tone: "primary", reason: false },
  cancel: { title: "Cancel", confirm: "Cancel pass", tone: "danger", reason: true },
};

function message(action: VisitorAction, row: VisitorPassRow, actor: VisitorActor): string {
  const group = row.personCount > 1 ? ` (${row.personCount} persons)` : "";
  switch (action) {
    case "approve":
      return actor === "host"
        ? `${row.visitorName}${row.companyName ? ` of ${row.companyName}` : ""}${group} will be let in to meet you.`
        : `Approve on behalf of ${row.hostName}${row.hostHasLogin === false ? "" : " (they will be told)"}: only after confirming with them, e.g. on the phone.`;
    case "reject":
      return actor === "host" ? `${row.visitorName} will not be let in. Tell the desk why.` : `${row.visitorName} will not be let in. Give the reason.`;
    case "checkout":
      return `${row.visitorName}${group} is leaving now. Check their belongings${row.belongings ? ` (${row.belongings})` : ""}${row.badgeNumber ? ` and collect badge ${row.badgeNumber}` : ""}.`;
    case "cancel":
      return `The pass was entered by mistake, or ${row.visitorName} left before ${row.hostName} answered. Give the reason.`;
  }
}

function endpoint(action: VisitorAction, row: VisitorPassRow, actor: VisitorActor) {
  if (actor === "host") return { url: `/api/hr/self/visitors/${row.id}`, body: (r: string) => ({ action, note: r }) };
  if (action === "approve" || action === "reject") return { url: `/api/hr/visitors/${row.id}/decide`, body: (r: string) => ({ action, note: r }) };
  if (action === "checkout") return { url: `/api/hr/visitors/${row.id}/check-out`, body: () => ({}) };
  return { url: `/api/hr/visitors/${row.id}/cancel`, body: (r: string) => ({ reason: r }) };
}

/** Confirms one action on a pass and runs it; `onDone` gets the updated pass. */
export default function VisitorActionDialog({
  row,
  action,
  actor,
  onClose,
  onDone,
}: {
  row: VisitorPassRow;
  action: VisitorAction;
  actor: VisitorActor;
  onClose: () => void;
  onDone: (pass: VisitorPassRow) => void;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const w = WORDS[action];

  async function run(reason?: string) {
    setBusy(true);
    setError(null);
    try {
      const { url, body } = endpoint(action, row, actor);
      const pass = await apiFetch<VisitorPassRow>(url, { method: "POST", body: JSON.stringify(body(reason ?? "")) });
      const done =
        action === "approve" ? `${row.visitorName} approved` : action === "reject" ? `${row.visitorName} rejected` : action === "checkout" ? `${row.visitorName} checked out` : `${row.passNumber} cancelled`;
      toast.success(done, row.passNumber);
      onDone(pass);
    } catch (err) {
      setError(apiErrorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <ConfirmDialog
      title={`${w.title} ${row.passNumber}?`}
      message={message(action, row, actor)}
      confirmLabel={w.confirm}
      cancelLabel="Back"
      tone={w.tone}
      requireReason={w.reason}
      busy={busy}
      error={error}
      onConfirm={run}
      onCancel={onClose}
    />
  );
}
