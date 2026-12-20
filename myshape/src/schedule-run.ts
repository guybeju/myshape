// Running a schedule now (contracts 3.9 現在跑一次): the captain on the page,
// or the aggregator, asks for one occurrence outside the rule. It is due in
// this minute, marked with who asked, and from then on like any other. It
// never costs the schedule one of the rule's: it waits for whatever the clock
// has yet to handle, uses no minute twice (keys and notice ids have minute
// precision) and closes at the latest when the next one opens. Pure.
import type { Frozen } from "./records.js";
import { silenceOf } from "./schedule-clock.js";
import { clockNotice, noticeId } from "./schedule-notices.js";
import { isOccurrence, isoSeconds, occurrenceKey } from "./schedule-time.js";
import {
  beforeNext,
  capped,
  clone,
  effective,
  endedProblem,
  entriesOf,
  gateProblem,
  hasEnded,
  isPastEnd,
  openOf,
  refused,
  ruleOf,
  scheduleOn,
  suffix,
  topicOf,
  upcomingRegular,
  when,
} from "./schedules.js";
import type {
  Occurrence,
  ScheduleEnv,
  ScheduleResult,
  ScheduleStore,
  Series,
} from "./schedules.js";

const MINUTE_MS = 60_000;
/** With less time than this before the next occurrence opens, running now is refused. */
const LEAST_MS = 5 * MINUTE_MS;
const CLOCK_WAIT = "最多等 30 秒再試一次";

/** A schedule someone asked to run now, and the minute its occurrence would be at. */
interface Ask {
  store: Frozen<ScheduleStore>;
  env: ScheduleEnv;
  id: string;
  series: Frozen<Series>;
  topic: string;
  atMs: number;
}

/** Why a schedule that does not ring cannot run now, with what to do first, or null. */
function silentProblem({ store, env, series, topic }: Ask): string | null {
  if (isPastEnd(series, env.nowMs)) return endedProblem(series, topic);
  switch (silenceOf(store, series)) {
    case null:
      return null;
    case "ended":
      return endedProblem(series, topic);
    case "paused":
      return `議題 ${topic} 的排程暫停中；先恢復它（schedule resume ${topic}），再現在跑一次`;
    case "all_paused":
      return "所有排程暫停中；先在頁面上按「全部恢復」，再現在跑一次";
    case "needs_enable":
      return `排程「${series.title}」還沒啟用；先請 captain 在頁面上按啟用，再現在跑一次`;
  }
}

/**
 * Why the aggregator cannot yet run a schedule it made itself, or null: the
 * captain's first-ring minutes hold it from the schedule's making, so making
 * one and running it at once is no way around them. The captain always may.
 */
function firstRingProblem({ store, env, series }: Ask): string | null {
  if (env.actor.by === "captain" || series.by !== "aggregator") return null;
  const minutes = store.settings.first_bell_min_ahead;
  const fromMs = Date.parse(series.created_at) + minutes * MINUTE_MS;
  if (env.nowMs >= fromMs) return null;
  const { label } = env.actor;
  const from = when(series, Math.ceil(fromMs / MINUTE_MS) * MINUTE_MS);
  return `排程「${series.title}」是 ${label} 剛建的，建立後 ${minutes} 分鐘內 ${label} 不能要求現在跑；${from} 起可以`;
}

/** Why the schedule's open occurrence stands in the way, or null when none is in the file. */
function openProblem({ store, env, id, series }: Ask): string | null {
  const open = openOf(store, id);
  if (open === null) return null;
  return hasEnded(open.occurrence, env.nowMs)
    ? `${open.key} 那一場剛到結束的時間，時鐘還沒收走；${CLOCK_WAIT}`
    : `排程「${series.title}」已經有一場開著（${open.key}）；它結束之後才能再跑一次`;
}

/** Why the next regular occurrence leaves no room before it, or null. */
function roomProblem({ store, env, id, series }: Ask): string | null {
  const next = upcomingRegular(store, id, series);
  if (next === null || next.opensMs - env.nowMs >= LEAST_MS) return null;
  const at = when(series, next.atMs);
  return next.opensMs <= env.nowMs
    ? `${at} 那一場時鐘還沒處理；${CLOCK_WAIT}`
    : `下一場 ${at} 在 ${when(series, next.opensMs)} 就要開了，剩不到 5 分鐘；等那一場，或先跳過它`;
}

/** Why this minute cannot have another occurrence, or null. */
function minuteProblem({ store, id, series, atMs }: Ask): string | null {
  const key = occurrenceKey(id, atMs);
  const used = entriesOf(store, id).some((entry) => entry.key === key);
  if (!used && !isOccurrence(ruleOf(series), series.tz, atMs)) return null;
  return `${when(series, atMs)} 這一分鐘已經有一場；過一分鐘再試一次`;
}

/** The occurrence an ask opens: due now, until its duration or the next one's opening. */
function askedOccurrence({ store, env, id, series, atMs }: Ask): Occurrence {
  const { duration } = effective(series, store.settings);
  return {
    series: id,
    at: isoSeconds(atMs),
    state: "due",
    opened_at: isoSeconds(env.nowMs),
    closes_by: isoSeconds(beforeNext(store, id, series, atMs + duration * MINUTE_MS)),
    asked_by: env.actor.by,
    notices: { start: noticeId(id, atMs, "start") },
  };
}

/** What can stand in the way of an ask, in the order it is told. */
const PROBLEMS: readonly ((ask: Ask) => string | null)[] = [
  ({ store, env, series }) => gateProblem(store, env, series, {}),
  silentProblem,
  firstRingProblem,
  openProblem,
  roomProblem,
  minuteProblem,
];

/** Opens one occurrence of the schedule on `raw` now, or says why not. */
export function runNow(
  store: Frozen<ScheduleStore>,
  env: ScheduleEnv,
  raw: string,
): ScheduleResult {
  const schedule = scheduleOn(store, env, raw);
  if ("ok" in schedule) return schedule;
  const { id, series } = schedule;
  const topic = topicOf(env, series);
  const atMs = Math.floor(env.nowMs / MINUTE_MS) * MINUTE_MS;
  const ask: Ask = { store, env, id, series, topic, atMs };
  for (const problemOf of PROBLEMS) {
    const problem = problemOf(ask);
    if (problem !== null) return refused(problem);
  }
  return capped(store, env, opened(ask));
}

/** The change that opens it, with its record and the due notice to hand over once saved. */
function opened(ask: Ask): ScheduleResult {
  const { store, env, id, series, topic, atMs } = ask;
  const key = occurrenceKey(id, atMs);
  const occurrence = askedOccurrence(ask);
  const closesMs = Date.parse(occurrence.closes_by);
  const next = clone(store);
  next.occurrences[key] = occurrence;
  const latest = `開了，最晚 ${when(series, closesMs)} 結束`;
  const text = `排程「${series.title}」現在跑一次：${when(series, atMs)} 那一場${latest}`;
  return {
    ok: true,
    changed: true,
    store: next,
    line: `ok ${topic} 現在跑一次：${key} ${latest}`,
    records: [{ kind: "schedule.run", topic, text: `${text}${suffix(env)}` }],
    notice: clockNotice(
      next,
      env.topics,
      { series: id, key, atMs, phase: "start" },
      { nowMs: env.nowMs, dueMs: atMs, expiresMs: closesMs },
    ),
  };
}
