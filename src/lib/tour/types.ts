import type { TourSide } from "@/lib/hr/helpFlows";

/** One popover of a product tour. */
export interface TourStep {
  id: string;
  /** Small caps label above the title, e.g. "Finding your way" or the flow's name. */
  chapter: string;
  title: string;
  body: string;
  bullets?: string[];
  tip?: string;
  /** Screen the step lives on (navigated to first). None = stay on the current screen. */
  path?: string;
  /** Comma-separated selectors, first visible one wins. None, or no match (e.g. on a phone) = centred popover. */
  target?: string;
  side?: TourSide;
  align?: "start" | "center" | "end";
}
