"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { apiFetch } from "@/lib/api/client";
import { useShortcutScope } from "@/lib/shortcuts/ShortcutProvider";
import PageHeader from "@/components/ui/PageHeader";
import ConfirmDialog from "@/components/table/ConfirmDialog";
import { useToast } from "@/components/ui/Toast";
import { SkeletonBlock } from "@/components/ui/States";
import SignaturePad, { type SignaturePadHandle } from "@/components/ui/SignaturePad";
import { apiErrorText } from "@/components/hr/HrKit";
import { IconEdit, IconSave, IconTrash, IconUpload } from "@/components/icons";

interface Info {
  hasSignature: boolean;
  updatedAt: string | null;
}

/**
 * Every user's own signature. Documents that carry a signature (visitor
 * passes: the security desk's when entered, the approver's when approved)
 * copy it at that moment, so changing it here never changes what was signed.
 */
export default function MySignaturePage() {
  const toast = useToast();
  const padRef = useRef<SignaturePadHandle>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [info, setInfo] = useState<Info | null>(null);
  const [mode, setMode] = useState<"view" | "draw">("view");
  const [padEmpty, setPadEmpty] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);

  const load = useCallback(async () => {
    try {
      const i = await apiFetch<Info>("/api/auth/signature?info=1");
      setInfo(i);
      setMode(i.hasSignature ? "view" : "draw");
    } catch (err) {
      setError(apiErrorText(err, "Could not load your signature"));
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  async function upload(file: File | null | undefined) {
    if (!file) return false;
    setBusy(true);
    setError(null);
    try {
      const body = new FormData();
      body.set("file", file);
      setInfo(await apiFetch<Info>("/api/auth/signature", { method: "POST", body }));
      setMode("view");
      toast.success("Signature saved", "New passes you enter or approve will carry it.");
    } catch (err) {
      setError(apiErrorText(err, "Could not save the signature"));
    } finally {
      setBusy(false);
    }
    return true;
  }

  async function saveDrawing() {
    if (mode !== "draw" || busy) return false;
    const file = await padRef.current?.toFile();
    if (!file) {
      setError("Draw your signature in the box first");
      return false;
    }
    return upload(file);
  }

  async function remove() {
    setBusy(true);
    try {
      setInfo(await apiFetch<Info>("/api/auth/signature", { method: "DELETE" }));
      setMode("draw");
      setRemoving(false);
      toast.success("Signature removed");
    } catch (err) {
      setError(apiErrorText(err));
    } finally {
      setBusy(false);
    }
  }

  useShortcutScope({ onSave: saveDrawing });

  return (
    <>
      <PageHeader
        title="My signature"
        description="Used on documents you sign in Staffloom: visitor passes you enter at the security desk, and passes you approve as the host. A pass keeps the signature it was signed with."
      />

      {error && (
        <div className="banner bannerError" style={{ marginBottom: "1rem" }}>
          <span>{error}</span>
        </div>
      )}

      <section className="card" style={{ maxWidth: "40rem" }}>
        <div className="cardBody">
          {!info ? (
            <SkeletonBlock lines={4} />
          ) : mode === "view" && info.hasSignature ? (
            <>
              <div className="sigPreview">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={`/api/auth/signature?v=${info.updatedAt ? new Date(info.updatedAt).getTime() : 0}`} alt="Your signature" />
              </div>
              <p className="hrMuted" style={{ margin: "0.5rem 0 1rem" }}>
                Last changed {info.updatedAt ? new Date(info.updatedAt).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" }) : "—"}.
              </p>
              <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
                <button type="button" className="button buttonPrimary" onClick={() => (setError(null), setMode("draw"))}>
                  <IconEdit /> Change signature
                </button>
                <button type="button" className="button buttonSecondary" onClick={() => fileRef.current?.click()} disabled={busy}>
                  <IconUpload /> Upload image
                </button>
                <button type="button" className="button buttonGhost" onClick={() => setRemoving(true)} disabled={busy}>
                  <IconTrash /> Remove
                </button>
              </div>
            </>
          ) : (
            <>
              <p className="hrMuted" style={{ marginTop: 0 }}>
                Sign inside the box with the mouse, a pen or your finger — or upload a picture of your signature (JPG / PNG on a plain background, up to 512 KB).
              </p>
              <SignaturePad ref={padRef} onChange={setPadEmpty} />
              <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap", marginTop: "0.75rem" }}>
                <button type="button" className="button buttonPrimary" data-save onClick={saveDrawing} disabled={busy || padEmpty}>
                  {busy ? <span className="spinner" /> : <IconSave />} Save signature
                </button>
                <button type="button" className="button buttonSecondary" onClick={() => padRef.current?.clear()} disabled={busy || padEmpty}>
                  Clear
                </button>
                <button type="button" className="button buttonGhost" onClick={() => fileRef.current?.click()} disabled={busy}>
                  <IconUpload /> Upload image instead
                </button>
                {info.hasSignature && (
                  <button type="button" className="button buttonGhost" onClick={() => setMode("view")} disabled={busy}>
                    Keep current
                  </button>
                )}
              </div>
            </>
          )}
          <input
            ref={fileRef}
            type="file"
            hidden
            accept="image/png,image/jpeg"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              upload(f);
            }}
          />
        </div>
      </section>

      {removing && (
        <ConfirmDialog
          title="Remove your signature?"
          message="Passes already signed keep it. New passes you enter or approve will have a blank signature line until you set one again."
          confirmLabel="Remove"
          cancelLabel="Back"
          busy={busy}
          onConfirm={remove}
          onCancel={() => setRemoving(false)}
        />
      )}
    </>
  );
}
