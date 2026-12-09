"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "@/app/(app)/AuthProvider";
import { quickNavTarget } from "./registry";
import { clickSave, topLayer } from "./saveTarget";

/**
 * Actions a screen can offer to the keyboard. A screen registers only what
 * it genuinely supports; anything it leaves undefined falls through to the
 * browser, so a shortcut never silently does nothing.
 */
export interface ShortcutScope {
  onNew?: () => void;
  /**
   * Ctrl + S. Return the save's promise so a second press waits for the first
   * one (no duplicate records), or false when there is nothing to save.
   */
  onSave?: () => unknown;
  onSearch?: () => void;
  onPrint?: () => void;
  onExport?: () => void;
  onImport?: () => void;
  onRefresh?: () => void;
  onToggleFilters?: () => void;
  onToggleColumns?: () => void;
  onAddLine?: () => void;
}

interface ShortcutContextValue {
  register: (scope: ShortcutScope) => () => void;
  /** Dialogs push an Escape handler; the most recent one wins. */
  pushEscape: (handler: () => void) => () => void;
  openHelp: () => void;
  helpOpen: boolean;
  closeHelp: () => void;
  /** Command palette (Ctrl + K): jump to any screen or create anything. */
  openPalette: () => void;
  paletteOpen: boolean;
  closePalette: () => void;
  /** Last action fired, shown briefly so a keystroke visibly did something. */
  toast: string | null;
}

const ShortcutContext = createContext<ShortcutContextValue | null>(null);

/** The screen's first visible search box, for screens that register no onSearch. */
function pageSearch(): (() => void) | undefined {
  const box = [...document.querySelectorAll<HTMLInputElement>("input[data-search]")].find((el) => el.offsetParent !== null);
  return box ? () => (box.focus(), box.select()) : undefined;
}

/**
 * Typing must never trigger a global action. Save and the help dialog are
 * the deliberate exceptions — Ctrl+S mid-form is exactly when you want it.
 */
function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    target.isContentEditable
  );
}

export function ShortcutProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const { canReach, hasProduct, refresh: refreshAuth } = useAuth();
  // A ref, not state: the keydown listener must see the current scopes
  // without being torn down and rebuilt on every screen change. A screen and
  // the parts inside it (a table's filters, a tab) each register their own;
  // the last one that offers an action gets the key.
  const scopes = useRef<ShortcutScope[]>([]);
  const saving = useRef(false);
  const escapeStack = useRef<(() => void)[]>([]);
  const [helpOpen, setHelpOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flash = useCallback((message: string) => {
    setToast(message);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 1600);
  }, []);

  const register = useCallback((scope: ShortcutScope) => {
    scopes.current = [...scopes.current, scope];
    return () => {
      scopes.current = scopes.current.filter((s) => s !== scope);
    };
  }, []);

  const pushEscape = useCallback((handler: () => void) => {
    escapeStack.current.push(handler);
    return () => {
      escapeStack.current = escapeStack.current.filter((h) => h !== handler);
    };
  }, []);

  const openHelp = useCallback(() => setHelpOpen(true), []);
  const closeHelp = useCallback(() => setHelpOpen(false), []);
  const openPalette = useCallback(() => setPaletteOpen(true), []);
  const closePalette = useCallback(() => setPaletteOpen(false), []);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      const mod = event.ctrlKey || event.metaKey;
      const typing = isTypingTarget(event.target);
      // Alt + letter types a symbol on a Mac, so the physical key decides there.
      const key = event.altKey && /^Key[A-Z]$/.test(event.code) ? event.code.slice(3).toLowerCase() : event.key.toLowerCase();
      const action = <K extends keyof ShortcutScope>(name: K): ShortcutScope[K] => {
        for (let i = scopes.current.length - 1; i >= 0; i--) {
          const handler = scopes.current[i][name];
          if (handler) return handler;
        }
        return undefined;
      };

      // --- Escape: close the topmost dialog ---------------------------
      if (event.key === "Escape") {
        if (paletteOpen) {
          setPaletteOpen(false);
          event.preventDefault();
          return;
        }
        if (helpOpen) {
          setHelpOpen(false);
          event.preventDefault();
          return;
        }
        const handler = escapeStack.current[escapeStack.current.length - 1];
        if (handler) {
          handler();
          event.preventDefault();
        }
        return;
      }

      // --- F1: help, as in most desktop business software -------------
      if (event.key === "F1") {
        event.preventDefault();
        setHelpOpen(true);
        return;
      }

      // --- help: works even while typing ------------------------------
      if (mod && key === "/") {
        event.preventDefault();
        setHelpOpen((open) => !open);
        return;
      }

      // --- command palette: works even while typing ---------------------
      if (mod && key === "k" && !event.shiftKey && !event.altKey) {
        event.preventDefault();
        setPaletteOpen((open) => !open);
        return;
      }

      // --- save: deliberately works while typing ----------------------
      if (mod && key === "s" && !event.shiftKey && !event.altKey) {
        // Never the browser's "Save page as" dialog, even with nothing to save.
        event.preventDefault();
        if (event.repeat || saving.current) return;
        // An open dialog has the keyboard: its own save button, never the form
        // behind it. A screen either registers onSave or marks its save button.
        const layer = topLayer();
        const onSave = layer ? undefined : action("onSave");
        if (!onSave) {
          const result = clickSave(layer ?? document);
          flash(result === "clicked" ? "Saving…" : result === "none" ? "Nothing to save here" : layer ? "Fill in the required details first" : "Nothing new to save yet");
          return;
        }
        const result = onSave();
        if (result === false) {
          flash("No changes to save");
        } else {
          flash("Saving…");
          if (result instanceof Promise) {
            saving.current = true;
            void result.catch(() => undefined).finally(() => {
              saving.current = false;
            });
          }
        }
        return;
      }

      // With a dialog open the screen behind it must not react.
      if (topLayer()) return;

      // --- print ------------------------------------------------------
      if (mod && key === "p" && !event.shiftKey) {
        const onPrint = action("onPrint");
        if (onPrint) {
          event.preventDefault();
          onPrint();
        }
        return;
      }

      // --- add document line ------------------------------------------
      if (mod && event.key === "Enter") {
        const onAddLine = action("onAddLine");
        if (onAddLine) {
          event.preventDefault();
          onAddLine();
          flash("Line added");
        }
        return;
      }

      const run = (handler: (() => void) | undefined, message?: string) => {
        if (!handler) return;
        event.preventDefault();
        if (event.repeat) return;
        handler();
        if (message) flash(message);
      };

      // --- new record -------------------------------------------------
      // Browsers keep Ctrl + N for a new window in a normal tab, so Alt + N
      // always works; Ctrl + N does in the installed app.
      if (key === "n" && !event.shiftKey && (event.altKey ? !mod : mod && !typing)) {
        run(action("onNew"));
        return;
      }

      // --- list tools: these combinations type nothing, so they work from
      // the search box and the filter boxes too ------------------------
      if (mod && !event.altKey) {
        if (key === "f") return run(event.shiftKey ? action("onToggleFilters") : (action("onSearch") ?? pageSearch()));
        if (key === "k" && event.shiftKey) return run(action("onToggleColumns"));
        if (key === "e" && !event.shiftKey) return run(action("onExport"));
        if (key === "i" && !event.shiftKey) return run(action("onImport"));
      }

      // Everything below leaves or reloads the screen, so it must not fire
      // while the user is typing into a field.
      if (typing) return;

      // --- navigation history -----------------------------------------
      if (event.altKey && !mod && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
        event.preventDefault();
        if (event.key === "ArrowLeft") router.back();
        else router.forward();
        return;
      }

      // --- Alt quick-create / quick-go --------------------------------
      if (event.altKey && !mod && !event.shiftKey) {
        const target = quickNavTarget(key, !hasProduct("ERP"));
        if (target) {
          event.preventDefault();
          if (canReach(target.href)) {
            router.push(target.href);
            flash(target.label);
          } else {
            flash(`${target.label} is not part of this workspace`);
          }
        }
        return;
      }

      // Only steal the browser's reload when there is something better to do
      // with it; otherwise let the page reload as normal.
      if (mod && key === "r" && !event.shiftKey) {
        const onRefresh = action("onRefresh");
        // Also re-read this person's own rights first, so a role or permission changed in another tab shows now
        // (and a renewed token is in place before the screen reloads its data).
        run(onRefresh && (() => void refreshAuth().finally(onRefresh)), "Refreshed");
      }
    }

    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [router, flash, helpOpen, paletteOpen, canReach, hasProduct, refreshAuth]);

  const value = useMemo(
    () => ({ register, pushEscape, openHelp, helpOpen, closeHelp, openPalette, paletteOpen, closePalette, toast }),
    [register, pushEscape, openHelp, helpOpen, closeHelp, openPalette, paletteOpen, closePalette, toast]
  );

  return <ShortcutContext.Provider value={value}>{children}</ShortcutContext.Provider>;
}

export function useShortcuts(): ShortcutContextValue {
  const ctx = useContext(ShortcutContext);
  if (!ctx) throw new Error("useShortcuts must be used within ShortcutProvider");
  return ctx;
}

const ACTIONS: (keyof ShortcutScope)[] = ["onNew", "onSave", "onSearch", "onPrint", "onExport", "onImport", "onRefresh", "onToggleFilters", "onToggleColumns", "onAddLine"];

/**
 * Declares what the current screen can do from the keyboard.
 *
 * The handlers are read through a ref at keypress time, so a screen may pass
 * fresh closures on every render without re-binding the global listener.
 */
export function useShortcutScope(scope: ShortcutScope) {
  // Missing outside the app shell (the super admin portal), where shared tables simply have no keys.
  const register = useContext(ShortcutContext)?.register;
  const latest = useRef(scope);

  // Written after render, not during it: the keypress handler reads this ref,
  // and mutating a ref mid-render is what the React compiler rules forbid.
  useEffect(() => {
    latest.current = scope;
  });

  useEffect(() => {
    if (!register) return;
    // Registered once per mount, read live: an action offered only after the
    // record or the permissions load (or withdrawn later) is seen at keypress.
    const live: ShortcutScope = {};
    for (const name of ACTIONS) Object.defineProperty(live, name, { get: () => latest.current[name] });
    return register(live);
  }, [register]);
}

/**
 * Lets a dialog claim Escape while it is open. Outside the app shell (sign-in,
 * the super admin portal) there is no shortcut provider, and shared controls
 * such as the standard dropdown simply rely on their own Escape handling.
 */
export function useEscapeHandler(onEscape: () => void, active = true) {
  const pushEscape = useContext(ShortcutContext)?.pushEscape;
  const latest = useRef(onEscape);

  useEffect(() => {
    latest.current = onEscape;
  });

  useEffect(() => {
    if (!active || !pushEscape) return;
    return pushEscape(() => latest.current());
  }, [pushEscape, active]);
}

/**
 * Warns before the browser discards unsaved edits. Deliberately limited to
 * the native prompt: a custom in-app dialog cannot block a tab close, so
 * pretending otherwise would be worse than the browser's own wording.
 */
export function useUnsavedChangesWarning(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return;
    function onBeforeUnload(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = "";
    }
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [dirty]);
}
