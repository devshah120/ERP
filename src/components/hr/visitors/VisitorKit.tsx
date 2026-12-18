"use client";

import { useEffect, useRef, useState } from "react";
import { IconClose, IconImage, IconUpload, IconUser } from "@/components/icons";

/* Shared pieces of the visitor screens: labels, the pass type, the camera. */

export const ID_PROOF_LABELS: Record<string, string> = {
  AADHAAR: "Aadhaar card",
  PAN: "PAN card",
  DRIVING_LICENCE: "Driving licence",
  PASSPORT: "Passport",
  VOTER_ID: "Voter ID",
  COMPANY_ID: "Company ID card",
  OTHER: "Other",
};

export const PURPOSE_LABELS: Record<string, string> = {
  MEETING: "Meeting",
  INTERVIEW: "Interview",
  DELIVERY: "Delivery / courier",
  VENDOR: "Vendor / supplier",
  SERVICE: "Service / maintenance",
  PERSONAL: "Personal",
  OTHER: "Other",
};

/** How a pass's status reads at the gate. */
export const VISITOR_STATUS_LABELS: Record<string, string> = {
  PENDING: "Waiting for host",
  APPROVED: "Inside",
  REJECTED: "Rejected",
  CHECKED_OUT: "Checked out",
  CANCELLED: "Cancelled",
};

export const VISITOR_STATUS_BADGE: Record<string, string> = {
  PENDING: "badge badgeWarning",
  APPROVED: "badge badgeSuccess",
  REJECTED: "badge badgeDanger",
  CHECKED_OUT: "badge badgeNeutral",
  CANCELLED: "badge badgeNeutral",
};

export function VisitorStatus({ status }: { status: string }) {
  return <span className={VISITOR_STATUS_BADGE[status] ?? "badge badgeNeutral"}>{VISITOR_STATUS_LABELS[status] ?? status}</span>;
}

export interface VisitorPassRow {
  id: string;
  passNumber: string;
  status: string;
  firstName: string;
  lastName: string;
  visitorName: string;
  mobile: string;
  email: string;
  companyName: string;
  address: string;
  idProofType: string;
  idProofNumber: string;
  hostEmployeeId: string;
  hostName: string;
  hostCode: string;
  hostDepartment: string;
  purpose: string;
  purposeNote: string;
  personCount: number;
  companions: string;
  vehicleNumber: string;
  belongings: string;
  badgeNumber: string;
  remarks: string;
  checkInAt: string | null;
  expectedOutAt: string | null;
  checkOutAt: string | null;
  checkOutNote: string;
  photoUrl: string | null;
  idProofUrl: string | null;
  decidedAt: string | null;
  decidedByName: string;
  decidedAs: string | null;
  decisionNote: string;
  cancelReason: string;
  createdByName: string;
  createdAt: string | null;
  overstayed: boolean;
  hostHasLogin?: boolean;
}

export interface VisitorSummary {
  pending: number;
  insidePasses: number;
  insidePersons: number;
  todayPasses: number;
  todayPersons: number;
  checkedOutToday: number;
}

/** "18-12-2026 14:05" in the viewer's clock. */
export function fmtDateTime(v: string | null | undefined): string {
  if (!v) return "—";
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return "—";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getDate())}-${p(d.getMonth() + 1)}-${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** "14:05" for today, else the full date and time. */
export function fmtWhen(v: string | null | undefined): string {
  if (!v) return "—";
  const d = new Date(v);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return `Today ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  return fmtDateTime(v);
}

/** Value for <input type="datetime-local"> from a Date, in the viewer's clock. */
export function localInputValue(d: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** "2h 15m" between two times (or until now). */
export function durationText(from: string | null, to: string | null): string {
  if (!from) return "";
  const ms = (to ? new Date(to).getTime() : Date.now()) - new Date(from).getTime();
  if (ms < 0) return "";
  const m = Math.round(ms / 60000);
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m`;
}

/** The visitor's photo, or their initials. */
export function VisitorAvatar({ url, name, size = 40 }: { url: string | null; name: string; size?: number }) {
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase())
    .join("");
  return url ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={url} alt={name} className="vpAvatar" style={{ width: size, height: size }} />
  ) : (
    <span className="vpAvatar vpAvatarEmpty" style={{ width: size, height: size, fontSize: size * 0.38 }} aria-hidden>
      {initials || <IconUser />}
    </span>
  );
}

/** Scales a camera frame down and returns it as a JPEG file. */
function frameToFile(video: HTMLVideoElement, name: string, maxSide = 900): Promise<File | null> {
  const w = video.videoWidth;
  const h = video.videoHeight;
  if (!w || !h) return Promise.resolve(null);
  const scale = Math.min(1, maxSide / Math.max(w, h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  canvas.getContext("2d")?.drawImage(video, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve) => canvas.toBlob((b) => resolve(b ? new File([b], name, { type: "image/jpeg" }) : null), "image/jpeg", 0.85));
}

/**
 * A picture from the camera (webcam at the desk, back camera on a phone) or
 * from a file. `value` is the chosen file; a PDF (ID proofs) shows its name.
 */
export function ImageCapture({
  id,
  label,
  value,
  onChange,
  facingMode = "user",
  allowPdf = false,
  hint,
}: {
  id: string;
  label: string;
  value: File | null;
  onChange: (f: File | null) => void;
  facingMode?: "user" | "environment";
  allowPdf?: boolean;
  hint?: string;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);

  useEffect(() => {
    if (!value || !value.type.startsWith("image/")) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setPreview(null);
      return;
    }
    const url = URL.createObjectURL(value);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [value]);

  useEffect(() => {
    if (stream && videoRef.current) {
      videoRef.current.srcObject = stream;
      videoRef.current.play().catch(() => undefined);
    }
    return () => stream?.getTracks().forEach((t) => t.stop());
  }, [stream]);

  async function openCamera() {
    setError(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setError("This browser can't use the camera here (it needs HTTPS). Upload a picture instead.");
      return;
    }
    try {
      setStream(await navigator.mediaDevices.getUserMedia({ video: { facingMode, width: { ideal: 1280 } }, audio: false }));
    } catch {
      setError("The camera could not be opened. Allow camera access in the browser, or upload a picture instead.");
    }
  }

  async function capture() {
    if (!videoRef.current) return;
    const f = await frameToFile(videoRef.current, `${id}.jpg`);
    if (f) onChange(f);
    setStream(null);
  }

  return (
    <div className="vpCapture">
      <span className="vpCaptureLabel">
        {label}
        {hint && <span className="hint"> · {hint}</span>}
      </span>
      <div className="vpCaptureFrame">
        {stream ? (
          <video ref={videoRef} className="vpCaptureMedia" playsInline muted />
        ) : preview ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={preview} alt={label} className="vpCaptureMedia" />
        ) : value ? (
          <span className="vpCaptureEmpty">
            <IconImage /> {value.name}
          </span>
        ) : (
          <span className="vpCaptureEmpty">
            <IconImage /> No picture yet
          </span>
        )}
      </div>
      <div className="vpCaptureActions">
        {stream ? (
          <>
            <button type="button" className="button buttonPrimary buttonSm" onClick={capture}>
              Capture
            </button>
            <button type="button" className="button buttonGhost buttonSm" onClick={() => setStream(null)}>
              Close camera
            </button>
          </>
        ) : (
          <>
            <button type="button" className="button buttonSecondary buttonSm" onClick={openCamera}>
              {value ? "Retake" : "Take photo"}
            </button>
            <button type="button" className="button buttonGhost buttonSm" onClick={() => fileRef.current?.click()}>
              <IconUpload /> Upload
            </button>
            {value && (
              <button type="button" className="button buttonGhost buttonSm" onClick={() => onChange(null)} aria-label={`Remove ${label}`}>
                <IconClose />
              </button>
            )}
          </>
        )}
        <input
          ref={fileRef}
          id={id}
          type="file"
          hidden
          accept={allowPdf ? "image/jpeg,image/png,application/pdf" : "image/jpeg,image/png"}
          onChange={(e) => {
            const f = e.target.files?.[0] ?? null;
            e.target.value = "";
            if (f) onChange(f);
          }}
        />
      </div>
      {error && <span className="fieldError">{error}</span>}
    </div>
  );
}
