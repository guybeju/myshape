// The captain's 延後 on 待辦's cards: a card put out of the way for exactly
// 24 or 72 hours, after which it is back where it was, by itself. The board
// keeps it in data/myshape/snoozes.json, which only this module writes, on a
// press of the page's one route (api.ts cards/snooze), and sends the cards
// still put off to the page in GET /api/state (pageSnoozes). It is never sent
// to the aggregator: a 延後 is no record, outbox entry, notice or write, in no
// feed or deliver data, so nothing the aggregator reads changes, and the
// lifecycle's clocks and reminders run as if the card had not been put off
// (spec/lifecycle.markdown 4).
import { createHash } from "node:crypto";
import { isRecord, readJsonFile, writeFileAtomic } from "./files.js";
import type { HoldView, TodoView, TurnView } from "./view.js";

/** The socket's name for a 延後: refused there like every press only the page makes (ops.ts). */
export const SNOOZE_OP = "card-snooze";

/** The kinds of card 待辦 can put off: a 要你動手 item and every card of 等你決定. */
const KINDS = ["todo", "hold", "close", "idle", "stall"] as const;
export type SnoozeKind = (typeof KINDS)[number];

/** How many days a press puts a card off for; 0 takes the 延後 back. */
const DAYS = [0, 1, 3];
const DAY_MS = 86_400_000;
/** The longest card key a request may name; a card the board has is always shorter. */
const KEY_MAX = 512;
/** Read and written by the service's account only: no other account reads the file. */
const FILE_MODE = 0o600;

interface Snooze {
  /** When the card comes back, exactly 24 or 72 hours after `at`. */
  until: string;
  /** When the captain pressed 延後. */
  at: string;
}

/** Each card put off, by its identity (cardIdentity). */
export type Snoozes = Readonly<Record<string, Readonly<Snooze>>>;

/**
 * The cards 待辦 can put off now, by the address the page names them with
 * (kind, a tab, key), each with the identity its 延後 is kept under.
 */
export type SnoozeCards = ReadonlyMap<string, string>;

/** A card put off, as the page gets it: what it is and when it comes back. */
export interface PageSnooze {
  kind: SnoozeKind;
  key: string;
  until: string;
}

export type SnoozeResult =
  | { ok: true; changed: boolean; snoozes: Snoozes; line: string }
  | { ok: false; code: "usage" | "refused"; line: string };

/** What of the board's view tells which cards wait on the captain. */
export interface CardSource {
  turns: readonly TurnView[];
  todos: readonly Pick<TodoView, "task" | "state">[];
  holds: readonly Pick<HoldView, "home" | "task" | "question">[];
}

function address(kind: SnoozeKind, key: string): string {
  return `${kind}\t${key}`;
}

/** A decision is the same card while its question is: a new question on the same task is another. */
function questionHash(question: string): string {
  return createHash("sha256").update(question).digest("hex").slice(0, 16);
}

/**
 * The cards in 待辦 that wait on the captain: every 要你動手 item not yet
 * claimed and every card of 等你決定. A decision's identity adds its
 * question's hash to its home and task; every other card's is its address.
 */
export function snoozableCards(view: CardSource): SnoozeCards {
  const cards = new Map<string, string>();
  for (const todo of view.todos)
    if (todo.state !== "claimed") cards.set(address("todo", todo.task), address("todo", todo.task));
  for (const turn of view.turns) cards.set(address(turn.kind, turn.key), turnIdentity(view, turn));
  return cards;
}

function turnIdentity(view: CardSource, turn: TurnView): string {
  const hold = view.holds.find((entry) => `${entry.home}\t${entry.task}` === turn.key);
  if (turn.kind !== "hold" || hold === undefined) return address(turn.kind, turn.key);
  return `${address("hold", turn.key)}\t${questionHash(hold.question)}`;
}

/** The cards still put off at `nowMs`, by kind and key, for the page; a card whose identity changed is not one. */
export function pageSnoozes(snoozes: Snoozes, cards: SnoozeCards, nowMs: number): PageSnooze[] {
  const shown: PageSnooze[] = [];
  for (const [at, identity] of cards) {
    const entry = snoozes[identity];
    if (entry === undefined || Date.parse(entry.until) <= nowMs) continue;
    const [kind, ...key] = at.split("\t");
    shown.push({ kind: kind as SnoozeKind, key: key.join("\t"), until: entry.until });
  }
  return shown;
}

/** The entries for cards still on the board and not yet back. */
function pruned(snoozes: Snoozes, cards: SnoozeCards, nowMs: number): Record<string, Snooze> {
  const live = new Set(cards.values());
  return Object.fromEntries(
    Object.entries(snoozes).filter(
      ([identity, entry]) => live.has(identity) && Date.parse(entry.until) > nowMs,
    ),
  );
}

type Press = { kind: SnoozeKind; key: string; days: number };

/** The press a request names, or what is wrong with it. */
function pressOf(args: Record<string, unknown>): Press | string {
  const { kind, key, days } = args;
  const known = KINDS.find((name) => name === kind);
  if (known === undefined) return `kind 要是 ${KINDS.join("、")} 之一。`;
  if (typeof key !== "string" || key === "" || key.length > KEY_MAX)
    return `key 要是 1 到 ${KEY_MAX} 個字的卡片代號。`;
  if (typeof days !== "number" || !DAYS.includes(days))
    return "days 要是 1、3（延後）或 0（取消延後）。";
  return { kind: known, key, days };
}

/**
 * One press of 延後 or 取消延後 on the snoozes as they are. Every press first
 * drops the entries of cards that came back or left the board, or whose
 * identity changed. Putting off a card the board does not have is refused;
 * taking one back that is gone is not.
 */
export function changeSnooze(
  snoozes: Snoozes,
  args: Record<string, unknown>,
  cards: SnoozeCards,
  nowMs: number,
): SnoozeResult {
  const press = pressOf(args);
  if (typeof press === "string") return { ok: false, code: "usage", line: press };
  const identity = cards.get(address(press.kind, press.key));
  if (identity === undefined && press.days > 0)
    return { ok: false, code: "refused", line: "這張卡已經不在「待辦」了，沒有延後。" };
  const next = pruned(snoozes, cards, nowMs);
  if (identity !== undefined) delete next[identity];
  const until = new Date(nowMs + press.days * DAY_MS).toISOString();
  if (identity !== undefined && press.days > 0)
    next[identity] = { until, at: new Date(nowMs).toISOString() };
  const changed = JSON.stringify(next) !== JSON.stringify(snoozes);
  const line = press.days > 0 ? `已延後 ${press.days} 天，到 ${until}。` : "已取消延後。";
  return { ok: true, changed, snoozes: next, line };
}

function parseEntry(raw: unknown): Snooze | null {
  if (!isRecord(raw)) return null;
  const { until, at } = raw;
  if (typeof until !== "string" || typeof at !== "string") return null;
  return Number.isNaN(Date.parse(until)) || Number.isNaN(Date.parse(at)) ? null : { until, at };
}

/**
 * The entries of a snoozes.json it can read; anything else is no 延後. The
 * result has no prototype, and a `__proto__` key is no card's identity, so a
 * file cannot reach Object.prototype or make an inherited name look put off.
 */
export function parseSnoozes(raw: unknown): Snoozes {
  if (!isRecord(raw) || raw["v"] !== 1 || !isRecord(raw["snoozes"])) return {};
  const snoozes: Record<string, Snooze> = Object.create(null);
  for (const [identity, value] of Object.entries(raw["snoozes"])) {
    if (identity === "__proto__") continue;
    const entry = parseEntry(value);
    if (entry !== null) snoozes[identity] = entry;
  }
  return snoozes;
}

/** The file's snoozes; a missing file is none, and one it cannot read is none and a line for the log. */
export function readSnoozes(file: string): { snoozes: Snoozes; problem: string | null } {
  try {
    return { snoozes: parseSnoozes(readJsonFile(file)), problem: null };
  } catch (error) {
    return {
      snoozes: {},
      problem: `snoozes.json 讀不懂，當作沒有延後的卡（${(error as Error).message}）`,
    };
  }
}

/** Runs one press and, when it changed anything, rewrites the file; a failed write saves nothing. */
export function pressSnooze(
  file: string,
  snoozes: Snoozes,
  args: Record<string, unknown>,
  cards: SnoozeCards,
  nowMs: number,
): SnoozeResult {
  const result = changeSnooze(snoozes, args, cards, nowMs);
  if (!result.ok || !result.changed) return result;
  try {
    const text = `${JSON.stringify({ v: 1, snoozes: result.snoozes }, null, 2)}\n`;
    writeFileAtomic(file, text, FILE_MODE);
  } catch (error) {
    return { ok: false, code: "refused", line: `延後沒有存下來（${(error as Error).message}）。` };
  }
  return result;
}
