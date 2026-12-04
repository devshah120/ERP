/**
 * Ctrl + S inside a dialog: which dialog is on top, and which of its buttons
 * saves. The real button is clicked, so whatever disables it (a required
 * field, a save under way) also stops the key.
 */

export type SaveResult = "clicked" | "blocked" | "none";

/** The topmost open dialog, or a popover that has something to save (the column picker). */
export function topLayer(): HTMLElement | null {
  const layers = [...document.querySelectorAll<HTMLElement>(".MuiDialog-root, .MuiPopover-root")].filter(
    (el) => el.getAttribute("aria-hidden") !== "true" && (el.classList.contains("MuiDialog-root") || el.querySelector("[data-save]"))
  );
  return layers[layers.length - 1] ?? null;
}

/**
 * Clicks the save button of a dialog, or of the screen when none is open
 * (pass the document): the one marked data-save, else in a dialog its form's
 * submit button, else the primary button of its footer. Confirmations
 * ("Delete this?") and dialogs marked data-no-save (approve, pay, sell) are
 * decisions, not forms: they are left to a deliberate click.
 */
export function clickSave(layer: HTMLElement | Document): SaveResult {
  if (layer.querySelector('[role="alertdialog"], [data-no-save]')) return "none";
  const marked = layer.querySelector<HTMLButtonElement>("button[data-save]");
  // A screen's forms include filters and search boxes, so there only a marked button counts.
  if (layer instanceof Document && !marked) return "none";
  const button =
    marked ??
    layer.querySelector<HTMLButtonElement>('form button[type="submit"]') ??
    [...layer.querySelectorAll<HTMLButtonElement>(".MuiDialogActions-root button.buttonPrimary, .MuiDialogActions-root button.MuiButton-contained")].pop();
  if (!button) return "none";
  if (button.disabled) return "blocked";
  button.click();
  return "clicked";
}
