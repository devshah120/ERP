"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { subscribeActivity } from "@/lib/api/activity";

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
 * The thin bar across the top of the screen while the app is working: any request made through
 * apiFetch (or wrapped in trackActivity, like downloads and uploads) and any move to another page.
 * Quick requests never show it (the bar fades in only after 150 ms); background polling is not counted.
 */
export default function TopLoader() {
  const pathname = usePathname();
  const [requests, setRequests] = useState(0);
  // The page a link was clicked on: the bar shows until the path changes from it.
  const [leaving, setLeaving] = useState<string | null>(null);

  useEffect(() => subscribeActivity(setRequests), []);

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
  return <div className={busy ? "topLoader topLoaderActive" : "topLoader"} aria-hidden="true" />;
}
