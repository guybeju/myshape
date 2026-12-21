// The planner tries the last supervisor did not live to see the end of (it
// was killed, or the computer went down). Such a try counts, but nothing told
// its topic. The next supervisor puts that right here, once, at its start. It
// changes neither how often a file is tried nor when.

import type { Board } from "./board-files.js";
import { followMerges } from "./dispatch-order.js";
import type { InboxItem, ScheduleItem } from "./inbox.js";
import { lostTryWord, failedLog, type PlannedFor, type PlanWords } from "./plan-word.js";
import type { Try, Unplanned } from "./unplanned.js";

/** What a topic is told, and the inbox files that is about. */
export interface LostTry {
  topic: string;
  files: readonly string[];
  /** What was lost, or undefined for messages a new one now goes with: nothing waits or ended. */
  what: PlannedFor | undefined;
  /** Whether the topic has messages waiting: a make-up's word speaks for them too. */
  riding: boolean;
}

function isMakeUp(item: InboxItem): item is ScheduleItem {
  return item.kind === "notice" && item.schedule?.event === "schedule.missed";
}

/** The files of the messages by topic, with `current` following merges. */
function messagesByTopic(
  items: readonly InboxItem[],
  current: (topic: string) => string,
): ReadonlyMap<string, readonly string[]> {
  const byTopic = new Map<string, string[]>();
  for (const item of items) {
    if (item.kind !== "message") continue;
    const topic = current(item.topic);
    const files = byTopic.get(topic);
    if (files === undefined) byTopic.set(topic, [item.file]);
    else files.push(item.file);
  }
  return byTopic;
}

/** The next try of a make-up: none when its notice expires before that could start. */
function beforeExpiry({ tries, nextMs }: Try, expiresAtMs: number | null, nowMs: number): Try {
  const starts = nextMs === null ? null : Math.max(nextMs, nowMs);
  const late = starts !== null && expiresAtMs !== null && starts >= expiresAtMs;
  return { tries, nextMs: late ? null : nextMs };
}

/**
 * The planners the last supervisor was killed under, as the inbox and its
 * record show them: a topic's messages first, then its make-up, whose word
 * speaks for both. A make-up still in the inbox with no try left was lost
 * whether or not the record says so: one that failed is moved.
 */
export function lostTries(
  items: readonly InboxItem[],
  unplanned: Unplanned,
  board: Board,
  nowMs: number,
): LostTry[] {
  const current = (topic: string) => followMerges(board.topics.merged, topic);
  const later = new Set(board.topics.queues.later.map(current));
  const open = items.filter((item) => !unplanned.isPlanned(item.file));
  const messages = messagesByTopic(open, current);
  const found: LostTry[] = [];
  for (const [topic, files] of messages) {
    if (!files.some((file) => unplanned.isRunning(file))) continue;
    const attempt = unplanned.tryOf(files);
    const what = attempt === undefined ? undefined : ({ kind: "messages", attempt } as const);
    found.push({ topic, files, what, riding: messages.has(topic) });
  }
  for (const { file, schedule } of open.filter(isMakeUp)) {
    const last = unplanned.tryOf([file]);
    if (last === undefined || (last.nextMs !== null && !unplanned.isRunning(file))) continue;
    const topic = current(schedule.topic);
    const attempt = beforeExpiry(last, schedule.expiresAtMs, nowMs);
    const what = { kind: "makeUp", key: schedule.key, attempt, later: later.has(topic) } as const;
    found.push({ topic, files: [file], what, riding: messages.has(topic) });
  }
  return found;
}

/** What telling the topics needs from the supervisor. */
export interface LostTriesHost {
  unplanned: Unplanned;
  words: PlanWords;
  log: (line: string) => void;
}

/**
 * Tells each topic, and only then takes the note of it off the record, so a
 * kill in between tells it again. A make-up given up counts as planned: it
 * only has to be moved.
 */
export async function tellLostTries(found: readonly LostTry[], host: LostTriesHost): Promise<void> {
  const { unplanned, words, log } = host;
  for (const { topic, files, what, riding } of found) {
    const then = what === undefined ? "its messages go with a new one" : failedLog(what);
    log(`the last supervisor ended under the planner for ${topic}; ${then}`);
    if (what === undefined) await words.takeDown(topic);
    else await words.say(topic, "failed", lostTryWord(what, riding));
    if (what?.kind === "makeUp" && what.attempt.nextMs === null) unplanned.planned(files);
    else unplanned.told(files);
  }
}
