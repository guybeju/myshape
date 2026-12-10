// A redraw of a part of the page that keeps what the captain was doing in it:
// the focused input and its caret, and the opened <details>. The new part is
// patched into the old one (dom.ts morph), so what did not change stays on
// the page untouched, and with it the scroll position.
import { isKept, morph } from "./dom.js";
import type { Child } from "./dom.js";

/** The keys of the opened <details> under `root`. */
export function openedIn(root: Element): string[] {
  return [...root.querySelectorAll("details[open][data-key]")].map(
    (element) => element.getAttribute("data-key") ?? "",
  );
}

/** Opens again the <details> under `root` that were open before a redraw. */
export function reopen(root: Element, opened: string[]): void {
  for (const key of opened)
    root.querySelector(`details[data-key="${CSS.escape(key)}"]`)?.setAttribute("open", "");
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
  const active = document.activeElement;
  const focused = active instanceof HTMLElement && root.contains(active) ? active : null;
  const key = focused?.getAttribute("data-key") ?? null;
  const box = focused as HTMLInputElement | null;
  const selection = key === null ? null : [box?.selectionStart ?? null, box?.selectionEnd ?? null];
  const opened = openedIn(root);
  morph(root, children);
  reopen(root, opened);
  if (focused === null) return;
  if (standsForSame(root, focused, key)) {
    if (document.activeElement !== focused) focused.focus();
    return;
  }
  if (key === null) {
    if (focused.isConnected) focused.blur();
    return;
  }
  const input = root.querySelector<HTMLInputElement>(`[data-key="${CSS.escape(key)}"]`);
  input?.focus();
  const [start, end] = selection ?? [null, null];
  if (start !== null && start !== undefined) input?.setSelectionRange(start, end ?? start);
}
