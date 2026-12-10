"use client";

import { useCallback, useMemo, useSyncExternalStore } from "react";
import { useAuth } from "@/app/(app)/AuthProvider";

/** Fired in this tab when a pin list changes (the browser's own `storage` event only reaches other tabs). */
const CHANGE_EVENT = "nexora:pins";

function subscribe(onChange: () => void) {
  window.addEventListener("storage", onChange);
  window.addEventListener(CHANGE_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(CHANGE_EVENT, onChange);
  };
}

function parse(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const list = JSON.parse(raw);
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/**
 * The items a user pinned on a hub page (HR Reports, HR Settings…), as hrefs in
 * the order they were pinned. Kept in this browser per user and per `scope`,
 * so two people sharing a computer keep their own pins.
 */
export function usePinned(scope: string) {
  const { me } = useAuth();
  const key = `nexora.pins.${scope}.${me?.id ?? "anon"}`;

  // The raw string is the snapshot: a string compares by value, so React only re-renders when the list really changed.
  const raw = useSyncExternalStore(
    subscribe,
    () => window.localStorage.getItem(key),
    () => null
  );
  const pinned = useMemo(() => parse(raw), [raw]);

  const toggle = useCallback(
    (href: string) => {
      const current = parse(window.localStorage.getItem(key));
      const next = current.includes(href) ? current.filter((h) => h !== href) : [...current, href];
      try {
        window.localStorage.setItem(key, JSON.stringify(next));
      } catch {
        // Storage full or blocked (private mode): the pin just isn't remembered.
      }
      window.dispatchEvent(new Event(CHANGE_EVENT));
    },
    [key]
  );

  return { pinned, isPinned: (href: string) => pinned.includes(href), toggle };
}
