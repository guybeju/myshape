// Standing watches ("把關"): a recorded condition, "one of these files changed
// on this branch", that means something must be looked at again. agg/watches.json
// holds all of them (spec/state-files.markdown). `agg-state.mjs watch` adds and
// retires them while no supervisor runs; no planner or worker output reaches the
// file.
//
// push_branch (forge.ts) asks `look` about the one commit it is to push, after
// its own .github/ check. A commit that touches a watched file is refused with a
// question for the user, and the question carries what it asks about in a field
// of its own (WatchMark). `settle` records the answer from that field, never
// from a question's text, so a question a worker wrote records nothing. A file
// that cannot be used, or a git command that fails, refuses the push.
//
// File names in a question come from the worker's branch: they are shown as
// ASCII, cut short, and never put into the command the user is given.

import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type {
  QueuedEntry,
  WatchAnswer,
  WatchesFile,
  WatchHit,
  WatchMark,
  WatchRecord,
  WatchTrigger,
} from "#agg/state-files.js";

import type { Git } from "./commands.js";
import type { HoldRequest } from "./ending.js";

export const WATCHES_FILE = "watches.json";
/** The most a watches.json may hold: bytes, watches, paths in one repository, answers of one kind. */
export const WATCH_LIMITS = { bytes: 1024 * 1024, watches: 100, paths: 500, answers: 40 } as const;
/** The kind of the queue entry each watch keeps; no planner's task has it. */
export const WATCH_KIND = "watch";

/** The two choices of a watch's question. */
export const LOOKED = "看過了，推送";
export const DO_NOT_PUSH = "不要推送";

const NUMBER_MAX = 1_000_000;
const TEXT_MAX = 200;
/** What one question shows at most: a worker's commit must not make it too long for the board. */
const SHOWN = { watches: 5, files: 5, paths: 10, bases: 3 } as const;

/** A full commit id, SHA-1 or SHA-256. */
const COMMIT = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
const ID = /^[a-z0-9][a-z0-9-]{0,59}$/;
const TOPIC = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$/;
const REPO = /^github\.com\/[A-Za-z0-9-]+\/(?!\.{1,2}$)(?!.*\.git$)[A-Za-z0-9._-]+$/;
const BRANCH = /^(?!.*(\.\.|\/\/|\/\.|\/$))[A-Za-z0-9_][A-Za-z0-9._/-]*$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const NOT_PLAIN = /[\p{C}\p{Zl}\p{Zp}]/u;
/** The owner and name a remote's URL ends in, whatever host or ssh alias it names. */
const OWNER_AND_NAME = /([^/:]+)\/+([^/]+?)(?:\.git)?\/*$/;

export const WATCH_TEXT = {
  unreadable: (path: string, why: string) => `不能用把關的紀錄 ${path}：${why}`,
  compare: "比對把關的檔案失敗",
  stopped: (sha: string, names: string, files: string) =>
    `版本 ${sha} 改了把關（${names}）的檔案 ${files}，要使用者先看過。這次工作結束後 supervisor 會替你問使用者；你不用自己問，也不用再推這個版本，現在就結束這次工作`,
  refusedBefore: (sha: string) => `使用者看過版本 ${sha}，選了「${DO_NOT_PUSH}」`,
} as const;

/** What the text of a watches.json says, or why it is not valid. */
export type Parsed = { ok: true; file: WatchesFile } | { ok: false; why: string };

/** What a watches.json says; `file` is undefined when there is none. */
export type Read = Parsed | { ok: true; file: undefined };

/** Whether a push may go on; `question` is what to ask the user first. */
export type Look = { ok: true } | { ok: false; why: string; question?: HoldRequest };

/** The push to compare: where it goes, and the two commits, both in `pushRepo`. */
export interface Push {
  url: string;
  defaultBranch: string;
  pushRepo: string;
  tip: string;
  sha: string;
}

// --- the file -----------------------------------------------------------------

type Json = Record<string, unknown>;
type Forms = Readonly<Record<string, (value: unknown) => boolean>>;

function isRecord(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function matches(form: RegExp): (value: unknown) => boolean {
  return (value) => typeof value === "string" && form.test(value);
}

/** One line of text without control, format or line separator characters. */
function isLine(value: unknown): value is string {
  if (typeof value !== "string" || value === "") return false;
  return [...value].length <= TEXT_MAX && !NOT_PLAIN.test(value);
}

function isDate(value: unknown): boolean {
  if (typeof value !== "string" || !DATE.test(value)) return false;
  const day = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(day.getTime()) && day.toISOString().startsWith(value);
}

function isNumber(value: unknown): value is number {
  return Number.isInteger(value) && Number(value) >= 1 && Number(value) <= NUMBER_MAX;
}

/** An exact path, a folder that ends in `/`, or a path with one `*`: text, never a pattern. */
function isWatchedPath(value: unknown): boolean {
  if (!isLine(value)) return false;
  const folder = value.endsWith("/");
  const names = (folder ? value.slice(0, -1) : value).split("/");
  const stars = value.split("*").length - 1;
  return !names.some((name) => ["", ".", ".."].includes(name)) && stars <= (folder ? 0 : 1);
}

function isList(value: unknown, item: (entry: unknown) => boolean): boolean {
  return Array.isArray(value) && value.length > 0 && value.every(item);
}

const ANSWER: Forms = { head: matches(COMMIT), k: (value) => isList(value, isNumber), at: isLine };

function areAnswers(value: unknown): boolean {
  return Array.isArray(value) && value.every((answer) => wrongIn(answer, "it", ANSWER) === "");
}

const TRIGGER: Forms = {
  k: isNumber,
  kind: (value) => value === "paths",
  repo: matches(REPO),
  branch: (value) => isLine(value) && BRANCH.test(value),
  paths: (value) => isList(value, isWatchedPath),
};

const WATCH: Forms = {
  id: matches(ID),
  title: isLine,
  // oxlint-disable-next-line unicorn/no-thenable -- the record's field name; nothing awaits this.
  then: isLine,
  topic: matches(TOPIC),
  hold_until: isDate,
  triggers: (value) => isList(value, isRecord),
  clears: areAnswers,
  refusals: areAnswers,
};

const FILE: Forms = { v: (value) => value === 1, next_k: isNumber, watches: Array.isArray };

/** What keeps `value` from being an object of exactly these fields, or nothing. */
function wrongIn(value: unknown, what: string, forms: Forms): string {
  if (!isRecord(value)) return `${what} is not an object`;
  const unknown = Object.keys(value).find((name) => !Object.hasOwn(forms, name));
  if (unknown !== undefined) return `${what} has the unknown field ${quoteName(unknown)}`;
  const bad = Object.keys(forms).find((name) => forms[name]?.(value[name]) !== true);
  return bad === undefined ? "" : `${what} has a value for ${bad} that is not allowed`;
}

function wrongTrigger(value: unknown, what: string): string {
  const kind = isRecord(value) ? value["kind"] : undefined;
  if (typeof kind === "string" && kind !== "paths")
    return `a trigger of the kind ${quoteName(kind)} is not supported here`;
  return wrongIn(value, `a trigger of ${what}`, TRIGGER);
}

function wrongWatch(value: unknown): string {
  const id = isRecord(value) && typeof value["id"] === "string" ? ` ${quoteName(value["id"])}` : "";
  const what = id === "" ? "a watch" : `the watch${id}`;
  const wrong = wrongIn(value, what, WATCH);
  if (wrong !== "") return wrong;
  return firstWrong((value as WatchRecord).triggers.map((each) => wrongTrigger(each, what)));
}

function firstWrong(problems: readonly string[]): string {
  return problems.find((problem) => problem !== "") ?? "";
}

/** What the watches break together: a number or id used twice, or one of the limits. */
function wrongTogether({ watches, next_k: next }: WatchesFile): string {
  const triggers = watches.flatMap((each) => each.triggers);
  const numbers = new Set(triggers.map(({ k }) => k).filter((k) => k < next));
  if (numbers.size !== triggers.length) return "a trigger number is used twice or not below next_k";
  if (new Set(watches.map(({ id }) => id)).size !== watches.length)
    return "two watches have the same id";
  if (watches.length > WATCH_LIMITS.watches)
    return `it has more than ${WATCH_LIMITS.watches} watches`;
  const counts = new Map<string, number>();
  for (const { repo, paths } of triggers) {
    const name = repo.toLowerCase();
    counts.set(name, (counts.get(name) ?? 0) + paths.length);
  }
  const over = [...counts].find(([, count]) => count > WATCH_LIMITS.paths);
  return over === undefined
    ? ""
    : `it has more than ${WATCH_LIMITS.paths} watched paths in ${over[0]}`;
}

function wrongFile(doc: unknown): string {
  if (!isRecord(doc)) return "it is not an object";
  if (doc["v"] !== 1)
    return Number(doc["v"]) > 1 ? "it was written by a newer version" : "v is not 1";
  const wrong = wrongIn(doc, "it", FILE);
  if (wrong !== "") return wrong;
  const file = doc as unknown as WatchesFile;
  return firstWrong(file.watches.map(wrongWatch)) || wrongTogether(file);
}

/** The watches in the text of a watches.json, or why it is not valid. */
export function parseWatches(text: string): Parsed {
  if (Buffer.byteLength(text) > WATCH_LIMITS.bytes)
    return { ok: false, why: `it is over ${WATCH_LIMITS.bytes} bytes` };
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    return { ok: false, why: "it is not valid JSON" };
  }
  const why = wrongFile(doc);
  return why === "" ? { ok: true, file: doc as WatchesFile } : { ok: false, why };
}

/** `file` as it would be read once written, so that no writer makes a file no reader takes. */
export function checkedWatches(file: WatchesFile): Parsed {
  return parseWatches(`${JSON.stringify(file)}\n`);
}

/** The watches in the file at `path`, or why it cannot be used. No file is no watches. */
export function readWatches(path: string): Read {
  try {
    // The path itself, not what a link there leads to.
    const stat = lstatSync(path);
    if (!stat.isFile() || (stat.mode & 0o777) !== 0o600 || stat.nlink !== 1)
      return {
        ok: false,
        why: "it is not a private file (a regular file, mode 0600, with one name)",
      };
    return parseWatches(readFileSync(path, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { ok: true, file: undefined };
    return { ok: false, why: (error as Error).message };
  }
}

// --- the comparison -------------------------------------------------------------

/**
 * Whether a changed file is under a watched path. A folder also covers the entry
 * of its own name: a submodule or a link in its place is listed as that.
 */
export function covers(watched: string, name: string): boolean {
  if (watched.endsWith("/")) return name.startsWith(watched) || name === watched.slice(0, -1);
  const [before = "", after] = watched.split("*");
  if (after === undefined) return name === watched;
  const room = name.length >= before.length + after.length;
  return room && name.startsWith(before) && name.endsWith(after);
}

/** A file name as ASCII in quotes, cut after 200 characters: it cannot reach a screen raw. */
export function quoteName(name: string): string {
  const ascii = JSON.stringify(name)
    .slice(1, -1)
    .replaceAll(
      /[^\x20-\x7E]/g,
      (unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`,
    );
  return ascii.length <= TEXT_MAX ? `"${ascii}"` : `"${ascii.slice(0, TEXT_MAX)}..."`;
}

/** Whether a watched repository is the one this remote URL names, on any host. */
function sameRepo(repo: string, url: string): boolean {
  const [, owner = "", name = ""] = OWNER_AND_NAME.exec(url) ?? [];
  return repo.toLowerCase() === `github.com/${owner}/${name}`.toLowerCase();
}

/** The watches with a trigger for this repository and branch, with those triggers only. */
function watchesOf(file: WatchesFile | undefined, push: Push): WatchRecord[] {
  const onTarget = ({ repo, branch }: WatchTrigger) =>
    branch === push.defaultBranch && sameRepo(repo, push.url);
  return (file?.watches ?? [])
    .map((each) => ({ ...each, triggers: each.triggers.filter(onTarget) }))
    .filter((each) => each.triggers.length > 0);
}

interface Compared {
  bases: string[];
  files: string[];
}

/**
 * Every file the pushed commit changes since it left the default branch, as
 * both names of a rename; the lists of several merge bases are joined.
 *
 * Returns:
 *   undefined when git did not give the whole answer.
 */
async function compare(git: Git, { pushRepo, tip, sha }: Push): Promise<Compared | undefined> {
  const found = await git.git(pushRepo, "merge-base", "--all", tip, sha);
  const bases = found.stdout.trim().split("\n");
  if (found.status !== 0 || !bases.every((base) => COMMIT.test(base))) return undefined;
  const files = new Set<string>();
  for (const base of bases) {
    const diff = await git.git(pushRepo, ...DIFF, "--name-only", "-z", base, sha);
    if (diff.status !== 0) return undefined;
    for (const name of diff.stdout.split("\0").filter(Boolean)) files.add(name);
  }
  return { bases, files: [...files] };
}

const DIFF = ["diff", "--no-renames", "--ignore-submodules=none"] as const;

/** One watch a commit touches: the triggers that matched, by which paths, and the files. */
interface Hit {
  watch: WatchRecord;
  k: number[];
  paths: string[];
  files: string[];
}

function hitOf(watch: WatchRecord, triggers: readonly WatchTrigger[], files: string[]): Hit {
  const matched = triggers
    .map(({ k, paths }) => ({
      k,
      paths: paths.filter((path) => files.some((name) => covers(path, name))),
    }))
    .filter(({ paths }) => paths.length > 0);
  const paths = matched.flatMap((each) => each.paths);
  return {
    watch,
    k: matched.map(({ k }) => k),
    paths,
    files: files.filter((name) => paths.some((path) => covers(path, name))),
  };
}

function answered(answers: readonly WatchAnswer[], head: string, k: number): boolean {
  return answers.some((answer) => answer.head === head && answer.k.includes(k));
}

/** The hits the user has not let through at `head`. */
function openHits(watches: readonly WatchRecord[], files: string[], head: string): Hit[] {
  return watches
    .map((watch) => {
      const open = watch.triggers.filter(({ k }) => !answered(watch.clears, head, k));
      return hitOf(watch, open, files);
    })
    .filter(({ k }) => k.length > 0);
}

// --- the question ---------------------------------------------------------------

/** `text` as one word of a POSIX shell. */
function shellWord(text: string): string {
  return `'${text.replaceAll("'", String.raw`'\''`)}'`;
}

/** A watched path as git reads it on a command line: only its one `*` stands for anything. */
function pathspec(path: string): string {
  if (!path.includes("*")) return `:(literal)${path.replace(/\/$/, "")}`;
  return `:(top)${path.replaceAll(/[\\[?]/g, String.raw`\$&`)}`;
}

/** The commands that show the change, one for each of the first merge bases. */
function showCommands(push: Push, bases: readonly string[], hits: readonly Hit[]): string[] {
  const specs = [...new Set(hits.flatMap((hit) => hit.paths).map(pathspec))].map(shellWord);
  const only = specs.length > SHOWN.paths ? "" : ` -- ${specs.join(" ")}`;
  const repo = `git -C ${shellWord(push.pushRepo)}`;
  const shown = bases.slice(0, SHOWN.bases);
  const lines = shown.map((base) => `${repo} ${DIFF.join(" ")} ${base} ${push.sha}${only}`);
  if (bases.length === shown.length) return lines;
  const all = `${repo} merge-base --all ${push.tip} ${push.sha}`;
  return [...lines, `分支有 ${bases.length} 個起點，上面是前 ${shown.length} 個。列出全部：`, all];
}

/** The changed files in one phrase: the first, and how many there are. */
function phrase(hits: readonly Hit[]): string {
  const files = new Set(hits.flatMap((hit) => hit.files));
  const [first = ""] = files;
  return `${quoteName(first)}${files.size > 1 ? ` 等 ${files.size} 個檔案` : ""}`;
}

function markOf({ watch, k, files }: Hit): WatchHit {
  const shown = files.slice(0, SHOWN.files).map(quoteName);
  return { id: watch.id, k, files: shown, more: files.length - shown.length };
}

function hitLines(hit: Hit): string[] {
  const { files, more } = markOf(hit);
  const { title, id, then } = hit.watch;
  const rest = more > 0 ? [`  另外 ${more} 個檔案`] : [];
  return [`把關「${title}」（${id}）：${then}`, ...files.map((name) => `  ${name}`), ...rest];
}

/** What is said of each watch: the first ones in full, the others by their ids. */
function watchLines(hits: readonly Hit[]): string[] {
  const others = hits.slice(SHOWN.watches).map(({ watch }) => watch.id);
  const rest = others.length > 0 ? [`另外也碰到把關：${others.join("、")}`] : [];
  return [...hits.slice(0, SHOWN.watches).flatMap(hitLines), ...rest];
}

function questionOf(push: Push, bases: readonly string[], hits: readonly Hit[]): HoldRequest {
  const question = [
    `這個分支在版本 ${push.sha} 改了 ${phrase(hits)}，看過了嗎？`,
    ...watchLines(hits),
    "分支還沒有推到 GitHub。要看改動，在跑 supervisor 的這台電腦上執行：",
    ...showCommands(push, bases, hits),
    `「${LOOKED}」只放行這個版本，之後有新的提交會再問一次。「${DO_NOT_PUSH}」不推這個版本，也不再問。`,
    `選項：${LOOKED} | ${DO_NOT_PUSH}`,
  ];
  const many = hits.length > 1 ? `等 ${hits.length} 條` : "";
  return {
    title: `把關「${hits[0]?.watch.title ?? ""}」${many}`,
    question: question.join("\n"),
    onAnswer: "release",
    watch: { head: push.sha, hits: hits.map(markOf) },
  };
}

// --- the supervisor's watches ------------------------------------------------------

/** The queue entry that keeps a watch's topic. No task id ends in `.watch`. */
function queuedEntry(watch: WatchRecord): QueuedEntry {
  return {
    id: `${watch.id}.watch`,
    kind: WATCH_KIND,
    title: `把關：${watch.title}`,
    hold: `把關中，不是要做的工作；${watch.hold_until} 再看一次這條把關還要不要留`,
    captain: false,
    blockers: [],
    topic_hint: watch.topic,
    hold_until: watch.hold_until,
  };
}

/** `answers` with one more, for `head` in one entry, the oldest dropped past the limit. */
function withAnswer(answers: readonly WatchAnswer[], { head, k, at }: WatchAnswer): WatchAnswer[] {
  const before = answers.filter((answer) => answer.head === head).flatMap((answer) => answer.k);
  const others = answers.filter((answer) => answer.head !== head);
  return [...others, { head, k: [...new Set([...before, ...k])], at }].slice(-WATCH_LIMITS.answers);
}

const ANSWERS: ReadonlyMap<string, "clears" | "refusals"> = new Map([
  [LOOKED, "clears"],
  [DO_NOT_PUSH, "refusals"],
]);

export interface WatchesDeps {
  /** The agent's state directory. */
  agg: string;
  save: (file: WatchesFile) => void;
  log: (line: string) => void;
  /** The UTC ISO time now. */
  now: () => string;
}

/** The watches of one board, as the supervisor uses them; every use reads the file again. */
export class Watches {
  /** The queue entries of the live watches: they keep their topics and are never started. */
  queued: readonly QueuedEntry[] = [];
  private readonly path: string;

  constructor(private readonly deps: WatchesDeps) {
    this.path = join(deps.agg, WATCHES_FILE);
  }

  /**
   * Makes the queue entries from the file; while it cannot be used, the ones
   * the last run left in the queue stay.
   *
   * Returns:
   *   The rest of the stored queue: the work.
   */
  load<Entry extends QueuedEntry>(stored: readonly Entry[]): Entry[] {
    const read = readWatches(this.path);
    if (read.ok) this.queued = (read.file?.watches ?? []).map(queuedEntry);
    else {
      this.queued = stored.filter(({ kind }) => kind === WATCH_KIND);
      this.deps.log(`${this.path} cannot be used, so no worker's push goes through: ${read.why}`);
    }
    return stored.filter(({ kind }) => kind !== WATCH_KIND);
  }

  /** Whether the watches let this commit be pushed, compared by git in the push repository. */
  async look(git: Git, push: Push): Promise<Look> {
    const read = readWatches(this.path);
    if (!read.ok) return { ok: false, why: WATCH_TEXT.unreadable(this.path, read.why) };
    const watches = watchesOf(read.file, push);
    if (watches.length === 0) return { ok: true };
    const compared = await compare(git, push);
    if (compared === undefined) return { ok: false, why: WATCH_TEXT.compare };
    const hits = openHits(watches, compared.files, push.sha);
    if (hits.length === 0) return { ok: true };
    if (hits.some(({ watch, k }) => k.some((one) => answered(watch.refusals, push.sha, one))))
      return { ok: false, why: WATCH_TEXT.refusedBefore(push.sha) };
    const names = hits.map(({ watch }) => watch.id).join("、");
    return {
      ok: false,
      why: WATCH_TEXT.stopped(push.sha, names, phrase(hits)),
      question: questionOf(push, compared.bases, hits),
    };
  }

  /**
   * Records the user's answer to the question that carries `mark`: its commit,
   * for the triggers it asked about that are still there. Only the two choices,
   * word for word, record anything. What cannot be recorded is logged; the
   * commit then stays unanswered, and its next push asks again.
   */
  settle(mark: WatchMark | undefined, answer: string): void {
    const list = ANSWERS.get(answer);
    if (mark === undefined || list === undefined) return;
    try {
      const read = readWatches(this.path);
      if (!read.ok) throw new Error(read.why);
      if (read.file !== undefined) this.record(read.file, mark, list);
    } catch (error) {
      const why = (error as Error).message;
      this.deps.log(
        `the answer about ${mark.head} was not recorded, so its push asks again: ${why}`,
      );
    }
  }

  private record(file: WatchesFile, { head, hits }: WatchMark, list: "clears" | "refusals"): void {
    const at = this.deps.now();
    const watches = file.watches.map((watch) => {
      const asked = hits.filter((hit) => hit.id === watch.id).flatMap((hit) => hit.k);
      const k = asked.filter((one) => watch.triggers.some((trigger) => trigger.k === one));
      return k.length === 0
        ? watch
        : { ...watch, [list]: withAnswer(watch[list], { head, k, at }) };
    });
    const checked = checkedWatches({ ...file, watches });
    if (!checked.ok) throw new Error(checked.why);
    this.deps.save(checked.file);
  }
}
