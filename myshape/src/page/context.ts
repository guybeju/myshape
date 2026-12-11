// What every part of the page's controller (controller.ts) shares: the
// page's state, the screen that draws it, and the token for the board.
import type { Page } from "./state.js";

/** What the controller asks of the screen. */
export interface Screen {
  /** Redraws the page from the state. */
  draw: () => void;
  /** Shows a short message, with a countdown to `countdownUntil` when given. */
  toast: (text: string, countdownUntil?: number) => void;
}

export interface PageContext {
  page: Page;
  screen: Screen;
  token: string;
}
