"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { subscribeActivity, subscribeHolds } from "@/lib/api/activity";
import { BrandLoaderBadge } from "@/components/ui/BrandLoader";

/** A navigation that never lands (offline, aborted) stops showing after this long. */
const NAVIGATION_TIMEOUT_MS = 10_000;

/** The internal page a click on a link opens, or null when it is not a page change of this app. */
function linkTarget(e: MouseEvent): string | null {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return null;
  const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
  if (!a || a.hasAttribute("download") || (a.target && a.target !== "_self")) return null;
  const url = new URL(a.href, window.location.href);
  if (url.origin !== window.location.origin || url.pathname.startsWith("/api/")) return null;
  return url.pathname;
}

/**
 * The app's loaders while it is working: any request made through apiFetch (or wrapped in
 * trackActivity, like downloads and uploads) and any move to another page show the thin bar across
 * the top and, if still running after 400 ms, the NEXORA logo loader in the centre of the screen.
 * A screen hold (holdScreenLoader: the workspace or a screen's code loading) shows the centred
 * loader at once with its label. Quick requests show nothing; background polling is not counted.
 * The centred loader never takes clicks, so the screen stays usable under it.
 */
export default function TopLoader() {
  const pathname = usePathname();
  const [requests, setRequests] = useState(0);
  // The page a link was clicked on: the bar shows until the path changes from it.
  const [leaving, setLeaving] = useState<string | null>(null);

  const [hold, setHold] = useState<string | null>(null);

  useEffect(() => subscribeActivity(setRequests), []);
  useEffect(() => subscribeHolds(setHold), []);

  useEffect(() => {
    let timer: number | undefined;
    function onClick(e: MouseEvent) {
      const to = linkTarget(e);
      if (!to || to === window.location.pathname) return;
      setLeaving(window.location.pathname);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setLeaving(null), NAVIGATION_TIMEOUT_MS);
    }
    document.addEventListener("click", onClick, true);
    return () => {
      document.removeEventListener("click", onClick, true);
      window.clearTimeout(timer);
    };
  }, []);

  const busy = requests > 0 || (leaving !== null && leaving === pathname);
  const centred = hold !== null || busy;
  const overlay = ["brandOverlay", centred ? "brandOverlayOn" : "", hold === null && busy ? "brandOverlayLate" : ""]
    .filter(Boolean)
    .join(" ");
  return (
    <>
      <div className={busy ? "topLoader topLoaderActive" : "topLoader"} aria-hidden="true" />
      <div className={overlay} role="status" aria-live="polite" aria-hidden={!centred}>
        <BrandLoaderBadge label={hold ?? "Loading…"} />
      </div>
    </>
  );
}
