"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { apiFetch, ApiError } from "@/lib/api/client";
import { useAuth } from "@/app/(app)/AuthProvider";
import { useShortcutScope } from "@/lib/shortcuts/ShortcutProvider";
import { useToast } from "@/components/ui/Toast";
import { ErrorState, SkeletonBlock } from "@/components/ui/States";
import AccessDenied, { isForbidden } from "@/components/ui/AccessDenied";
import { apiErrorText } from "@/components/hr/HrKit";
import {
  ID_PROOF_LABELS,
  PURPOSE_LABELS,
  VisitorAvatar,
  VisitorStatus,
  durationText,
  fmtDateTime,
  type VisitorPassRow,
} from "@/components/hr/visitors/VisitorKit";
import VisitorActionDialog, { type VisitorAction } from "@/components/hr/visitors/VisitorActionDialog";
import { IconArrowLeft, IconCheck, IconClose, IconLogout, IconPrint, IconUpload } from "@/components/icons";

/** While the host hasn't answered, look again this often. */
const POLL_MS = 10_000;

/** One visitor pass: the printable pass the visitor carries, and everything the desk recorded. */
export default function VisitorPassPage() {
  const { id } = useParams<{ id: string }>();
  const { me, hasPermission } = useAuth();
  const toast = useToast();
  const [pass, setPass] = useState<VisitorPassRow | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [acting, setActing] = useState<VisitorAction | null>(null);
  const [uploading, setUploading] = useState<"photo" | "id-proof" | null>(null);
  const photoRef = useRef<HTMLInputElement>(null);
  const idRef = useRef<HTMLInputElement>(null);

  const load = useCallback(
    async (background = false) => {
      try {
        setPass(await apiFetch<VisitorPassRow>(`/api/hr/visitors/${id}`, undefined, { background }));
        setError(null);
      } catch (err) {
        if (!background) setError(err);
      }
    },
    [id]
  );

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  const waiting = pass?.status === "PENDING";
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(() => {
      if (document.visibilityState === "visible") load(true);
    }, POLL_MS);
    return () => clearInterval(t);
  }, [waiting, load]);

  useShortcutScope({ onPrint: () => window.print(), onRefresh: () => load() });

  async function upload(kind: "photo" | "id-proof", file: File | undefined) {
    if (!file || !pass) return;
    setUploading(kind);
    try {
      const body = new FormData();
      body.set("file", file);
      await apiFetch(`/api/hr/visitors/${pass.id}/${kind}`, { method: "POST", body });
      toast.success(kind === "photo" ? "Photo saved" : "ID proof saved", pass.passNumber);
      load();
    } catch (err) {
      toast.error("Upload failed", apiErrorText(err));
    } finally {
      setUploading(null);
    }
  }

  if (isForbidden(error)) return <AccessDenied detail={(error as Error).message} />;
  if (error) return <ErrorState message={error instanceof ApiError ? error.message : "Could not load the visitor pass."} onRetry={() => load()} />;
  if (!pass) return <SkeletonBlock lines={10} />;

  const open = pass.status === "PENDING" || pass.status === "APPROVED";
  const canCreate = hasPermission("hr-visitors.create");
  const canApprove = hasPermission("hr-visitors.approve");
  const canCheckout = hasPermission("hr-visitors.checkout");
  const canCancel = hasPermission("hr-visitors.cancel");

  return (
    <>
      <div className="printToolbar">
        <div style={{ display: "flex", alignItems: "center", gap: "0.75rem", flexWrap: "wrap" }}>
          <Link href="/hr/visitors" className="button buttonGhost buttonSm">
            <IconArrowLeft /> Visitor passes
          </Link>
          <strong>{pass.passNumber}</strong>
          <VisitorStatus status={pass.status} />
          {waiting && <span className="hrMuted">Waiting for {pass.hostName} to approve{pass.hostHasLogin === false ? " (no NEXORA login: call them)" : ""}… this page refreshes itself.</span>}
        </div>
        <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
          {waiting && canApprove && (
            <>
              <button type="button" className="button buttonSecondary" onClick={() => setActing("approve")}>
                <IconCheck /> Approve
              </button>
              <button type="button" className="button buttonGhost" onClick={() => setActing("reject")}>
                <IconClose /> Reject
              </button>
            </>
          )}
          {waiting && canCancel && (
            <button type="button" className="button buttonGhost" onClick={() => setActing("cancel")}>
              Cancel pass
            </button>
          )}
          {pass.status === "APPROVED" && canCheckout && (
            <button type="button" className="button buttonSecondary" onClick={() => setActing("checkout")}>
              <IconLogout /> Check out
            </button>
          )}
          <button type="button" className="button buttonPrimary" onClick={() => window.print()}>
            <IconPrint /> Print pass
          </button>
        </div>
      </div>

      {pass.status === "REJECTED" && (
        <div className="banner bannerError vpNoPrint" style={{ marginBottom: "1rem" }}>
          <span>
            <strong>Do not let this visitor in.</strong> {pass.decidedByName || "The host"} rejected the visit{pass.decisionNote ? `: ${pass.decisionNote}` : "."}
          </span>
        </div>
      )}
      {pass.status === "CANCELLED" && (
        <div className="banner bannerWarning vpNoPrint" style={{ marginBottom: "1rem" }}>
          <span>This pass was cancelled{pass.cancelReason ? `: ${pass.cancelReason}` : "."}</span>
        </div>
      )}

      <div className="vpDetailLayout">
        <article className="vpPass" aria-label="Visitor pass">
          <header className="vpPassHead">
            <div>
              <div className="vpPassCompany">{me?.business?.name ?? ""}</div>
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
            <span>Visitor</span>
            <span>Security</span>
            <span>Host</span>
          </footer>
          <div className="vpPassNote">Wear this pass at all times and return it at the gate on the way out.</div>
        </article>

        <section className="card vpNoPrint">
          <div className="cardHeader">
            <h2 className="cardTitle" style={{ margin: 0 }}>
              Details
            </h2>
          </div>
          <div className="cardBody">
            <dl className="vpDetails">
              <dt>Mobile</dt>
              <dd>{pass.mobile || "—"}</dd>
              <dt>Email</dt>
              <dd>{pass.email || "—"}</dd>
              <dt>Address</dt>
              <dd>{pass.address || "—"}</dd>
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
              {pass.companions && (
                <>
                  <dt>With</dt>
                  <dd>{pass.companions}</dd>
                </>
              )}
              <dt>Vehicle</dt>
              <dd>{pass.vehicleNumber || "—"}</dd>
              <dt>Belongings</dt>
              <dd>{pass.belongings || "—"}</dd>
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

            {open && canCreate && (
              <div className="vpUploadRow">
                <button type="button" className="button buttonSecondary buttonSm" onClick={() => photoRef.current?.click()} disabled={uploading !== null}>
                  {uploading === "photo" ? <span className="spinner" /> : <IconUpload />} {pass.photoUrl ? "Replace photo" : "Add photo"}
                </button>
                <button type="button" className="button buttonSecondary buttonSm" onClick={() => idRef.current?.click()} disabled={uploading !== null}>
                  {uploading === "id-proof" ? <span className="spinner" /> : <IconUpload />} {pass.idProofUrl ? "Replace ID scan" : "Add ID scan"}
                </button>
                <input ref={photoRef} type="file" hidden accept="image/jpeg,image/png" capture="user" onChange={(e) => (upload("photo", e.target.files?.[0]), (e.target.value = ""))} />
                <input ref={idRef} type="file" hidden accept="image/jpeg,image/png,application/pdf" capture="environment" onChange={(e) => (upload("id-proof", e.target.files?.[0]), (e.target.value = ""))} />
              </div>
            )}
          </div>
        </section>
      </div>

      {acting && (
        <VisitorActionDialog
          row={pass}
          action={acting}
          actor="desk"
          onClose={() => setActing(null)}
          onDone={() => {
            setActing(null);
            load();
          }}
        />
      )}
    </>
  );
}
