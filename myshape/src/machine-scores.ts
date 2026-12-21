// The published benchmark an agent looked up for a machine's CPU and declared
// to the board (machine score; machines.markdown 「機器的算力」, contracts
// section 3.11). The board keeps the numbers as published, joins them by id
// to the machines of the report when it builds the page, and works out there
// what the chip's score comes to on a machine with fewer threads than the
// chip, such as a WSL one. A score measured by the aggregator always wins. A
// request is checked here, where it enters, and refused whole when any part
// of it is wrong; a stored entry that is not whole is skipped. Pure: looking
// the numbers up is the agent's work, and nothing here reaches the network.
import { isRecord } from "./files.js";
import { NAME_MAX, VALUE_MAX, isMachineId } from "./machines.js";
import type { DeclaredScore, Machine, Machines, Score } from "./machines.js";
import type { Frozen, Records } from "./records.js";
import { isLocalDate } from "./schedule-time.js";
import { oneLine } from "./topics.js";

export type { DeclaredScore } from "./machines.js";

/** The longest request, in UTF-8 bytes, checked before it is read. */
export const SCORE_BYTES_MAX = 4096;
/** The most machines the board keeps a declared score for. */
export const DECLARED_MAX = 64;
/** The most threads a chip may have. */
export const CHIP_THREADS_MAX = 4096;
/** The longest source address, in characters. */
export const SOURCE_MAX = 500;

/** The declared scores by machine id, as data/myshape/machine-scores.json keeps them. */
export interface ScoreStore {
  v: 1;
  scores: Record<string, DeclaredScore>;
}

export type ScoreResult =
  | { ok: true; changed: true; store: Frozen<ScoreStore>; line: string; records: Records }
  | { ok: true; changed: false; store: Frozen<ScoreStore>; line: string }
  | { ok: false; code: "refused" | "usage"; line: string };

export function emptyScores(): ScoreStore {
  return { v: 1, scores: {} };
}

/** What each field must be, as a refusal says it. */
const WANTED = {
  single: `要是大於 0、最多 ${VALUE_MAX} 的數字`,
  multi: `要是大於 0、最多 ${VALUE_MAX} 的數字`,
  threads: `要是 1 到 ${CHIP_THREADS_MAX} 的整數（晶片規格的執行緒數）`,
  cpu: `要是 CPU 的名稱，一行，最多 ${NAME_MAX} 個字`,
  source: `要是 https:// 開頭的網址，只用 ASCII 字元、不帶帳號密碼，最多 ${SOURCE_MAX} 個字`,
  date: "要是查到的那一天，寫成 YYYY-MM-DD",
} as const satisfies Record<keyof DeclaredScore, string>;

const FIELDS = Object.keys(WANTED);

/** An https address with the characters the page makes a link of (page/links.ts). */
const SOURCE = /^https:\/\/[\w[][\w\-.~:/?#[\]@!$&()*+,;=%]*$/;

function scoreNumber(raw: unknown): number | null {
  return typeof raw === "number" && raw > 0 && raw <= VALUE_MAX ? raw : null;
}

function chipThreads(raw: unknown): number | null {
  const whole = typeof raw === "number" && Number.isInteger(raw);
  return whole && raw >= 1 && raw <= CHIP_THREADS_MAX ? raw : null;
}

function cpuName(raw: unknown): string | null {
  return typeof raw === "string" ? oneLine(raw, NAME_MAX) : null;
}

function sourceAddress(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > SOURCE_MAX || !SOURCE.test(raw)) return null;
  if (!URL.canParse(raw)) return null;
  const { username, password } = new URL(raw);
  return username === "" && password === "" ? raw : null;
}

function dateText(raw: unknown): string | null {
  return typeof raw === "string" && isLocalDate(raw) ? raw : null;
}

/** The score in `raw`, or the first field that is not whole. */
function scoreOf(raw: Record<string, unknown>): DeclaredScore | keyof DeclaredScore {
  const parsed = {
    single: scoreNumber(raw["single"]),
    multi: scoreNumber(raw["multi"]),
    threads: chipThreads(raw["threads"]),
    cpu: cpuName(raw["cpu"]),
    source: sourceAddress(raw["source"]),
    date: dateText(raw["date"]),
  };
  const bad = (Object.keys(parsed) as (keyof DeclaredScore)[]).find(
    (name) => parsed[name] === null,
  );
  return bad === undefined ? (parsed as DeclaredScore) : bad;
}

/** The score a request's text gives, or why it is malformed. */
function requestedScore(text: string): { score: DeclaredScore } | { problem: string } {
  if (Buffer.byteLength(text) > SCORE_BYTES_MAX)
    return { problem: `跑分的 JSON 最多 ${SCORE_BYTES_MAX} 位元組。` };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { problem: "跑分不是合格的 JSON。" };
  }
  if (!isRecord(raw) || Object.keys(raw).some((name) => !FIELDS.includes(name)))
    return { problem: `跑分要是一個 JSON 物件，欄位就是 ${FIELDS.join("、")} 這六個。` };
  const score = scoreOf(raw);
  if (typeof score === "string") return { problem: `${score} ${WANTED[score]}。` };
  // A chip of one thread may well score a little lower on the multi-core test.
  if (score.multi < score.single && score.threads > 1)
    return { problem: "multi 比 single 小：看看兩個是不是填反了。" };
  return { score };
}

/** The entry of `id`, never a property every object has. */
function entryOf(scores: Frozen<ScoreStore["scores"]>, id: string): DeclaredScore | undefined {
  return Object.hasOwn(scores, id) ? scores[id] : undefined;
}

function numbersText({ single, multi, cpu, threads }: DeclaredScore): string {
  return `單核 ${single}、全部核心 ${multi}（${cpu}，${threads} 執行緒）`;
}

/** What the caller should know about the machine itself: not in the report now, or measured already. */
function machineNote(machines: Machines, id: string): string {
  const list = machines.kind === "ok" ? machines.machines : [];
  const found = list.find((machine) => machine.id === id);
  if (found !== undefined)
    return found.score === null ? "" : "；回報裡有這台自己量的分數，卡片照那個";
  const others =
    list.length === 0 ? "" : `（有的是 ${list.map((machine) => machine.id).join("、")}）`;
  return (
    `；aggregator 的回報裡現在沒有 ${id}${others}，先留著，有這台時才會顯示；` +
    `id 打錯的話用 machine score ${id} --clear 拿掉`
  );
}

/** Puts `score` on `id`, or changes nothing when it is already there. */
function declare(
  store: Frozen<ScoreStore>,
  id: string,
  score: DeclaredScore,
  machines: Machines,
): ScoreResult {
  const before = entryOf(store.scores, id);
  const note = machineNote(machines, id);
  const after = JSON.stringify(score);
  if (before !== undefined && JSON.stringify(before) === after)
    return { ok: true, changed: false, store, line: `ok ${id} 公布的跑分沒有變${note}` };
  if (before === undefined && Object.keys(store.scores).length >= DECLARED_MAX)
    return {
      ok: false,
      code: "refused",
      line:
        `已經有 ${DECLARED_MAX} 台機器填了跑分，沒有填上。` +
        "先用 machine score <機器 id> --clear 拿掉不用的（在 data/myshape/machine-scores.json）。",
    };
  const words = numbersText(score);
  return {
    ok: true,
    changed: true,
    store: { v: 1, scores: { ...store.scores, [id]: score } },
    line: `ok ${id} 已填上公布的跑分：${words}${note}`,
    records: [
      {
        kind: "machine.score_declared",
        topic: null,
        before: before === undefined ? "" : JSON.stringify(before),
        after,
        text: `機器 ${id} 填上公布的跑分：${words}，${score.date} 查，來源 ${score.source}`,
      },
    ],
  };
}

/** Takes the declared score of `id` away, or changes nothing when there is none. */
function clear(store: Frozen<ScoreStore>, id: string): ScoreResult {
  const before = entryOf(store.scores, id);
  if (before === undefined)
    return { ok: true, changed: false, store, line: `ok ${id} 本來就沒有填上的跑分` };
  const rest = Object.entries(store.scores).filter(([other]) => other !== id);
  return {
    ok: true,
    changed: true,
    store: { v: 1, scores: Object.fromEntries(rest) },
    line: `ok ${id} 公布的跑分已拿掉`,
    records: [
      {
        kind: "machine.score_cleared",
        topic: null,
        before: JSON.stringify(before),
        after: "",
        text: `機器 ${id} 公布的跑分拿掉了`,
      },
    ],
  };
}

function usage(line: string): ScoreResult {
  return { ok: false, code: "usage", line };
}

/**
 * One `machine-score` request: `id` with the score as JSON `text`, or with
 * `clear: true`. A score for a machine `machines`, the last report's, does
 * not have is kept, and the answer says so.
 */
export function changeScore(
  store: Frozen<ScoreStore>,
  args: Record<string, unknown>,
  machines: Machines,
): ScoreResult {
  const { id, text, clear: cleared } = args;
  if (!isMachineId(id)) return usage("machine score 需要機器 id（aggregator 回報裡那台的 id）。");
  if (cleared === true && text === undefined) return clear(store, id);
  if (cleared !== undefined || typeof text !== "string")
    return usage("machine score 要有跑分的 JSON 或 --clear，兩者擇一。");
  const asked = requestedScore(text);
  return "problem" in asked ? usage(asked.problem) : declare(store, id, asked.score, machines);
}

/** The contents of a machine-scores.json; an entry that is not whole is skipped. */
export function parseScores(raw: unknown): ScoreStore {
  if (!isRecord(raw) || raw["v"] !== 1) throw new Error("expected an object with v: 1");
  const stored = isRecord(raw["scores"]) ? Object.entries(raw["scores"]) : [];
  const whole = stored.flatMap(([id, entry]): [string, DeclaredScore][] => {
    const score = isMachineId(id) && isRecord(entry) ? scoreOf(entry) : "single";
    return typeof score === "string" ? [] : [[id, score]];
  });
  return { v: 1, scores: Object.fromEntries(whole) };
}

/**
 * The multi-core score a machine with `threads` threads gets from a published
 * one: single x threads^a, with a = ln(multi / single) / ln(chip's threads),
 * the curve that is the single-core score at one thread and the multi-core
 * one at all of the chip's. The published score, and no estimate, for a
 * machine with all of the threads, for one whose threads are not known, and
 * for numbers that give no curve; an estimate is never above it.
 */
export function multiAt(
  { single, multi, threads: all }: Pick<DeclaredScore, "single" | "multi" | "threads">,
  threads: number | null,
): { multi: number; estimated: boolean } {
  const curve = single > 0 && multi >= single && all > 1;
  if (!curve || threads === null || !(threads >= 1 && threads < all))
    return { multi, estimated: false };
  const power = Math.log(multi / single) / Math.log(all);
  return { multi: Math.min(multi, single * threads ** power), estimated: true };
}

function publishedScore(score: DeclaredScore, machine: Machine): Score {
  const { multi, estimated } = multiAt(score, machine.threads);
  return {
    single: score.single,
    multi,
    threads: score.threads,
    measured_epoch: null,
    published: { ...score, estimated },
  };
}

/** The report's machines, each without a measured score given the one declared under its id. */
export function withDeclared(machines: Machines, scores: Frozen<ScoreStore["scores"]>): Machines {
  if (machines.kind !== "ok") return machines;
  const joined = machines.machines.map((machine) => {
    const declared = machine.score === null ? entryOf(scores, machine.id) : undefined;
    return declared === undefined
      ? machine
      : { ...machine, score: publishedScore(declared, machine) };
  });
  return { ...machines, machines: joined };
}
