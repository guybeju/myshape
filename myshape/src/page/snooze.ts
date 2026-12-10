// Which of 待辦's cards the captain put off (延後), and when each comes back,
// as the board sent them (snoozes.ts pageSnoozes). A card put off is listed
// under 已延後 and counts nowhere until it comes back; the page's own clock
// says when that is. Pure, so it is tested on its own.
import type { PageSnooze, SnoozeKind } from "#board/snoozes.js";

/** When each card put off comes back, in epoch milliseconds, by snoozeKey. */
export type Snoozed = ReadonlyMap<string, number>;

/** One card's place in Snoozed: its kind in 待辦 and its key there. */
export function snoozeKey(kind: SnoozeKind, key: string): string {
  return `${kind}\t${key}`;
}

/** The cards still put off at `nowMs`. */
export function snoozedAt(view: { snoozes: readonly PageSnooze[] }, nowMs: number): Snoozed {
  const snoozed = new Map<string, number>();
  for (const entry of view.snoozes) {
    const until = Date.parse(entry.until);
    if (until > nowMs) snoozed.set(snoozeKey(entry.kind, entry.key), until);
  }
  return snoozed;
}

/**
 * True when a card put off came back after `fromMs` and by `toMs`. The board
 * says nothing then, so the page redraws by itself to put the card back.
 */
export function snoozeEnded(
  view: { snoozes: readonly PageSnooze[] },
  fromMs: number,
  toMs: number,
): boolean {
  return view.snoozes.some((entry) => {
    const until = Date.parse(entry.until);
    return until > fromMs && until <= toMs;
  });
}
