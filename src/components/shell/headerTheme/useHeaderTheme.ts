"use client";

import { useCallback, useMemo, useSyncExternalStore } from "react";
import {
  parseHeaderPrefs,
  resolveHeaderTheme,
  type HeaderThemeId,
  type HeaderThemePrefs,
} from "@/lib/shell/headerThemes";

const CHANGE_EVENT = "nexora:header-theme";

function storageKey(userId: string) {
  return `nexora.headerTheme.${userId}`;
}

function subscribe(onChange: () => void) {
  window.addEventListener("storage", onChange);
  window.addEventListener(CHANGE_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(CHANGE_EVENT, onChange);
  };
}

function readRaw(userId: string | undefined): string | null {
  if (!userId) return null;
  try {
    return localStorage.getItem(storageKey(userId));
  } catch {
    return null;
  }
}

/** This user's header theme, kept in this browser and shared by every open tab. */
export function useHeaderTheme(userId: string | undefined) {
  const raw = useSyncExternalStore(
    subscribe,
    () => readRaw(userId),
    () => null
  );
  const prefs = useMemo(() => parseHeaderPrefs(raw), [raw]);
  const resolved: HeaderThemeId = useMemo(() => resolveHeaderTheme(prefs.theme), [prefs.theme]);

  const update = useCallback(
    (patch: Partial<HeaderThemePrefs>) => {
      if (!userId) return;
      const next = { ...parseHeaderPrefs(readRaw(userId)), ...patch };
      try {
        localStorage.setItem(storageKey(userId), JSON.stringify(next));
      } catch {
        // Storage full or blocked: the choice just won't stick.
      }
      window.dispatchEvent(new Event(CHANGE_EVENT));
    },
    [userId]
  );

  return { prefs, resolved, update };
}
