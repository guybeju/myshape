// What an occurrence's close carries besides its outcome and note: a link to
// the result (a web address, or a report in the home's data/) and the
// sub-items done in it, each with its own outcome and, optionally, the topic
// it reports on (schedule close --link, --parts; contracts section 3.9). A
// request is checked here, where it enters, and refused whole when any part of
// it is wrong; a stored entry reads back only the fields that are whole. Pure:
// whether the board can open a report is asked of the caller's ReportCheck.
import { isRecord } from "./files.js";
import type { Frozen } from "./records.js";
import { isWebLink } from "./result-link.js";
import { GOAL_MAX, NAME_MAX, isValidTopicId, oneLine, resolveTopicId } from "./topics.js";
import type { TopicState } from "./topics.js";

export const PART_OUTCOMES = ["done", "skipped", "failed"] as const;
export type PartOutcome = (typeof PART_OUTCOMES)[number];

/** One sub-item of an occurrence; `topic` is a topic it reports on, as it was when stored. */
export interface RecentPart {
  name: string;
  outcome: PartOutcome;
  note?: string;
  link?: string;
  topic?: string;
}

/** The result fields a close adds to its entry in `recent`. */
export interface CloseResult {
  link?: string;
  parts?: RecentPart[];
}

/** The data/... name of the report a link leads to, or why the board cannot open it (report-file.ts). */
export type ReportCheck = (link: string) => { name: string } | { problem: string };

/**
 * Why a request's result fields are refused: malformed (usage), or naming no
 * live topic or no report the board can open.
 */
export interface ResultProblem {
  code: "usage" | "refused";
  problem: string;
}

/** The longest link, in code points: an address or a path, not a document. */
export const LINK_MAX = 500;
/** The most parts one occurrence reports. */
export const PARTS_MAX = 20;
/** The longest --parts text, in UTF-8 bytes, checked before it is read. */
export const PARTS_BYTES_MAX = 8192;

const PART_FIELDS = new Set(["name", "outcome", "note", "link", "topic"]);

function usage(problem: string): ResultProblem {
  return { code: "usage", problem };
}

function isProblem(value: unknown): value is ResultProblem {
  return isRecord(value) && typeof value["problem"] === "string";
}

function linkText(raw: unknown): string | null {
  return typeof raw === "string" ? oneLine(raw, LINK_MAX) : null;
}

function noteText(raw: unknown): string | null {
  return typeof raw === "string" ? oneLine(raw, GOAL_MAX) : null;
}

function isPartOutcome(raw: unknown): raw is PartOutcome {
  return typeof raw === "string" && (PART_OUTCOMES as readonly string[]).includes(raw);
}

function topicText(raw: unknown): string | null {
  return typeof raw === "string" && isValidTopicId(raw) ? raw : null;
}

/** The optional fields of a part that are given and whole; null for one given and not whole. */
const OPTIONAL: Record<"note" | "link" | "topic", (raw: unknown) => string | null> = {
  note: noteText,
  link: linkText,
  topic: topicText,
};

const WANTED: Record<"note" | "link" | "topic", string> = {
  note: `要是一行，最多 ${GOAL_MAX} 個字`,
  link: `要是一行網址或路徑，最多 ${LINK_MAX} 個字`,
  topic: "要是議題 id",
};

/** A part's name and outcome, or the field that is not whole. */
function required(raw: Record<string, unknown>): RecentPart | "name" | "outcome" {
  const name = typeof raw["name"] === "string" ? oneLine(raw["name"], NAME_MAX) : null;
  if (name === null) return "name";
  const outcome = raw["outcome"];
  return isPartOutcome(outcome) ? { name, outcome } : "outcome";
}

/** One part of a request, with its topic as written, or why it is refused. */
function requestPart(raw: unknown, label: string): RecentPart | ResultProblem {
  if (!isRecord(raw)) return usage(`${label}要是 {name, outcome, note?, link?, topic?}。`);
  const unknown = Object.keys(raw).find((field) => !PART_FIELDS.has(field));
  if (unknown !== undefined) return usage(`${label}有不認得的欄位 ${unknown}。`);
  const part = required(raw);
  if (part === "name") return usage(`${label}的 name 要是一行，最多 ${NAME_MAX} 個字。`);
  if (part === "outcome") return usage(`${label}的 outcome 要是 done、skipped 或 failed。`);
  for (const field of ["note", "link", "topic"] as const) {
    if (raw[field] === undefined) continue;
    const value = OPTIONAL[field](raw[field]);
    if (value === null) return usage(`${label}的 ${field} ${WANTED[field]}。`);
    part[field] = value;
  }
  return part;
}

/** A given link as it is stored, a report by its data/... name, or why it is refused. */
function openLink(raw: string, label: string, report: ReportCheck): string | ResultProblem {
  if (isWebLink(raw)) return raw;
  if (/^https?:/i.test(raw))
    return usage(
      `${label}：網址要有主機名稱、不帶帳號密碼，中文與空白要先用 % 編碼。不帶連結也能結束。`,
    );
  const found = report(raw);
  if ("name" in found) return found.name;
  const fix = "把報告複製到這個 home 的 data/<子目錄>/<名稱>.md，再連那個檔；不帶連結也能結束。";
  return { code: "refused", problem: `${label}：${found.problem}。${fix}` };
}

/** The live topic a part names, merges followed, or why there is none. */
function liveTopic(topics: Frozen<TopicState>, raw: string, label: string): string | ResultProblem {
  const id = resolveTopicId(topics.doc, raw);
  if (topics.doc.topics[id] !== undefined) return id;
  const why =
    topics.archive.topics[id] === undefined
      ? `沒有 ${raw} 這個議題。用 list --all 看有哪些。`
      : `議題 ${id} 已封存，要先 reopen。`;
  return { code: "refused", problem: `${label}的 topic：${why}` };
}

/** The JSON list --parts gives, or why it cannot be read. */
function partsList(raw: unknown): unknown[] | ResultProblem {
  if (typeof raw !== "string") return usage("--parts 要是 JSON 文字。");
  if (Buffer.byteLength(raw) > PARTS_BYTES_MAX)
    return usage(`--parts 最多 ${PARTS_BYTES_MAX} 位元組。`);
  let list: unknown;
  try {
    list = JSON.parse(raw);
  } catch {
    return usage("--parts 不是合格的 JSON。");
  }
  if (!Array.isArray(list) || list.length === 0 || list.length > PARTS_MAX)
    return usage(`--parts 要是 1 到 ${PARTS_MAX} 項的清單。`);
  return list as unknown[];
}

/** The parts --parts gives, each link one that opens and each topic a live one, or why they are refused. */
function requestParts(
  raw: unknown,
  topics: Frozen<TopicState>,
  report: ReportCheck,
): RecentPart[] | ResultProblem {
  const list = partsList(raw);
  if (isProblem(list)) return list;
  const parts: RecentPart[] = [];
  for (const [index, entry] of list.entries()) {
    const label = `第 ${index + 1} 項`;
    const part = requestPart(entry, label);
    if (isProblem(part)) return part;
    if (part.link !== undefined) {
      const link = openLink(part.link, `${label}的 link`, report);
      if (isProblem(link)) return link;
      part.link = link;
    }
    if (part.topic !== undefined) {
      const topic = liveTopic(topics, part.topic, label);
      if (isProblem(topic)) return topic;
      part.topic = topic;
    }
    parts.push(part);
  }
  return parts;
}

/**
 * The result fields of a `schedule-close` request (`link`, `parts`), each
 * left out when not given, or why the request is refused.
 */
export function closeResultOf(
  args: Record<string, unknown>,
  topics: Frozen<TopicState>,
  report: ReportCheck,
): CloseResult | ResultProblem {
  const result: CloseResult = {};
  if (args["link"] !== undefined) {
    const given = linkText(args["link"]);
    if (given === null) return usage(`--link ${WANTED.link}。`);
    const link = openLink(given, "--link", report);
    if (isProblem(link)) return link;
    result.link = link;
  }
  if (args["parts"] !== undefined) {
    const parts = requestParts(args["parts"], topics, report);
    if (isProblem(parts)) return parts;
    result.parts = parts;
  }
  return result;
}

/** A stored entry's link when it is whole; any other value reads as none. */
export function storedLink(raw: unknown): { link?: string } {
  const link = linkText(raw);
  return link === null ? {} : { link };
}

/** One stored part with the optional fields that are whole, or null without a name and outcome. */
function storedPart(raw: unknown): RecentPart | null {
  if (!isRecord(raw)) return null;
  const part = required(raw);
  if (typeof part === "string") return null;
  for (const field of ["note", "link", "topic"] as const) {
    const value = OPTIONAL[field](raw[field]);
    if (value !== null) part[field] = value;
  }
  return part;
}

/** A stored entry's whole parts; none when it has none that are whole. */
export function storedParts(raw: unknown): { parts?: RecentPart[] } {
  if (!Array.isArray(raw)) return {};
  const parts: RecentPart[] = [];
  for (const entry of raw as unknown[]) {
    const part = storedPart(entry);
    if (part !== null) parts.push(part);
  }
  return parts.length === 0 ? {} : { parts };
}
