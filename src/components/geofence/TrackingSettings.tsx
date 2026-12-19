"use client";

import { useEffect, useState, type FormEvent } from "react";
import { apiFetch, ApiError } from "@/lib/api/client";
import { notifyHeld } from "@/lib/approvals/clientHelpers";
import { useAuth } from "@/app/(app)/AuthProvider";
import { useShortcutScope } from "@/lib/shortcuts/ShortcutProvider";
import { useToast } from "@/components/ui/Toast";
import PageHeader from "@/components/ui/PageHeader";
import { ErrorState, SkeletonBlock } from "@/components/ui/States";
import AccessDenied, { isForbidden } from "@/components/ui/AccessDenied";

interface Settings {
  maxAccuracyMeters: number;
  exitBufferMeters: number;
  confirmReadings: number;
  heartbeatMinutes: number;
  distanceFilterMeters: number;
  historyRetentionDays: number;
  trackingLostAfterMinutes: number;
  maxOfflineHours: number;
}

const FIELDS: { key: keyof Settings; label: string; unit: string; min: number; max: number; help: string; group: string }[] = [
  { group: "Detection", key: "maxAccuracyMeters", label: "Ignore readings less accurate than", unit: "m", min: 10, max: 500, help: "A phone indoors often reports ±50–150 m. Readings worse than this never move anyone in or out." },
  { group: "Detection", key: "exitBufferMeters", label: "Exit only this far beyond the boundary", unit: "m", min: 0, max: 500, help: "The hysteresis band: inside means on or within the line, outside means at least this far past it. Stops GPS drift flipping people in and out." },
  { group: "Detection", key: "confirmReadings", label: "Readings in a row to confirm a change", unit: "", min: 1, max: 5, help: "One reading that is certain even allowing for its accuracy confirms at once." },
  { group: "Phone", key: "heartbeatMinutes", label: "Check in at least every", unit: "min", min: 1, max: 60, help: "While the phone doesn't move. Lower is more up to date, higher saves battery." },
  { group: "Phone", key: "distanceFilterMeters", label: "New reading after moving", unit: "m", min: 5, max: 500, help: "How far the phone must move before it takes another reading." },
  { group: "Phone", key: "maxOfflineHours", label: "Accept offline readings up to", unit: "h", min: 1, max: 336, help: "Readings queued on the phone without internet are accepted with their original time, up to this age." },
  { group: "Alerts & privacy", key: "trackingLostAfterMinutes", label: "Alert when a phone is quiet for", unit: "min", min: 0, max: 1440, help: "Within the working hours of the person's geofences. 0 turns the alert off." },
  { group: "Alerts & privacy", key: "historyRetentionDays", label: "Keep the location trail for", unit: "days", min: 0, max: 365, help: "Older readings are deleted automatically. 0 keeps no trail at all: only the live position and the entries / exits." },
];

export default function TrackingSettings() {
  const { hasPermission } = useAuth();
  const toast = useToast();
  const canEdit = hasPermission("hr-geofence-settings.edit");
  const [s, setS] = useState<Settings | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);
  const [sweeping, setSweeping] = useState(false);

  useEffect(() => {
    apiFetch<Settings>("/api/hr/geofences/settings").then(setS).catch(setError);
  }, []);

  async function save(e?: FormEvent) {
    e?.preventDefault();
    if (!s || !canEdit) return;
    setSaving(true);
    try {
      const res = await apiFetch<Settings>("/api/hr/geofences/settings", { method: "PUT", body: JSON.stringify(s) });
      if (notifyHeld(toast, res)) return;
      setS(res);
      toast.success("Tracking settings saved", "Phones pick them up at their next check-in.");
    } catch (err) {
      toast.error("Could not save", err instanceof ApiError ? err.message : undefined);
    } finally {
      setSaving(false);
    }
  }
  useShortcutScope({ onSave: canEdit ? () => save() : undefined });

  async function sweep() {
    setSweeping(true);
    try {
      const r = await apiFetch<{ outside?: number; silent?: number }>("/api/hr/geofences/sweep", { method: "POST", body: "{}" });
      toast.success("Alert check done", `${r.silent ?? 0} quiet phones alerted; ${r.outside ?? 0} people outside checked.`);
    } catch (err) {
      toast.error("Could not run the check", err instanceof ApiError ? err.message : undefined);
    } finally {
      setSweeping(false);
    }
  }

  if (isForbidden(error)) return <AccessDenied detail={(error as Error).message} />;
  if (error) return <ErrorState message={error instanceof ApiError ? error.message : "Could not load the settings."} />;
  if (!s) return <SkeletonBlock lines={8} />;

  const groups = [...new Set(FIELDS.map((f) => f.group))];
  return (
    <form onSubmit={save}>
      <PageHeader
        eyebrow="Geofencing"
        title="Tracking settings"
        description="How phones report their location and how the server turns readings into entries and exits. Applies to every geofence in the workspace."
        actions={
          canEdit && (
            <>
              <button type="button" className="button buttonSecondary" onClick={sweep} disabled={sweeping}>
                {sweeping && <span className="spinner" />} Run alert check now
              </button>
              <button type="submit" className="button buttonPrimary" data-save disabled={saving}>
                {saving && <span className="spinner" />} Save
              </button>
            </>
          )
        }
      />
      {groups.map((g) => (
        <section key={g} className="card" style={{ marginBottom: "1rem" }}>
          <div className="cardHeader">
            <h2 className="cardTitle" style={{ margin: 0 }}>
              {g}
            </h2>
          </div>
          <div className="cardBody gfSettings">
            {FIELDS.filter((f) => f.group === g).map((f) => (
              <div key={f.key} className="gfSettingRow">
                <div>
                  <label htmlFor={`gs-${f.key}`}>
                    <strong>{f.label}</strong>
                  </label>
                  <p className="hrMuted">{f.help}</p>
                </div>
                <div className="gfSettingInput">
                  <input
                    id={`gs-${f.key}`}
                    className="input"
                    type="number"
                    min={f.min}
                    max={f.max}
                    value={s[f.key]}
                    disabled={!canEdit}
                    onChange={(e) => setS({ ...s, [f.key]: Number(e.target.value) })}
                  />
                  {f.unit && <span className="hrMuted">{f.unit}</span>}
                </div>
              </div>
            ))}
          </div>
        </section>
      ))}
      <div className="banner bannerInfo">
        <span>
          Location is personal data. Employees see in the app when tracking is on and which geofences they are assigned to; only people with the Live location monitoring right can see positions, and every change to geofences and these settings is in the audit log.
        </span>
      </div>
    </form>
  );
}
