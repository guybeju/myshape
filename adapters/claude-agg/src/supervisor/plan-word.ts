// The word a topic carries when no work came of its planner: what was not
// planned, why, and what the user can do. It is a summary of an id that is no
// task, `<topic>-unplanned`, whose tag files it under the topic (as the report
// of a missed occurrence is). A topic has at most one: the next word, or a
// later plan, takes it down. The text is the supervisor's own; what the SDK
// said goes to the log only.

import { summariesInEffect } from "./board-files.js";
import type { BoardCommand, SummaryKind } from "./commands.js";
import { quoted } from "./hashtags.js";
import { isoTime } from "./iso-time.js";
import type { SessionEnd } from "./session.js";
import type { StateStore } from "./state-store.js";
import { oneLine, REASON_MAX } from "./todos.js";
import { TRIES_MAX, waitText, type Try } from "./unplanned.js";

/** Why a planner gave no plan: for the board, and for the log. */
export interface PlanWhyNot {
  word: string;
  log: string;
}

/** What the failed planner was to plan; a try with no next one is given up. */
export type PlannedFor =
  | { kind: "messages"; attempt: Try }
  | { kind: "makeUp"; key: string; attempt: Try; later: boolean }
  | { kind: "occurrence"; key: string }
  | { kind: "topic" };

const DETAILS = "細節在 supervisor 的終端機";

const WHY = {
  error: `規劃的 session 出錯結束了，${DETAILS}`,
  maxTurns: "規劃的 session 用完輪數還沒做完",
  invalid: "規劃的 session 沒有交回看得懂的結果",
  threw: `規劃的 session 沒有開起來，或結果存不下來，${DETAILS}`,
  lost: "規劃到一半 supervisor 就被中斷了（例如電腦關機）",
} as const;

/** Why a session that ended without a usable plan gave none. */
export function whyNoPlan(end: Exclude<SessionEnd, { kind: "quota" }>): PlanWhyNot {
  switch (end.kind) {
    case "refused": {
      const word = oneLine(end.reason, REASON_MAX).replace(/。$/u, "");
      return { word, log: `refused: ${end.reason}` };
    }
    case "max_turns":
      return { word: WHY.maxTurns, log: end.kind };
    case "output":
      return { word: WHY.invalid, log: end.kind };
    case "error":
      return { word: WHY.error, log: `error: ${quoted(end.message)}` };
  }
}

/** Why a planner that failed outside its session gave no plan. */
export function whyThrew(error: unknown): PlanWhyNot {
  return { word: WHY.threw, log: quoted((error as Error).message) };
}

/** The word after a valid plan with no work in it, for a message. */
export const NO_WORK =
  "規劃員看過你的訊息，沒有排出工作。要它做事，在這個議題再寫一則，寫明要做什麼、在哪個 repo。";

const RIDING = `一起帶著的訊息留著，議題可以派工時再規劃；已經試完 ${TRIES_MAX} 次的，要你在這個議題再寫一則訊息。`;
const OUTDATED = "這一則過時了：這個議題後來有了新的進展。";

/** Where the wait for the next try is counted from: the word itself, or a try's start before it. */
type From = "大約 " | "從那一次開始算，滿 ";

function messagesWord({ tries, nextMs }: Try, why: string, from: From): string {
  if (nextMs === null)
    return `你的訊息試了 ${TRIES_MAX} 次都沒有規劃成工作：${why}。訊息留著，但不會自己再試。排除原因後，在這個議題再寫一則訊息（例如「再試一次」），會連同留著的一起規劃。`;
  return `你的訊息還沒有規劃成工作（第 ${tries} 次，最多 ${TRIES_MAX} 次）：${why}。訊息留著，${from}${waitText(tries)}後再試。不想等，就在這個議題再寫一則訊息，會連同留著的一起規劃。`;
}

function makeUpWord(of: PlannedFor & { kind: "makeUp" }, why: string, from: From): string {
  const { tries, nextMs } = of.attempt;
  if (nextMs !== null)
    return `錯過的這一場（${of.key}）還沒有補做（第 ${tries} 次，最多 ${TRIES_MAX} 次）：${why}。${from}${waitText(tries)}後再試，除非下一場先到。`;
  const how = of.later
    ? "把議題移出「暫緩」，再寫一則訊息說明要做什麼。"
    : "在這個議題寫一則訊息說明要做什麼。";
  return `錯過的這一場（${of.key}）不補做了：${why}。要做，${how}`;
}

/** What the topic says after a failed planner; `riding`: it had taken the topic's messages along. */
export function failedWord(
  of: PlannedFor,
  why: string,
  riding: boolean,
  from: From = "大約 ",
): string {
  const along = riding ? RIDING : "";
  switch (of.kind) {
    case "messages":
      return messagesWord(of.attempt, why, from);
    case "makeUp":
      return `${makeUpWord(of, why, from)}${along}`;
    case "occurrence":
      return `排程的這一場（${of.key}）沒有規劃成：${why}。在這一場結束前重開 supervisor，會再試一次。${along}`;
    case "topic":
      return `這個議題沒有規劃成：${why}。要再規劃，在這個議題寫一則訊息。`;
  }
}

/** What the topic says at the start of a supervisor whose last one was killed under the planner. */
export function lostTryWord(of: PlannedFor, riding: boolean): string {
  return failedWord(of, WHY.lost, riding, "從那一次開始算，滿 ");
}

function attemptLog({ nextMs }: Try, what: string, over: string): string {
  return nextMs === null ? `${what} ${over}` : `${what} planned again after ${isoTime(nextMs)}`;
}

/** What becomes of it now, for the log. */
export function failedLog(of: PlannedFor): string {
  switch (of.kind) {
    case "messages":
      return of.attempt.nextMs === null
        ? "its messages wait for the user's next one"
        : attemptLog(of.attempt, "its messages are", "");
    case "makeUp":
      return attemptLog(of.attempt, `the make-up of ${of.key} is`, "given up");
    case "occurrence":
      return `occurrence ${of.key} is not planned again this run`;
    case "topic":
      return "not planned again this run";
  }
}

/** The id that carries a topic's word; never a task's, whose id ends in a number. */
export function planWordId(topic: string): string {
  return `${topic}-unplanned`;
}

/** What the words need from the supervisor. */
export interface WordHost {
  home: string;
  board: BoardCommand;
  store: StateStore;
  redact: (text: string) => string;
  log: (line: string) => void;
  nowMs: () => number;
  /** A topic id with merges followed. */
  current: (topic: string) => string;
}

/** Puts the topics' words on the board and takes them down. A write that fails is logged. */
export class PlanWords {
  private readonly host: WordHost;

  constructor(host: WordHost) {
    this.host = host;
  }

  /** Puts `text` on `topic` (merges followed), in place of the word it has. */
  say(topic: string, kind: SummaryKind, text: string): Promise<void> {
    return this.logged(topic, async () => {
      await this.clear(topic);
      const { store, board, redact, nowMs } = this.host;
      const id = planWordId(topic);
      if (!store.readTags().has(id)) store.appendTag(id, topic, isoTime(nowMs()));
      this.note(topic, await board.summary(id, kind, redact(text)));
    });
  }

  /** Takes down the word `topic` has, and those of topics merged into it. */
  takeDown(topic: string): Promise<void> {
    return this.logged(topic, () => this.clear(topic));
  }

  private async clear(topic: string): Promise<void> {
    const { home, board, store, current } = this.host;
    for (const [id, filed] of store.readTags()) {
      if (id !== planWordId(filed) || current(filed) !== topic) continue;
      for (const kind of summariesInEffect(home, id))
        this.note(topic, await board.retract(id, kind, OUTDATED));
    }
  }

  private async logged(topic: string, write: () => Promise<void>): Promise<void> {
    try {
      await write();
    } catch (error) {
      this.note(topic, (error as Error).message);
    }
  }

  private note(topic: string, problem: string | undefined): void {
    if (problem !== undefined)
      this.host.log(`topic ${topic}: its planning word was not updated: ${problem}`);
  }
}
