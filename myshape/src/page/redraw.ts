// A redraw of a part of the page that keeps what the captain was doing in it:
// the focused input and its caret, and which <details> are open. The new part is
// patched into the old one (dom.ts morph), so what did not change stays on
// the page untouched, and with it the scroll position.
import { isKept, morph } from "./dom.js";
import type { Child } from "./dom.js";

/** The <details> with a key under `root`, and whether each is open. */
function foldsIn(root: Element): Map<string, boolean> {
  return new Map(
    [...root.querySelectorAll("details[data-key]")].map((fold) => [
      fold.getAttribute("data-key") ?? "",
      fold.hasAttribute("open"),
    ]),
  );
}

/** Opens or closes the <details> under `root` as `folds` had them before a redraw. */
function restoreFolds(root: Element, folds: Map<string, boolean>): void {
  for (const [key, open] of folds)
    root.querySelector(`details[data-key="${CSS.escape(key)}"]`)?.toggleAttribute("open", open);
}

/** Whether `element`, focused before a redraw and still on the page, stands for what it did. */
function standsForSame(root: Element, element: HTMLElement, key: string | null): boolean {
  if (!element.isConnected) return false;
  if (key === null) return isKept(element);
  return root.querySelector(`[data-key="${CSS.escape(key)}"]`) === element;
}

/**
 * Makes `root` show `children`, keeping focus, selection and open folds as
 * they were. A focused element that still stands for the same thing (a kept
 * text box or menu) is left alone, so typing, an input method's composition
 * and an open menu go on; one a new element replaced passes its focus and
 * selection to it; a patched one that may now stand for something else (a
 * button of the next card) loses focus, as on a page built anew.
 */
export function redraw(root: Element, children: Child): void {
  const focus = focusIn(root);
  const folds = foldsIn(root);
  morph(root, children);
  restoreFolds(root, folds);
  if (focus !== null) restoreFocus(root, focus);
}

/** The focused element under `root`, its key and its selection; null when the focus is elsewhere. */
interface Focus {
  element: HTMLElement;
  key: string | null;
  start: number | null;
  end: number | null;
}

function focusIn(root: Element): Focus | null {
  const active = document.activeElement;
  if (active === null || !root.contains(active)) return null;
  const box = active as HTMLInputElement;
  return {
    element: box,
    key: box.getAttribute("data-key"),
    start: box.selectionStart ?? null,
    end: box.selectionEnd ?? null,
  };
}

/** Puts the focus back as `focus` had it, after a redraw of `root`. */
function restoreFocus(root: Element, focus: Focus): void {
  const { element, key, start, end } = focus;
  if (standsForSame(root, element, key)) {
    if (document.activeElement !== element) element.focus();
    return;
  }
  if (key === null) {
    if (element.isConnected) element.blur();
    return;
  }
  const input = root.querySelector<HTMLInputElement>(`[data-key="${CSS.escape(key)}"]`);
  input?.focus();
  if (start !== null) input?.setSelectionRange(start, end ?? start);
}
