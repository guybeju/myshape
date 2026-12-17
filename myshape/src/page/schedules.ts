// What the page works out from the schedules the board sends (schedule-view.ts):
// which occurrences are still open by the page's own clock, which topics
// have a schedule, and the words for states, outcomes and rt. The board
// already orders the 現在 strip and gives every local time.
import type { NowEntry, ScheduleCard, ScheduleView, StripCell } from "#board/schedule-view.js";
import type { Weekday } from "#board/schedule-time.js";
import type { Queue } from "#board/topics.js";
import type { RecurringView, TopicView } from "#board/view.js";
import { isShown } from "./filter.js";

type Rt = NowEntry["rt"];

/**
 * The open occurrences, in the board's order, without any past its
 * closes_by: the view on screen may be a few seconds older than now.
 */
export function liveNow(schedules: Pick<ScheduleView, "now">, nowMs: number): NowEntry[] {
  return schedules.now.filter((entry) => entry.closes_by > nowMs);
}

/** The topics that have a schedule, merges followed. */
export function scheduledTopics(schedules: Pick<ScheduleView, "series">): Set<string> {
  return new Set(schedules.series.map((card) => card.topic));
}

type Topics = Readonly<Record<string, Pick<TopicView, "recurring">>>;

/**
 * The topics another recurring job runs (a recurring mark) that have no
 * schedule of their own, in 暫緩's order: a scheduled one has its schedule's
 * card instead. Those the filter `shown` hides are left out.
 */
export function listedMarked(
  view: {
    queues: Record<Queue, string[]>;
    topics: Topics;
    schedules: Pick<ScheduleView, "series">;
  },
  shown: Map<string, string[]> | null,
): string[] {
  const scheduled = scheduledTopics(view.schedules);
  return view.queues.later.filter(
    (id) => view.topics[id]?.recurring != null && !scheduled.has(id) && isShown(shown, id),
  );
}

/** The topics in a queue that stay put whatever a drag says: each has a schedule or a recurring mark. */
export function timedTopics(view: { topics: Topics; schedules: Pick<ScheduleView, "series"> }) {
  const timed = scheduledTopics(view.schedules);
  for (const [id, topic] of Object.entries(view.topics)) if (topic.recurring != null) timed.add(id);
  return timed;
}

/**
 * Who runs a marked topic as the page names it: the topic to link to (null
 * when there is none), the words, and what is wrong when the runner is
 * archived or gone (contracts 3.1).
 */
export function runnerLine(
  view: {
    topics: Readonly<Record<string, Pick<TopicView, "name" | "status">>>;
    schedules: Pick<ScheduleView, "series">;
  },
  mark: Pick<RecurringView, "kind" | "id">,
): { topic: string | null; words: string; problem: string | null } {
  if (mark.kind === "schedule") {
    const card = view.schedules.series.find((series) => series.id === mark.id);
    if (card === undefined) return { topic: null, words: `排程 ${mark.id}`, problem: "排程已不在" };
    return { topic: card.topic, words: `排程「${card.title}」`, problem: null };
  }
  const topic = view.topics[mark.id];
  if (topic === undefined) return { topic: null, words: `議題 ${mark.id}`, problem: "議題已不在" };
  const problem = topic.status === "archived" ? "已封存" : null;
  return { topic: mark.id, words: `議題「${topic.name}」`, problem };
}

/**
 * The schedules the 排程 tab lists, in the board's order: those whose topic
 * the filter shows (`shown`, null when nothing is filtered), none of an
 * archived topic.
 */
export function listedSeries(
  schedules: Pick<ScheduleView, "series">,
  topics: Readonly<Record<string, { status: string }>>,
  shown: Map<string, string[]> | null,
): ScheduleCard[] {
  return schedules.series.filter(
    (card) => isShown(shown, card.topic) && topics[card.topic]?.status !== "archived",
  );
}

/**
 * How many of `schedules` the aggregator made wait for the captain's 啟用.
 * One press enables every one of them, archived topics' too, so 啟用's words
 * count all the board sends; the 排程 tab counts only enableOwed's.
 */
export function awaitingEnableCount(schedules: Pick<ScheduleView, "series">): number {
  return schedules.series.filter((card) => card.awaiting_enable).length;
}

/**
 * The schedules the 排程 tab's count takes (home.ts): those it lists with no
 * filter that wait for 啟用, so none of an archived topic. Under a filter
 * each is a card on the tab or counted in 這個篩選之外還有.
 */
export function enableOwed(
  schedules: Pick<ScheduleView, "series">,
  topics: Readonly<Record<string, { status: string }>>,
): ScheduleCard[] {
  return listedSeries(schedules, topics, null).filter((card) => card.awaiting_enable);
}

/**
 * How many of enableOwed's the filter `shown` hides: 這個篩選之外還有 names
 * them, as it does 待辦's (tags.ts). None when nothing is filtered.
 */
export function hiddenAwaitingEnableCount(
  schedules: Pick<ScheduleView, "series">,
  topics: Readonly<Record<string, { status: string }>>,
  shown: Map<string, string[]> | null,
): number {
  if (shown === null) return 0;
  return enableOwed(schedules, topics).filter((card) => !isShown(shown, card.topic)).length;
}

/** The schedule on `topic`, if it has one. */
export function scheduleOn(
  schedules: Pick<ScheduleView, "series">,
  topic: string,
): ScheduleCard | undefined {
  return schedules.series.find((card) => card.topic === topic);
}

export const STATE_LABEL: Record<NowEntry["state"], string> = {
  upcoming: "快到了",
  due: "到了",
  taken: "已接下",
};

const OUTCOME_LABEL: Record<string, string> = {
  done: "做完",
  skipped: "跳過",
  untaken: "沒有人接（時間到）",
  timed_out: "逾時結束",
  missed: "錯過",
};

/** How one of the last ten ended, in the strip's words. */
export function outcomeLabel(
  cell: Pick<StripCell, "outcome" | "advance" | "by" | "count">,
): string {
  if (cell.advance) return cell.by === "board" ? "太快，看板略過" : "事先跳過";
  if (cell.outcome === "missed" && cell.count !== null) return `錯過 ${cell.count} 場`;
  return OUTCOME_LABEL[cell.outcome] ?? cell.outcome;
}

/** Who asked for a cell's occurrence to run now; null for one of the rule's. */
export function askedLabel(cell: Pick<StripCell, "asked_by">, agent: string): string | null {
  if (cell.asked_by === null) return null;
  return `${cell.asked_by === "captain" ? "你" : `${agent} `}要求現在跑的`;
}

/** The heading of a schedule's record strip: those run on request are counted apart. */
export function stripHeading(card: Pick<ScheduleCard, "strip">, keepRuns: number): string {
  const apart = card.strip.some((cell) => cell.asked_by !== null);
  return `最近 ${keepRuns} 場${apart ? "（現在跑一次的另外算）" : ""}`;
}

/** The board's suggestion of how the aggregator might treat the rt; none for `none`. */
export function rtHint(rt: Rt, agent: string): string | null {
  if (rt === "hard-rt") return `建議 ${agent}：這一場的時限不能錯過`;
  if (rt === "soft-rt") return `建議 ${agent}：盡量在合理時間內處理，晚一點可以`;
  return null;
}

/** Why a schedule does not ring now, or null when it does. */
export function silentReason(card: ScheduleCard, allPaused: boolean): string | null {
  if (card.rings) return null;
  if (card.state === "ended") return `已結束（${untilLine(card)}）`;
  if (card.state === "paused") return "暫停中";
  if (allPaused) return "所有排程暫停中";
  return card.awaiting_enable ? "等你按啟用" : "不會響";
}

/** The words for a schedule's end date: none, or 到 <date> 為止. */
export function untilLine(card: Pick<ScheduleCard, "until">): string {
  return card.until === null ? "" : `到 ${card.until} 為止`;
}

/** The card's one line on the 排程 tab: when the next occurrence is, the rule, and its end date. */
export function nextLine(card: ScheduleCard): string {
  const next = card.next[0];
  const parts = [
    next === undefined ? (card.until === null ? "" : "沒有下一場") : `下一場 ${next.local}`,
    card.rule_text,
    untilLine(card),
  ];
  return parts.filter((part) => part !== "").join(" · ");
}

/** Whether the latest of the last ten was missed, so the column says 上一場錯過. */
export function lastMissed(card: Pick<ScheduleCard, "strip">): boolean {
  return card.strip[0]?.outcome === "missed";
}

// ---------------------------------------------------------------- the add and edit form

type Settings = ScheduleView["settings"];
type Drafts = ReadonlyMap<string, string>;

/** The weekdays in the form's order, Monday first, with their one-character names. */
export const FORM_DAYS: readonly (readonly [Weekday, string])[] = [
  ["mon", "一"],
  ["tue", "二"],
  ["wed", "三"],
  ["thu", "四"],
  ["fri", "五"],
  ["sat", "六"],
  ["sun", "日"],
];

function isWeekday(value: string): value is Weekday {
  return FORM_DAYS.some(([day]) => day === value);
}

/** The days the form has ticked: what was typed, or the schedule's own; none means every day. */
export function formDays(drafts: Drafts, id: string, card: ScheduleCard | undefined): Weekday[] {
  const typed = drafts.get(`schedule-days:${id}`);
  if (typed !== undefined) return typed.split(",").filter(isWeekday);
  return card === undefined || card.days === "daily" ? [] : [...card.days];
}

/** The days after ticking or unticking `day`, in the form's order. */
export function flipDay(days: readonly Weekday[], day: Weekday): Weekday[] {
  const next = days.includes(day) ? days.filter((entry) => entry !== day) : [...days, day];
  return FORM_DAYS.map(([name]) => name).filter((name) => next.includes(name));
}

/** The form's fields a request carries only when typed: whether each is a number. */
const NEW_FIELDS = [
  ["lead", true],
  ["duration", true],
  ["tz", false],
  ["until", false],
  ["rt", false],
] as const;
// rt has its own control once a schedule exists.
const EDIT_FIELDS = NEW_FIELDS.filter(([field]) => field !== "rt");

function typedField(drafts: Drafts, id: string, field: string): string {
  return (drafts.get(`schedule-${field}:${id}`) ?? "").trim();
}

/** The rule the form names: the typed time or the schedule's own, and the ticked days or every day. */
function formRule(
  drafts: Drafts,
  id: string,
  card: ScheduleCard | undefined,
): Record<string, unknown> {
  const days = formDays(drafts, id, card);
  return {
    at: typedField(drafts, id, "at") || (card?.at ?? ""),
    ...(days.length === 0 ? { daily: true } : { weekly: days.join(",") }),
  };
}

/** What the add or edit form sends: the rule always, the rest only when typed. */
export function formBody(
  drafts: Drafts,
  id: string,
  card: ScheduleCard | undefined,
): Record<string, unknown> {
  const body: Record<string, unknown> = { topic: id, ...formRule(drafts, id, card) };
  for (const [field, isNumber] of card === undefined ? NEW_FIELDS : EDIT_FIELDS) {
    const value = typedField(drafts, id, field);
    if (value !== "") body[field] = isNumber ? Number(value) : value;
  }
  return body;
}

interface FormHints {
  at: string;
  tz: string;
  lead: string;
  duration: string;
  until: string;
  save: string;
}

/** The form's placeholders: what each field is now, or what a new schedule would take. */
export function formHints(card: ScheduleCard | undefined, settings: Settings): FormHints {
  const fields = card === undefined ? newFields(settings) : card;
  return {
    at: card === undefined ? "時間 HH:MM，例如 10:00" : `時間（現在 ${card.at}）`,
    tz: `時區（${fields.tz}）`,
    lead: `提前幾分鐘（${fields.lead}）`,
    duration: `時段長度（${fields.duration} 分）`,
    until: `最後一天 YYYY-MM-DD（${fields.until === null ? "沒有" : fields.until}）`,
    save: card === undefined ? "建立排程" : "儲存",
  };
}

/** What a new schedule's fields take when left empty. */
function newFields(settings: Settings): Pick<ScheduleCard, "tz" | "lead" | "duration" | "until"> {
  const tz = settings.default_tz ?? "這台機器的時區";
  return { tz, lead: settings.lead_min, duration: settings.duration_min, until: null };
}

// ---------------------------------------------------------------- the settings panel and buttons

const BOOLEAN_WORDS: Partial<Record<keyof Settings, readonly [string, string]>> = {
  aggregator_needs_enable: ["要", "不用"],
  captain_locks_by_default: ["上鎖", "不鎖"],
};
const CHOICE_WORDS: Partial<Record<keyof Settings, Record<string, string>>> = {
  missed: { notice: "送一則「錯過」", due: "補送晚了的「到了」", record: "只記錄" },
  end_notice: { notice: "送一則通知", record: "只記錄" },
};
const UNITS: Partial<Record<keyof Settings, string>> = {
  lead_min: "分",
  duration_min: "分",
  max_open_min: "分",
  late_after_min: "分",
  first_bell_min_ahead: "分",
  keep_runs: "場",
};

/** A choice's words; a value the page does not know shows as it is. */
function choiceWord(choices: Record<string, string>, value: string): string {
  const word = choices[value];
  return word === undefined ? value : word;
}

/** A setting's value in the panel's words. */
export function settingWords<K extends keyof Settings>(name: K, value: Settings[K]): string {
  if (typeof value === "boolean") {
    const [yes, no] = BOOLEAN_WORDS[name] ?? ["可以", "不可以"];
    return value ? yes : no;
  }
  if (value === null) return "這台機器的時區";
  const choices = CHOICE_WORDS[name];
  if (choices !== undefined) return choiceWord(choices, String(value));
  const unit = UNITS[name];
  return unit === undefined ? String(value) : `${value} ${unit}`;
}

/** The lock button's words: what pressing it does, and what holds now. */
export function lockLabel(lock: "schedule" | "rt", locked: boolean, agent: string): string {
  const what = lock === "schedule" ? "排程" : "rt";
  return locked ? `解鎖${what}（現在 ${agent} 不能改）` : `鎖上${what}（${agent} 就不能改）`;
}

/** 啟用 is the seen mark, which enables every waiting schedule at once, so its words say so. */
export function enableLabel(waiting: number, agent: string): string {
  return waiting > 1
    ? `啟用（${agent} 建的 ${waiting} 筆新排程會一起啟用，並標成看過）`
    : "啟用（並把它標成看過）";
}
