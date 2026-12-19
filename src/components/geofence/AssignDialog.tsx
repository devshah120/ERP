"use client";

import { useEffect, useState } from "react";
import { apiFetch, ApiError } from "@/lib/api/client";
import { notifyHeld } from "@/lib/approvals/clientHelpers";
import Modal from "@/components/ui/Modal";
import { useToast } from "@/components/ui/Toast";
import EmployeePicker from "./EmployeePicker";
import type { Options } from "./shared";

/** Assign more employees to a geofence; those already on it are shown ticked and locked. */
export default function AssignDialog({ geofence, options, onClose, onDone }: { geofence: { id: string; name: string }; options: Options; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [assigned, setAssigned] = useState<Set<string> | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    apiFetch<{ employeeId: string }[]>(`/api/hr/geofences/${geofence.id}/assignments`)
      .then((rows) => setAssigned(new Set(rows.map((r) => r.employeeId))))
      .catch(() => setAssigned(new Set()));
  }, [geofence.id]);

  async function save() {
    if (!picked.size) return;
    setBusy(true);
    try {
      const r = await apiFetch<{ added: number }>(`/api/hr/geofences/${geofence.id}/assignments`, { method: "POST", body: JSON.stringify({ employeeIds: [...picked] }) });
      if (!notifyHeld(toast, r)) toast.success(`${r.added} assigned to ${geofence.name}`, "Their app starts tracking this geofence the next time it checks in.");
      onDone();
      onClose();
    } catch (err) {
      toast.error("Could not assign", err instanceof ApiError ? err.message : undefined);
      setBusy(false);
    }
  }

  return (
    <Modal
      title={`Assign employees to ${geofence.name}`}
      subtitle="Only people with an app login can be tracked; the others are listed so you can give them access first."
      onClose={onClose}
      busy={busy}
      width="40rem"
      footer={
        <>
          <button type="button" className="button buttonGhost" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="button" className="button buttonPrimary" onClick={save} disabled={busy || !picked.size}>
            {busy && <span className="spinner" />} Assign {picked.size || ""}
          </button>
        </>
      }
    >
      {assigned ? <EmployeePicker options={options} value={picked} onChange={setPicked} disabledIds={assigned} /> : <div className="hrMuted">Loading…</div>}
    </Modal>
  );
}
