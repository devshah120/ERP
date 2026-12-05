"use client";

/**
 * Product tours on driver.js: the app tour (from the account menu, and once
 * automatically on a user's first visit in this browser) and the guided flow
 * tours (helpFlows.ts), which open each screen of the flow in turn.
 *
 * Steps are shown one at a time with `highlight()` rather than driver.js's own
 * step mode, because a step may first have to navigate to another screen and
 * wait for its target to render.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";
import { driver, type Driver } from "driver.js";
import "driver.js/dist/driver.css";
import { useAuth } from "@/app/(app)/AuthProvider";
import { getCreatePermission, getRequiredPermission } from "@/app/(app)/navigation";
import { useShortcuts } from "@/lib/shortcuts/ShortcutProvider";
import { appTourSteps, flowTourSteps } from "./steps";
import { decoratePopover, escapeHtml, renderBody, waitForTarget } from "./tourUi";
import type { TourStep } from "./types";

interface TourContextValue {
  startAppTour: () => void;
  startFlowTour: (flowKey: string) => void;
  /** Whether a screen exists for this user: product, then the route's view (or create) permission. */
  canOpen: (href: string) => boolean;
  active: boolean;
}

const TourContext = createContext<TourContextValue>({
  startAppTour: () => {},
  startFlowTour: () => {},
  canOpen: () => false,
  active: false,
});

export const useTour = () => useContext(TourContext);

const seenKey = (userId: string) => `nexora.tour.seen.${userId}`;

export function TourProvider({ children }: { children: ReactNode }) {
  const { me, hasPermission, hasProduct, canReach, homePath } = useAuth();
  const { pushEscape } = useShortcuts();
  const router = useRouter();
  const pathname = usePathname();

  const [active, setActive] = useState(false);
  const driverRef = useRef<Driver | null>(null);
  const stepsRef = useRef<TourStep[]>([]);
  const indexRef = useRef(0);
  /** Bumped on every step and on end, so a step still waiting for its target gives up. */
  const seqRef = useRef(0);
  const endingRef = useRef(false);
  /** Set while the tour itself drops the driver instance (before changing screens), so onDestroyed doesn't end the tour. */
  const swappingRef = useRef(false);
  /** The latest `show`, for the popover buttons of a step (a callback can't name itself). */
  const showRef = useRef<(index: number) => void>(() => {});
  /** Where to go when the tour ends; null = stay. */
  const returnToRef = useRef<string | null>(null);

  const canOpen = useCallback(
    (href: string) => {
      if (!canReach(href)) return false;
      const perm = getRequiredPermission(href) ?? getCreatePermission(href);
      return !perm || hasPermission(perm);
    },
    [canReach, hasPermission]
  );

  const end = useCallback(() => {
    if (endingRef.current) return;
    endingRef.current = true;
    seqRef.current += 1;
    setActive(false);
    const instance = driverRef.current;
    driverRef.current = null;
    try {
      instance?.destroy();
    } catch {
      /* already gone */
    }
    endingRef.current = false;
    const back = returnToRef.current;
    returnToRef.current = null;
    if (back && window.location.pathname !== back) router.push(back);
  }, [router]);

  const show = useCallback(
    async (index: number) => {
      const steps = stepsRef.current;
      if (index < 0) return;
      if (index >= steps.length) {
        end();
        return;
      }
      const seq = ++seqRef.current;
      indexRef.current = index;
      const step = steps[index];

      if (step.path && window.location.pathname !== step.path) {
        // The highlighted element is about to leave the page: drop the instance quietly and make a new one there.
        swappingRef.current = true;
        try {
          driverRef.current?.destroy();
        } finally {
          driverRef.current = null;
          swappingRef.current = false;
        }
        router.push(step.path);
      }
      const target = step.target ? await waitForTarget(step.target, step.path ? 4000 : 1500) : null;
      if (seq !== seqRef.current) return; // a newer step started, or the tour ended

      if (!driverRef.current) {
        driverRef.current = driver({
          animate: true,
          smoothScroll: true,
          allowClose: true,
          allowKeyboardControl: false, // ← → and Esc are handled below, across screen changes
          overlayColor: "#0f172a",
          overlayOpacity: 0.55,
          overlayClickBehavior: "none", // a stray click shouldn't end the tour
          stagePadding: 8,
          stageRadius: 12,
          popoverOffset: 12,
          disableActiveInteraction: true,
          popoverClass: "nxTour",
          onDestroyed: () => {
            if (!swappingRef.current) end();
          },
        });
      }

      const total = steps.length;
      const isFirst = index === 0;
      const isLast = index === total - 1;
      driverRef.current.highlight({
        element: target ?? undefined,
        popover: {
          title: escapeHtml(step.title),
          description: renderBody(step),
          side: step.side,
          align: step.align,
          showButtons: isFirst ? ["next", "close"] : ["next", "previous", "close"],
          showProgress: false,
          nextBtnText: isLast ? "Finish" : isFirst ? "Start" : "Next",
          prevBtnText: "Back",
          onPopoverRender: (popover) => decoratePopover(popover, { step, index, total, isLast, hasTarget: Boolean(target), onSkip: end }),
          onNextClick: () => showRef.current(index + 1),
          onPrevClick: () => showRef.current(index - 1),
          onCloseClick: () => end(),
        },
      });
    },
    [router, end]
  );

  useEffect(() => {
    showRef.current = (i) => void show(i);
  }, [show]);

  const start = useCallback(
    (steps: TourStep[], returnTo: string | null) => {
      if (steps.length === 0) return;
      if (driverRef.current) end();
      stepsRef.current = steps;
      returnToRef.current = returnTo;
      setActive(true);
      void show(0);
    },
    [show, end]
  );

  const startAppTour = useCallback(() => {
    if (!me) return;
    try {
      localStorage.setItem(seenKey(me.id), "1");
    } catch {
      /* storage unavailable */
    }
    const firstName = me.name.trim().split(/\s+/)[0] ?? "";
    start(appTourSteps({ firstName, hasErp: hasProduct("ERP"), hasHr: hasProduct("HRMS"), canOpen }), window.location.pathname);
  }, [me, hasProduct, canOpen, start]);

  const startFlowTour = useCallback((flowKey: string) => start(flowTourSteps(flowKey, canOpen), null), [canOpen, start]);

  // ← → between steps; Esc leaves (the shell's Escape stack, so it doesn't also close something underneath).
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable)) return;
      if (e.key === "ArrowRight") {
        e.preventDefault();
        void show(indexRef.current + 1);
      } else if (e.key === "ArrowLeft" && indexRef.current > 0) {
        e.preventDefault();
        void show(indexRef.current - 1);
      }
    };
    window.addEventListener("keydown", onKey);
    const releaseEscape = pushEscape(end);
    return () => {
      window.removeEventListener("keydown", onKey);
      releaseEscape();
    };
  }, [active, show, end, pushEscape]);

  // First visit in this browser: play the app tour once, on the home screen.
  const autoStarted = useRef(false);
  useEffect(() => {
    if (!me || autoStarted.current || pathname !== homePath) return;
    let seen = true;
    try {
      seen = localStorage.getItem(seenKey(me.id)) === "1";
    } catch {
      /* storage unavailable: don't nag */
    }
    if (seen) return;
    autoStarted.current = true;
    const t = setTimeout(startAppTour, 900);
    return () => {
      clearTimeout(t);
      autoStarted.current = false;
    };
  }, [me, pathname, homePath, startAppTour]);

  // Leaving the app shell (sign out) must not leave the overlay behind.
  useEffect(() => () => driverRef.current?.destroy(), []);

  const value = useMemo(() => ({ startAppTour, startFlowTour, canOpen, active }), [startAppTour, startFlowTour, canOpen, active]);
  return <TourContext.Provider value={value}>{children}</TourContext.Provider>;
}
