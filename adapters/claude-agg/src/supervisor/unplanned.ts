// What the supervisor remembers of the inbox files it gave to a planner: the
// user's messages and the notices of missed occurrences to make up. A file
// whose planner failed stays in inbox/ and is planned again, at most
// TRIES_MAX sessions in all; a file whose plan is in the queue is never
// planned again, though it may still have to be moved. The record is kept in
// queued.json, written in one rename with the tasks it speaks of, so neither
// a restart nor a crash starts the count again or plans a file twice.

import type { UnplannedEntry } from "#agg/state-files.js";

import { isoTime } from "./iso-time.js";

/** The most planner sessions one message (or make-up) starts. */
export const TRIES_MAX = 3;

/** How long a file waits after its nth failed try, and how the board says so. */
const WAITS = [
  { ms: 10 * 60_000, text: "10 分鐘" },
  { ms: 60 * 60_000, text: "1 小時" },
] as const;

/** How the wait after the nth failed try reads, or undefined when there is no other try. */
export function waitText(tries: number): string | undefined {
  return WAITS[tries - 1]?.text;
}

/** A failed try: which one it was, and when the next may start, or null for none. */
export interface Try {
  tries: number;
  nextMs: number | null;
}

function nextTry(tries: number, nowMs: number): Try {
  const wait = WAITS[tries - 1];
  return { tries, nextMs: wait === undefined ? null : nowMs + wait.ms };
}

function entryOf({ tries, nextMs }: Try): { tries: number; next: string | null } {
  return { tries, next: nextMs === null ? null : isoTime(nextMs) };
}

export class Unplanned {
  private readonly entries: Map<string, UnplannedEntry>;

  /** `stored` as queued.json has it; a file no longer in inbox/ (`waiting`) is dropped. */
  constructor(stored: ReadonlyMap<string, UnplannedEntry>, waiting: ReadonlySet<string>) {
    this.entries = new Map([...stored].filter(([file]) => waiting.has(file)));
  }

  /** The record as queued.json keeps it. */
  stored(): ReadonlyMap<string, UnplannedEntry> {
    return this.entries;
  }

  /** Whether a planner may start now for `files`: one is new, or its wait is over. */
  due(files: readonly string[], nowMs: number): boolean {
    return files.some((file) => {
      const entry = this.entries.get(file);
      if (entry === undefined) return true;
      if ("planned" in entry) return false;
      return entry.next !== null && Date.parse(entry.next) <= nowMs;
    });
  }

  /** Whether the plan of `file` is in the queue already, so it only has to be moved. */
  isPlanned(file: string): boolean {
    const entry = this.entries.get(file);
    return entry !== undefined && "planned" in entry;
  }

  /** Whether the last try of `file` has started, and no end of it is on record. */
  isRunning(file: string): boolean {
    const entry = this.entries.get(file);
    return entry !== undefined && "tries" in entry && entry.running === true;
  }

  /**
   * Which try `files` are at together, and when the first of them is due;
   * undefined when one was never tried, as the count then starts again.
   */
  tryOf(files: readonly string[]): Try | undefined {
    const tried = files
      .map((file) => this.entries.get(file))
      .filter((entry) => entry !== undefined && "tries" in entry);
    if (tried.length < files.length) return undefined;
    const next = tried.flatMap((entry) => (entry.next === null ? [] : [Date.parse(entry.next)]));
    return {
      tries: Math.max(...tried.map((entry) => entry.tries)),
      nextMs: next.length === 0 ? null : Math.min(...next),
    };
  }

  /** Notes that the topic of `files` was told of the try whose end is not on record. */
  told(files: readonly string[]): void {
    for (const file of files) {
      const entry = this.entries.get(file);
      if (entry !== undefined && "tries" in entry)
        this.entries.set(file, { tries: entry.tries, next: entry.next });
    }
  }

  /**
   * Counts a try for `files` before its session starts, so one the supervisor
   * does not live to see the end of counts too, and notes that it runs. A new
   * file starts the count again for all of them.
   *
   * Returns:
   *   Which try it is.
   */
  begin(files: readonly string[], nowMs: number): number {
    const before = files.map((file) => this.triesOf(file));
    const tries = before.includes(0) ? 1 : Math.max(0, ...before) + 1;
    this.set(files, { ...entryOf(nextTry(tries, nowMs)), running: true });
    return tries;
  }

  /**
   * Starts the wait of `files` now that their try `tries` has failed. There is
   * no next try when they expire before it.
   */
  failed(files: readonly string[], tries: number, nowMs: number, expiresAtMs: number | null): Try {
    const next = nextTry(tries, nowMs);
    if (next.nextMs !== null && expiresAtMs !== null && next.nextMs >= expiresAtMs)
      next.nextMs = null;
    this.set(files, entryOf(next));
    return next;
  }

  /** Notes that the plan of `files` is taken; the same write stores its tasks. */
  planned(files: readonly string[]): void {
    this.set(files, { planned: true });
  }

  /**
   * Forgets `file`, which left the inbox.
   *
   * Returns:
   *   Whether it was waiting for another try.
   */
  forget(file: string): boolean {
    const waited = this.triesOf(file) > 0;
    this.entries.delete(file);
    return waited;
  }

  /**
   * What is remembered of `files` now, to go back to when what follows does
   * not happen. Other files keep what their own planners did meanwhile.
   */
  mark(files: readonly string[]): () => void {
    const before = files.map((file) => [file, this.entries.get(file)] as const);
    return () => {
      for (const [file, entry] of before) {
        if (entry === undefined) this.entries.delete(file);
        else this.entries.set(file, entry);
      }
    };
  }

  private triesOf(file: string): number {
    const entry = this.entries.get(file);
    return entry !== undefined && "tries" in entry ? entry.tries : 0;
  }

  private set(files: readonly string[], entry: UnplannedEntry): void {
    for (const file of files) this.entries.set(file, entry);
  }
}
