"use client";

import { useEffect, useState } from "react";
import { apiFetch } from "@/lib/api/client";
import ConfirmDialog from "@/components/table/ConfirmDialog";
import Modal from "@/components/ui/Modal";

interface Group {
  label: string;
  count: number;
  names: string[];
}
interface Impact {
  blockers: string[];
  advice: string;
  optional: Group[];
  cascade: Group[];
  detach: Group[];
}

const listed = (g: Group) => (g.names.length ? ` (${g.names.join(", ")}${g.count > g.names.length ? "…" : ""})` : "");

/**
 * Delete confirmation that first asks what the record is linked to. With
 * nothing linked it is the ordinary confirmation; otherwise it lists what
 * stops the delete, what goes with it and what is only unlinked.
 */
export default function DeleteDialog({
  recordUrl,
  title,
  message,
  busy,
  error,
  onCancel,
  onConfirm,
}: {
  /** The record's API path, e.g. /api/masters/hr-contractors/:id. Omit (bulk delete) for the plain confirmation. */
  recordUrl?: string;
  title: string;
  message: string;
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onConfirm: (cascade: boolean) => void;
}) {
  const [impact, setImpact] = useState<Impact | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [cascade, setCascade] = useState(false);

  useEffect(() => {
    if (!recordUrl) return;
    let cancelled = false;
    apiFetch<Impact>(`${recordUrl}/impact`)
      .then((r) => !cancelled && setImpact(r))
      // No preview (e.g. a screen without one): the server still checks on delete.
      .catch(() => !cancelled && setUnavailable(true));
    return () => {
      cancelled = true;
    };
  }, [recordUrl]);

  // Until the check has answered, Delete stays off, so nobody confirms before seeing what is linked.
  if (recordUrl && !impact && !unavailable) {
    return (
      <Modal
        title={title}
        onClose={onCancel}
        saveKey={false}
        footer={
          <>
            <button type="button" className="button buttonSecondary" onClick={onCancel}>
              Cancel
            </button>
            <button type="button" className="button buttonDanger" disabled>
              <span className="spinner" /> Delete
            </button>
          </>
        }
      >
        <p className="hrMuted">Checking what this is linked to…</p>
      </Modal>
    );
  }

  const linked = impact && (impact.blockers.length || impact.optional.length || impact.cascade.length || impact.detach.length);
  if (!impact || !linked) {
    return <ConfirmDialog title={title} message={message} confirmLabel="Delete" busy={busy} error={error} onCancel={onCancel} onConfirm={() => onConfirm(false)} />;
  }

  const waitingForChoice = impact.optional.length > 0 && !cascade;
  const blocked = impact.blockers.length > 0 || waitingForChoice;

  return (
    <Modal
      title={title}
      onClose={onCancel}
      saveKey={false}
      busy={busy}
      footer={
        <>
          <button type="button" className="button buttonSecondary" onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="button buttonDanger" onClick={() => onConfirm(cascade)} disabled={busy || blocked}>
            {busy && <span className="spinner" />} Delete
          </button>
        </>
      }
    >
      {error && (
        <div className="banner bannerError" role="alert" style={{ marginBottom: "0.75rem" }}>
          <span>{error}</span>
        </div>
      )}
      {impact.blockers.length > 0 && (
        <div className="banner bannerError" style={{ marginBottom: "0.75rem", display: "block" }}>
          <strong>Can&apos;t delete yet:</strong>
          <ul style={{ margin: "0.25rem 0 0.25rem 1.1rem" }}>
            {impact.blockers.map((b) => (
              <li key={b}>{b}</li>
            ))}
          </ul>
          <span>{impact.advice}</span>
        </div>
      )}
      {impact.optional.map((g) => (
        <div key={g.label} style={{ marginBottom: "0.75rem" }}>
          <p>
            {g.count} {g.label}
            {listed(g)}
          </p>
          <label className="checkboxRow">
            <input type="checkbox" checked={cascade} onChange={(e) => setCascade(e.target.checked)} />
            {g.count === 1 ? "Delete it too" : `Delete these ${g.count} too`}
          </label>
        </div>
      ))}
      {impact.cascade.map((g) => (
        <p key={g.label} style={{ marginBottom: "0.5rem" }}>
          <strong>Will also be deleted:</strong> {g.count} {g.label}
          {listed(g)}
        </p>
      ))}
      {impact.detach.map((g) => (
        <p key={g.label} style={{ marginBottom: "0.5rem" }}>
          <strong>Stay, with only the link removed:</strong> {g.count} {g.label}
          {listed(g)}
        </p>
      ))}
      {!impact.blockers.length && <p className="hrMuted">Anything deleted here can be restored from Recover.</p>}
    </Modal>
  );
}
