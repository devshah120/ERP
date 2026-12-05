/**
 * DOM helpers for the product tour popover. driver.js renders plain DOM, so
 * the copy is escaped here rather than rendered by React.
 */
import type { PopoverDOM } from "driver.js";
import type { TourStep } from "./types";

export const escapeHtml = (value: unknown) =>
  String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);

const CHECK_ICON =
  '<svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true"><circle cx="10" cy="10" r="9" fill="currentColor" opacity=".14"/><path d="M6.2 10.3l2.4 2.4 5.2-5.4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const TIP_ICON =
  '<svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true"><path d="M10 2.5a5.5 5.5 0 0 0-3.2 10v1.7c0 .5.4.8.8.8h4.8c.4 0 .8-.3.8-.8v-1.7A5.5 5.5 0 0 0 10 2.5z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M8 17.5h4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';

/** Popover body: paragraph, optional checklist and optional tip. */
export function renderBody(step: TourStep): string {
  const parts = [`<p class="nxTourText">${escapeHtml(step.body)}</p>`];
  if (step.bullets?.length) {
    parts.push(`<ul class="nxTourList">${step.bullets.map((b) => `<li>${CHECK_ICON}<span>${escapeHtml(b)}</span></li>`).join("")}</ul>`);
  }
  if (step.tip) parts.push(`<div class="nxTourTip">${TIP_ICON}<span>${escapeHtml(step.tip)}</span></div>`);
  return parts.join("");
}

/** Adds the chapter / step count header, a progress bar and a Skip button to a rendered popover. */
export function decoratePopover(
  popover: PopoverDOM,
  { step, index, total, isLast, hasTarget, onSkip }: { step: TourStep; index: number; total: number; isLast: boolean; hasTarget: boolean; onSkip: () => void }
) {
  // A centred popover (no target, or the target is hidden on this screen size) shouldn't point at anything.
  if (!hasTarget) popover.arrow.style.display = "none";

  const meta = document.createElement("div");
  meta.className = "nxTourMeta";
  meta.innerHTML = `<span class="nxTourChapter">${escapeHtml(step.chapter)}</span><span class="nxTourCount">${index + 1} of ${total}</span>`;
  popover.title.before(meta);

  const bar = document.createElement("div");
  bar.className = "nxTourProgress";
  bar.setAttribute("role", "progressbar");
  bar.setAttribute("aria-valuemin", "1");
  bar.setAttribute("aria-valuemax", String(total));
  bar.setAttribute("aria-valuenow", String(index + 1));
  bar.innerHTML = `<span style="width:${((index + 1) / total) * 100}%"></span>`;
  popover.footer.before(bar);

  if (!isLast) {
    const skip = document.createElement("button");
    skip.type = "button";
    skip.className = "nxTourSkip";
    skip.textContent = "Skip tour";
    skip.addEventListener("click", () => onSkip());
    popover.footer.prepend(skip);
  }
  popover.closeButton.setAttribute("aria-label", "Close tour");
}

function findVisible(selectors: string): Element | null {
  for (const sel of selectors.split(",").map((s) => s.trim()).filter(Boolean)) {
    let matches: NodeListOf<Element>;
    try {
      matches = document.querySelectorAll(sel);
    } catch {
      continue; // an invalid selector should skip the highlight, not break the tour
    }
    for (const el of matches) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) return el;
    }
  }
  return null;
}

/** Resolves with the first visible match, or null after `timeout` ms (the step then shows centred). */
export function waitForTarget(selectors: string, timeout = 3000): Promise<Element | null> {
  return new Promise((resolve) => {
    const start = performance.now();
    const tick = () => {
      const el = findVisible(selectors);
      if (el || performance.now() - start > timeout) resolve(el);
      else setTimeout(tick, 80);
    };
    tick();
  });
}
