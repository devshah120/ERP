"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { apiFetch } from "@/lib/api/client";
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
  city: string;
  state: string;
  pincode: string;
  country: string;
  fullAddress: string;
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
  /** Signatures copied onto the pass: the desk's when entered, the approver's when approved. */
  securitySignUrl: string | null;
  hostSignUrl: string | null;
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

function SignLine({ url, caption, name }: { url: string | null; caption: string; name?: string }) {
  return (
    <div className="vpSignSlot">
      <div className="vpSignInk">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {url && <img src={url} alt={`${caption} signature`} />}
      </div>
      <span className="vpSignCaption">
        {caption}
        {name && <small>{name}</small>}
      </span>
    </div>
  );
}

/** The pass the visitor carries (printed by the desk). */
export function VisitorPassCard({ pass, businessName }: { pass: VisitorPassRow; businessName: string }) {
  const approver = pass.decidedAt && pass.status !== "REJECTED";
  return (
    <article className="vpPass" aria-label="Visitor pass">
      <header className="vpPassHead">
        <div>
          <div className="vpPassCompany">{businessName}</div>
          <div className="vpPassTitle">VISITOR PASS</div>
        </div>
        <div className="vpPassNo">{pass.passNumber}</div>
      </header>
      <div className="vpPassBody">
        <VisitorAvatar url={pass.photoUrl} name={pass.visitorName} size={112} />
        <div className="vpPassFields">
          <div className="vpPassName">{pass.visitorName}</div>
          {pass.companyName && <div className="vpPassSub">{pass.companyName}</div>}
          <dl>
            <dt>To meet</dt>
            <dd>
              {pass.hostName}
              {pass.hostDepartment ? `, ${pass.hostDepartment}` : ""}
            </dd>
            <dt>Purpose</dt>
            <dd>{[PURPOSE_LABELS[pass.purpose] ?? pass.purpose, pass.purposeNote].filter(Boolean).join(": ")}</dd>
            <dt>Persons</dt>
            <dd>{pass.personCount}</dd>
            <dt>In</dt>
            <dd>{fmtDateTime(pass.checkInAt)}</dd>
            {pass.expectedOutAt && (
              <>
                <dt>Valid till</dt>
                <dd>{fmtDateTime(pass.expectedOutAt)}</dd>
              </>
            )}
            {pass.badgeNumber && (
              <>
                <dt>Badge</dt>
                <dd>{pass.badgeNumber}</dd>
              </>
            )}
          </dl>
        </div>
      </div>
      <footer className="vpPassSign">
        <SignLine url={null} caption="Visitor" />
        <SignLine url={pass.securitySignUrl} caption="Security" name={pass.createdByName} />
        <SignLine
          url={approver ? pass.hostSignUrl : null}
          caption={approver && pass.decidedAs === "DESK" ? "Approved at desk" : "Host"}
          name={approver ? pass.decidedByName : pass.hostName}
        />
      </footer>
      <div className="vpPassNote">Wear this pass at all times and return it at the gate on the way out.</div>
    </article>
  );
}

/** Everything recorded about the visit, as a definition list. `idProofUrl` is only present for the desk. */
export function VisitorDetails({ pass }: { pass: VisitorPassRow }) {
  return (
    <dl className="vpDetails">
      <dt>Pass no.</dt>
      <dd className="cellMono">{pass.passNumber}</dd>
      <dt>Status</dt>
      <dd>
        <VisitorStatus status={pass.status} />
      </dd>
      <dt>Visitor</dt>
      <dd>{pass.visitorName}</dd>
      <dt>Company</dt>
      <dd>{pass.companyName || "—"}</dd>
      <dt>Mobile</dt>
      <dd>{pass.mobile || "—"}</dd>
      <dt>Email</dt>
      <dd>{pass.email || "—"}</dd>
      <dt>Address</dt>
      <dd>{pass.fullAddress || "—"}</dd>
      <dt>ID proof</dt>
      <dd>
        {ID_PROOF_LABELS[pass.idProofType] ?? pass.idProofType} · {pass.idProofNumber || "—"}
        {pass.idProofUrl && (
          <>
            {" "}
            ·{" "}
            <a href={pass.idProofUrl} target="_blank" rel="noreferrer" className="textLink">
              View scan
            </a>
          </>
        )}
      </dd>
      <dt>To meet</dt>
      <dd>{[pass.hostName, pass.hostCode, pass.hostDepartment].filter(Boolean).join(" · ")}</dd>
      <dt>Purpose</dt>
      <dd>{[PURPOSE_LABELS[pass.purpose] ?? pass.purpose, pass.purposeNote].filter(Boolean).join(": ")}</dd>
      <dt>Persons</dt>
      <dd>
        {pass.personCount}
        {pass.companions ? ` (with ${pass.companions})` : ""}
      </dd>
      <dt>Check in</dt>
      <dd>{fmtDateTime(pass.checkInAt)}</dd>
      <dt>Expected out</dt>
      <dd>{fmtDateTime(pass.expectedOutAt)}</dd>
      <dt>Vehicle</dt>
      <dd>{pass.vehicleNumber || "—"}</dd>
      <dt>Belongings</dt>
      <dd>{pass.belongings || "—"}</dd>
      <dt>Badge</dt>
      <dd>{pass.badgeNumber || "—"}</dd>
      <dt>Remarks</dt>
      <dd>{pass.remarks || "—"}</dd>
      <dt>Entered by</dt>
      <dd>
        {pass.createdByName || "—"} · {fmtDateTime(pass.createdAt)}
      </dd>
      {pass.decidedAt && (
        <>
          <dt>{pass.status === "REJECTED" ? "Rejected by" : "Approved by"}</dt>
          <dd>
            {pass.decidedByName}
            {pass.decidedAs === "DESK" ? " at the desk, for the host" : ""} · {fmtDateTime(pass.decidedAt)}
            {pass.decisionNote && <div className="hrMuted">{pass.decisionNote}</div>}
          </dd>
        </>
      )}
      {pass.cancelReason && (
        <>
          <dt>Cancelled</dt>
          <dd>{pass.cancelReason}</dd>
        </>
      )}
      {pass.checkOutAt && (
        <>
          <dt>Checked out</dt>
          <dd>
            {fmtDateTime(pass.checkOutAt)} · {durationText(pass.checkInAt, pass.checkOutAt)} inside
            {pass.checkOutNote && <div className="hrMuted">{pass.checkOutNote}</div>}
          </dd>
        </>
      )}
    </dl>
  );
}

/** A reminder, for someone about to sign passes, that they have no signature yet. */
export function SignatureReminder({ action }: { action: string }) {
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    let cancelled = false;
    apiFetch<{ hasSignature: boolean }>("/api/auth/signature?info=1", undefined, { background: true })
      .then((r) => !cancelled && setMissing(!r.hasSignature))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);
  if (!missing) return null;
  return (
    <div className="banner bannerInfo vpNoPrint" style={{ marginBottom: "1rem" }}>
      <span>
        You have no signature yet, so passes you {action} will have a blank signature line.{" "}
        <Link href="/my-signature" className="textLink">
          Set your signature
        </Link>
      </span>
    </div>
  );
}
