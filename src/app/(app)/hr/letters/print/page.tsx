"use client";

import { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { apiFetch, ApiError } from "@/lib/api/client";
import { useShortcutScope } from "@/lib/shortcuts/ShortcutProvider";
import { ErrorState, SkeletonBlock } from "@/components/ui/States";
import AccessDenied, { isForbidden } from "@/components/ui/AccessDenied";
import LetterSheet, { type LetterPage } from "@/components/hr/LetterSheet";
import { IconPrint } from "@/components/icons";

interface PrintLetter extends LetterPage {
  id: string;
  letterNo: string;
  employeeName: string;
  status: "ISSUED" | "CANCELLED";
}

export default function PrintLettersPage() {
  return (
    <Suspense fallback={null}>
      <PrintLetters />
    </Suspense>
  );
}

/** Issued letters (?ids=a,b,c), one per A4 page, ready for the browser's print dialog or Save as PDF. */
function PrintLetters() {
  const ids = useSearchParams().get("ids") ?? "";
  const [letters, setLetters] = useState<PrintLetter[] | null>(null);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    apiFetch<{ items: PrintLetter[] }>(`/api/hr/letters/print?ids=${encodeURIComponent(ids)}`)
      .then((res) => setLetters(res.items))
      .catch(setError);
  }, [ids]);

  useShortcutScope({ onPrint: () => window.print() });

  if (isForbidden(error)) return <AccessDenied detail={(error as Error).message} />;
  if (error) return <ErrorState message={error instanceof ApiError ? error.message : "Could not load the letters."} />;
  if (!letters) return <SkeletonBlock lines={8} />;

  const cancelled = letters.filter((l) => l.status === "CANCELLED").length;
  return (
    <>
      <div className="printToolbar">
        <div>
          <strong>Print preview</strong> — {letters.length === 1 ? `${letters[0].letterNo} · ${letters[0].employeeName}` : `${letters.length} letters`}
          {cancelled > 0 && <span className="hrMuted"> · {cancelled} cancelled, printed marked so</span>}
        </div>
        <div style={{ display: "flex", gap: "0.5rem" }}>
          <Link href="/hr/letters" className="button buttonSecondary">
            Issued letters
          </Link>
          <button type="button" className="button buttonPrimary" onClick={() => window.print()} disabled={letters.length === 0}>
            <IconPrint /> Print / Save as PDF
          </button>
        </div>
      </div>
      {letters.length === 0 ? (
        <ErrorState message="These letters were not found." />
      ) : (
        <div className="letterStack">
          {letters.map((l) => (
            <LetterSheet key={l.id} letter={{ ...l, cancelled: l.status === "CANCELLED" }} />
          ))}
        </div>
      )}
    </>
  );
}
