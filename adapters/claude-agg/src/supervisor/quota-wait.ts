// How long dispatching stops when a session ended on the quota or rate limit.

/** How long it stops when the limit gave no time it clears. */
export const QUOTA_WAIT_MS = 30 * 60_000;
/**
 * The shortest stop: a reset time that has passed, or is about to (a stale
 * one, or a clock that is ahead), would start the same sessions again at once.
 */
export const QUOTA_MIN_MS = 10 * 60_000;

/** When dispatching may go on, in epoch milliseconds. */
export function quotaUntil(resetsAtMs: number | null, nowMs: number): number {
  return Math.max(resetsAtMs ?? nowMs + QUOTA_WAIT_MS, nowMs + QUOTA_MIN_MS);
}
