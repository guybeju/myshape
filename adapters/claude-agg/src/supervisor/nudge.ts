// The board's two notices about stuck work (contract section 7.1):
// `stall.nudge` names the cards past their reminder deadline, and
// `summary.missing` a task whose ready or landed summary never reached the
// board. Their sentences are fixed but carry topic names anyone with the
// page's token can write, so each is read only for the card keys the contract
// fixes, every id held to a plain name, and the text goes no further: no
// prompt and no command ever sees it. A topic name can still spell out a card
// key; what bounds that is the id's shape and the state each card must be in
// before anything is done for it.

import type { HoldEntry, TaskEntry } from "#agg/state-files.js";

/** A plain name: the shape the board's ids have and the only ids acted on. */
export const PLAIN_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;
/** A plain name of at most 128 characters, as a pattern part. */
const ID = "[A-Za-z0-9_][A-Za-z0-9._-]{0,127}";

export type CardKind = "task" | "topic" | "todo" | "schedule";

/** One card a nudge names, by its key. */
export interface Card {
  kind: CardKind;
  id: string;
}

/** Each card form, ending where the contract ends the key, so a longer or odd id never matches. */
const CARD_FORMS: readonly (readonly [CardKind, RegExp])[] = [
  ["task", new RegExp(`的 main/(${ID})（`, "gu")],
  ["topic", new RegExp(`（id (${ID})）沒有任何開著的工作`, "gu")],
  ["todo", new RegExp(`要你動手 (${ID})（`, "gu")],
  ["schedule", new RegExp(`排程 (${ID})（`, "gu")],
];

/** The cards a `stall.nudge` sentence names, each once; anything else in it is ignored. */
export function nudgeCards(text: string): Card[] {
  const cards: Card[] = [];
  const seen = new Set<string>();
  for (const [kind, form] of CARD_FORMS) {
    for (const match of text.matchAll(form)) {
      const id = match[1] ?? "";
      if (seen.has(`${kind}:${id}`)) continue;
      seen.add(`${kind}:${id}`);
      cards.push({ kind, id });
    }
  }
  return cards;
}

export type GapKind = "ready" | "landed";

/** A summary the board did not receive: whose, and which kind. */
export interface SummaryGap {
  task: string;
  kind: GapKind;
}

const GAP = new RegExp(
  `^看板沒有收到一則摘要：home「main」的 task「(${ID})」(PR 已就緒|已合併)（[^（）]*），15 分鐘後看板還沒有收到它的 (ready|landed) 摘要。`,
  "u",
);

const GAP_EVENT: Readonly<Record<string, GapKind>> = { "PR 已就緒": "ready", 已合併: "landed" };

/** The gap a `summary.missing` sentence names, or null when it is not that sentence. */
export function summaryGap(text: string): SummaryGap | null {
  const match = GAP.exec(text);
  const kind = GAP_EVENT[match?.[2] ?? ""];
  if (match === null || kind === undefined || match[3] !== kind) return null;
  return { task: match[1] ?? "", kind };
}

/** Why a card gets nothing done, for the log line. */
export const NUDGE_WHY = {
  unknown: "not a task of this supervisor",
  state: (state: string) => `the task is ${state}, not paused`,
  hold: "the task has an open hold",
  noSession: "the task has no recorded session to resume",
  running: "the task's session is running",
  todo: "it waits on the user",
  schedule: "it waits on the schedule",
  notDispatchable: "the topic is in 暫緩, archived or not in the dispatch order",
  occurrence: "the topic's open occurrence is planned by the schedule",
  busy: "the topic is being planned or worked now",
  openWork: "the topic has open work",
} as const;

/** Why a nudged task's session is not resumed, or undefined when it is. */
export function taskBlock(
  task: TaskEntry | undefined,
  hold: HoldEntry | undefined,
  running: boolean,
): string | undefined {
  if (task === undefined) return NUDGE_WHY.unknown;
  if (task.state !== "paused") return NUDGE_WHY.state(task.state);
  if (hold?.state === "open") return NUDGE_WHY.hold;
  if (task.session_id === undefined || task.worktree === undefined) return NUDGE_WHY.noSession;
  return running ? NUDGE_WHY.running : undefined;
}

/** A landed nudge: its inbox file and the cards it names. */
export interface NudgeFile {
  file: string;
  cards: readonly Card[];
}

/** Why a task or topic card gets nothing done now, or undefined when it is acted on. */
export interface NudgeJudge {
  task: (id: string) => string | undefined;
  topic: (id: string) => string | undefined;
}

/** What this pass does about the nudges in the inbox. */
export interface NudgePass {
  /** Tasks whose session resumes. */
  resume: ReadonlySet<string>;
  /** Topics (as the cards name them) handed to the planner. */
  plan: ReadonlySet<string>;
  logs: string[];
  /** Files every card of which is settled: they move to inbox/handled/. */
  retire: string[];
}

export const NO_NUDGES: NudgePass = { resume: new Set(), plan: new Set(), logs: [], retire: [] };

const CARD_NAME: Readonly<Record<CardKind, (id: string) => string>> = {
  task: (id) => `main/${id}`,
  topic: (id) => `topic ${id}`,
  todo: (id) => `要你動手 ${id}`,
  schedule: (id) => `排程 ${id}`,
};

/** A card as a log line names it. */
export function cardName(card: Card): string {
  return CARD_NAME[card.kind](card.id);
}

function key(card: Card): string {
  return `${card.kind}:${card.id}`;
}

function why(card: Card, judge: NudgeJudge): string | undefined {
  switch (card.kind) {
    case "task":
      return judge.task(card.id);
    case "topic":
      return judge.topic(card.id);
    case "todo":
      return NUDGE_WHY.todo;
    case "schedule":
      return NUDGE_WHY.schedule;
  }
}

/**
 * The nudges waiting in the inbox. A card is settled once it is acted on (its
 * session resumed, its topic's planner started) or found to need nothing,
 * which is logged once; a file stays in the inbox until every card it names
 * is settled, so a restart finds what was not done yet. Unsettled cards are
 * judged again each pass. What was settled is kept until the file is moved,
 * so a move that fails is tried again and never acts on a card twice.
 */
export class Nudges {
  private readonly files = new Map<string, { cards: readonly Card[]; settled: Set<string> }>();

  pass(files: readonly NudgeFile[], judge: NudgeJudge): NudgePass {
    const resume = new Set<string>();
    const plan = new Set<string>();
    const logs: string[] = [];
    const retire: string[] = [];
    for (const { file, cards } of files) {
      const settled = this.files.get(file)?.settled ?? new Set<string>();
      this.files.set(file, { cards, settled });
      for (const card of cards.filter((each) => !settled.has(key(each)))) {
        const reason = why(card, judge);
        if (reason === undefined) (card.kind === "task" ? resume : plan).add(card.id);
        else {
          logs.push(`stall.nudge: ${cardName(card)}: ${reason}; nothing done`);
          settled.add(key(card));
        }
      }
      if (cards.every((card) => settled.has(key(card)))) retire.push(file);
    }
    return { resume, plan, logs, retire };
  }

  /**
   * Marks `card` acted on, in every waiting file.
   *
   * Returns:
   *   The files every card of which is now settled: they move to inbox/handled/ now.
   */
  settle(card: Card): string[] {
    const done: string[] = [];
    for (const [file, { cards, settled }] of this.files) {
      settled.add(key(card));
      if (cards.every((each) => settled.has(key(each)))) done.push(file);
    }
    return done;
  }

  /** Forgets a file once it has moved to inbox/handled/. */
  forget(file: string): void {
    this.files.delete(file);
  }
}
