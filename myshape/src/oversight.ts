// The guard rails around the aggregator's changes to one feature the board
// keeps in its own file: an hourly cap on those changes, the captain's revert
// of one of them from its system record, and the captain's mark that says the
// changes so far were seen. Everything is read from the system records, so the
// feature's file keeps nothing for it. A feature names its own record kinds
// (Watched); nothing here knows any feature. Pure.
//
// These are guard rails against a careless or misled aggregator, not a
// boundary: the socket does not authenticate, and a deliberate program under
// the same account can write the files itself.

/** The part of a saved record these rails read. */
export interface WatchedRecord {
  rid?: string;
  ts: number;
  kind: string;
  by?: string;
  ref?: string;
}

/** One of the aggregator's changes as the page lists it, with whether it was taken back. */
export interface RecentChange {
  rid: string;
  ts: number;
  topic: string | null;
  text: string;
  reverted: boolean;
}

/** The record kinds of one feature. */
export interface Watched {
  /** The aggregator's changes that the cap counts and the captain may take back. */
  changes: ReadonlySet<string>;
  /** The captain's record that takes one change back; its `ref` is the change's rid. */
  reverted: string;
  /** The captain's mark that every change before it was seen. */
  seen: string;
  /** What the aggregator does that the cap counts too, but that leaves nothing to take back. */
  capped?: ReadonlySet<string>;
}

export const HOUR_SECONDS = 3600;

function isChange(watched: Watched, record: WatchedRecord): boolean {
  return record.by === "aggregator" && watched.changes.has(record.kind);
}

function isCapped(watched: Watched, record: WatchedRecord): boolean {
  const alsoCapped = record.by === "aggregator" && watched.capped?.has(record.kind) === true;
  return alsoCapped || isChange(watched, record);
}

/** How many of what the cap counts was saved by the aggregator in the hour up to `nowSeconds`. */
export function changesInLastHour(
  records: readonly WatchedRecord[],
  watched: Watched,
  nowSeconds: number,
): number {
  return records.filter(
    (record) => isCapped(watched, record) && record.ts > nowSeconds - HOUR_SECONDS,
  ).length;
}

/**
 * Why one more change by the aggregator is refused under an hourly cap of
 * `cap`, or null when it is allowed.
 */
export function capProblem(
  records: readonly WatchedRecord[],
  watched: Watched,
  nowSeconds: number,
  cap: number,
): string | null {
  const made = changesInLastHour(records, watched, nowSeconds);
  if (made < cap) return null;
  return `超過每小時上限：一小時內已經改了 ${made} 次，上限是 ${cap} 次。這次沒有改；要多改，請使用者在頁面上調高上限。`;
}

/** The index of the latest seen mark in `records`, or -1. */
function lastSeenIndex(records: readonly WatchedRecord[], watched: Watched): number {
  return records.findLastIndex((record) => record.kind === watched.seen);
}

/** The time of the latest seen mark, epoch seconds, or null when the captain never marked. */
export function lastSeenAt(records: readonly WatchedRecord[], watched: Watched): number | null {
  const at = lastSeenIndex(records, watched);
  return at === -1 ? null : (records[at] as WatchedRecord).ts;
}

/** The aggregator's changes saved after the latest seen mark, oldest first. */
export function unseenChanges<T extends WatchedRecord>(
  records: readonly T[],
  watched: Watched,
): T[] {
  return records
    .slice(lastSeenIndex(records, watched) + 1)
    .filter((record) => isChange(watched, record));
}

/** True when a record takes back the change saved as `rid`. */
export function isReverted(
  records: readonly WatchedRecord[],
  watched: Watched,
  rid: string,
): boolean {
  return records.some((record) => record.kind === watched.reverted && record.ref === rid);
}

/**
 * The aggregator's change saved as `rid`, when the captain may still take it
 * back; otherwise why not. A change already taken back is `reverted`, so a
 * second revert can say so and change nothing.
 */
export function revertable<T extends WatchedRecord>(
  records: readonly T[],
  watched: Watched,
  rid: string,
): { record: T } | { reverted: true } | { problem: string } {
  const record = records.find((entry) => entry.rid === rid);
  if (record === undefined) return { problem: `找不到紀錄 ${rid}。` };
  if (!isChange(watched, record))
    return { problem: `紀錄 ${rid} 不是 aggregator 做的改動，不能撤回。` };
  if (isReverted(records, watched, rid)) return { reverted: true };
  return { record };
}

/** The aggregator's changes since the latest seen mark, newest first, as the page lists them. */
export function recentChanges(
  records: readonly (WatchedRecord & { topic?: string | null; text?: string })[],
  watched: Watched,
): RecentChange[] {
  const recent: RecentChange[] = [];
  for (const record of unseenChanges(records, watched)) {
    // Every saved record has a rid; only lines from before records had one lack it.
    if (record.rid === undefined) continue;
    recent.unshift({
      rid: record.rid,
      ts: record.ts,
      topic: record.topic ?? null,
      text: record.text ?? "",
      reverted: isReverted(records, watched, record.rid),
    });
  }
  return recent;
}
