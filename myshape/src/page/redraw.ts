// A redraw of a part of the page that keeps what the captain was doing in it:
// the focused input and its caret, and the opened <details>. The new part is
// patched into the old one (dom.ts morph), so what did not change stays on
// the page untouched, and with it the scroll position.
import { morph } from "./dom.js";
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

/** Makes `root` show `children`, keeping focus, caret and open folds as they were. */
export function redraw(root: Element, children: Child): void {
  const focused = document.activeElement as HTMLInputElement | null;
  const focusKey = focused?.getAttribute("data-key") ?? null;
  const caret = focusKey === null ? null : (focused?.selectionStart ?? null);
  const opened = openedIn(root);
  morph(root, children);
  reopen(root, opened);
  if (focusKey === null) {
    // A patched element may now stand for something else (a button of the next card):
    // drop its focus, as a page built anew did.
    if (focused !== null && root.contains(focused)) focused.blur();
    return;
  }
  const input = root.querySelector<HTMLInputElement>(`[data-key="${CSS.escape(focusKey)}"]`);
  input?.focus();
  if (caret !== null) input?.setSelectionRange(caret, caret);
}
