/** One card's place in Snoozed: its kind in 待辦 and its key there. */
export function snoozeKey(kind, key) {
    return `${kind}\t${key}`;
}
/** The cards still put off at `nowMs`. */
export function snoozedAt(view, nowMs) {
    const snoozed = new Map();
    for (const entry of view.snoozes) {
        const until = Date.parse(entry.until);
        if (until > nowMs)
            snoozed.set(snoozeKey(entry.kind, entry.key), until);
    }
    return snoozed;
}
/**
 * True when a card put off came back after `fromMs` and by `toMs`. The board
 * says nothing then, so the page redraws by itself to put the card back.
 */
export function snoozeEnded(view, fromMs, toMs) {
    return view.snoozes.some((entry) => {
        const until = Date.parse(entry.until);
        return until > fromMs && until <= toMs;
    });
}
