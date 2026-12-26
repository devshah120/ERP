/**
 * Tour content: the app tour (what is where in the shell) and a tour per
 * guided flow (helpFlows.ts) that walks from screen to screen. Steps for
 * screens the user cannot open are left out by the caller's `canOpen`.
 */
import { helpFlow } from "@/lib/hr/helpFlows";
import type { TourStep } from "./types";

/** Selector of the page title area every screen renders through <PageHeader>. */
export const PAGE_HEADER = '[data-tour="page-header"]';

export function appTourSteps({
  firstName,
  hasErp,
  hasHr,
  canOpen,
}: {
  firstName: string;
  hasErp: boolean;
  hasHr: boolean;
  canOpen: (href: string) => boolean;
}): TourStep[] {
  const product = hasErp && hasHr ? "ERP and HRMS" : hasHr ? "HRMS" : "ERP";
  const steps: (TourStep | false)[] = [
    {
      id: "welcome",
      chapter: "Getting started",
      title: firstName ? `Welcome to Staffloom, ${firstName}` : "Welcome to Staffloom",
      body: `A quick look around your ${product} workspace. It takes about a minute, and you can replay it any time from your account menu → Workspace settings.`,
      bullets: ["Find any screen", "Create records in one click", "Approvals and your account", "Help on every screen"],
      tip: "Use the ← → keys to move between steps and Esc to leave.",
    },
    {
      id: "sidebar",
      chapter: "Finding your way",
      title: "Everything is in the menu",
      body: hasHr && !hasErp ? "People, attendance, leave, payroll, contract labour and reports, grouped the way HR works." : "Every module lives here, grouped by how you work. Open a group to see its screens.",
      tip: "Short of room? Collapse the menu with the button at its top.",
      target: '[data-tour="sidebar"]',
      side: "right",
      align: "start",
    },
    {
      id: "menu-find",
      chapter: "Finding your way",
      title: "Find in menu",
      body: "Type part of a screen's name to filter the menu down to it.",
      target: '[data-tour="menu-find"]',
      side: "right",
    },
    {
      id: "search",
      chapter: "Finding your way",
      title: "Jump anywhere",
      body: hasErp
        ? "Search screens, parties, items and document numbers, and open them straight away."
        : "Search screens, employees and reports, and open them straight away.",
      tip: "Press Ctrl + K from anywhere.",
      target: '[data-tour="global-search"]',
      side: "bottom",
    },
    {
      id: "create",
      chapter: "Finding your way",
      title: "Create in one click",
      body: "Start any new record from here, without going through the menu.",
      tip: "Alt + N starts a new record on the screen you are on.",
      target: '[data-tour="quick-create"]',
      side: "bottom",
      align: "end",
    },
    {
      id: "approvals",
      chapter: "Day-to-day work",
      title: "Your approvals",
      body: "Requests waiting for your decision, and news about the ones you raised, arrive here.",
      target: '[data-tour="approvals"]',
      side: "bottom",
      align: "end",
    },
    hasHr &&
      canOpen("/hr-employees") && {
        id: "help",
        chapter: "Help on every screen",
        title: "How this works",
        body: "Look for the ? next to a screen's title. It explains what the screen is for, the steps, a worked example, and where it sits in a flow.",
        path: "/hr-employees",
        target: '[data-tour="help-button"]',
        side: "bottom",
        align: "start",
      },
    hasHr &&
      canOpen("/hr/settings") && {
        id: "flows",
        chapter: "Help on every screen",
        title: "Guided flows",
        body: "Payroll setup, the monthly payroll, TDS and gratuity, step by step. Each one can be played as a tour that takes you through the screens.",
        path: "/hr/settings",
        target: '[data-tour="guided-flows"]',
        side: "bottom",
        align: "start",
      },
    {
      id: "account",
      chapter: "Day-to-day work",
      title: "Your account",
      body: "Workspace settings and sign out. Keyboard shortcuts, the header theme, your password, your signature and this tour again are under Workspace settings.",
      target: '[data-tour="account-menu"]',
      side: "bottom",
      align: "end",
    },
    {
      id: "done",
      chapter: "All set",
      title: "You're ready to go",
      body: "Press Ctrl + / any time to see the keyboard shortcuts.",
      tip: "Replay this tour from your account menu → Workspace settings → Product tour.",
    },
  ];
  return steps.filter((s): s is TourStep => Boolean(s));
}

/** A guided flow as a tour: an overview, then one stop per screen. */
export function flowTourSteps(flowKey: string, canOpen: (href: string) => boolean): TourStep[] {
  const flow = helpFlow(flowKey);
  if (!flow) return [];
  const stops: TourStep[] = flow.steps.flatMap((s): TourStep[] => {
    const reachable = canOpen(s.href);
    // An off-screen step (a portal, a journal) is still part of the job: explain it where you are.
    if (!reachable && !s.external) return [];
    return [
      {
        id: s.key,
        chapter: flow.title,
        title: s.label,
        body: s.tour?.body ?? s.detail,
        bullets: s.tour?.bullets,
        tip: s.tour?.tip,
        path: reachable ? s.href : undefined,
        target: reachable ? (s.tour?.target ?? PAGE_HEADER) : undefined,
        side: s.tour?.side ?? "bottom",
        align: "start",
      },
    ];
  });
  if (stops.length === 0) return [];
  return [
    {
      id: `${flow.key}-intro`,
      chapter: flow.cadence,
      title: flow.title,
      body: flow.summary,
      bullets: stops.map((s) => s.title),
      tip: "The tour opens each screen in turn. Use ← → to move, Esc to leave.",
    },
    ...stops,
  ];
}
