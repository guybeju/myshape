// The board's clock (design option 3). Every 30 seconds the service, and
// `myshape.sh schedule tick` once, run `tick`: it opens an occurrence at its
// time less the lead, makes it due at its time, ends it at its closes_by, and
// after the board was not running records the occurrences whose whole window
// passed, with one missed notice for each schedule's latest. A schedule with
// an end date opens nothing after it and ends once that day has passed and
// nothing of it is open. Pure: it takes
// the store and returns the next one with its records and the notices to hand
// over; the service saves first and hands over after (design section 5.4).
//
// The clock never reads a home: an occurrence ends only by time and by the
// aggregator's or the captain's reports.
import type { Draft, Frozen } from "./records.js";
import { isoSeconds, localLabel, occurrenceAfter, occurrenceKey } from "./schedule-time.js";
import { clockNotice, endNotice, endedNotice, missedNotice, noticeId } from "./schedule-notices.js";
import type { EndOutcome, EndedRun, ScheduleNotice } from "./schedule-notices.js";
import {
  askedOf,
  durationOf,
  effective,
  endOf,
  hasEnded,
  instantOf,
  isNew,
  isRunNow,
  pushRecent,
  restartCount,
  ruleOf,
  scanBase,
} from "./schedules.js";
import type { Occurrence, RecentEntry, ScheduleStore, Series } from "./schedules.js";
import { resolveTopicId } from "./topics.js";
import type { TopicState } from "./topics.js";

/** How often the service runs the clock. */
export const TICK_MS = 30_000;
const MINUTE_MS = 60_000;

export interface ClockEnv {
  topics: Frozen<TopicState>;
  nowMs: number;
}

export interface TickResult {
  /** The store after the tick and its records; null when the tick changed nothing. */
  change: { store: ScheduleStore; records: [Draft, ...Draft[]] } | null;
  /**
   * The notices to hand over: this tick's new ones first, then every notice
   * the store says was handed over for an open occurrence or a missed entry,
   * which the write engine ignores when it already has them (a crash between
   * saving and handing over leaves it without them).
   */
  notices: ScheduleNotice[];
  /** One line saying what the tick did. */
  line: string;
}

/** What one tick does to the store, as it goes. */
interface Work {
  next: ScheduleStore;
  env: ClockEnv;
  records: Draft[];
  fresh: ScheduleNotice[];
  touched: Set<string>;
  counts: { opened: number; closed: number; missed: number; ended: number };
}

/** Why the clock does not ring for a schedule. */
export type Silence = "ended" | "paused" | "all_paused" | "needs_enable";

/**
 * Why the clock does not ring for `series` now, or null when it does: it is
 * on, not everything is paused, and it does not wait for the captain's enable.
 */
export function silenceOf(store: Frozen<ScheduleStore>, series: Frozen<Series>): Silence | null {
  const { settings } = store;
  if (series.state !== "on") return series.state;
  if (settings.all_paused) return "all_paused";
  return settings.aggregator_needs_enable && isNew(series) ? "needs_enable" : null;
}

/** Whether the clock rings for `series` now. */
export function rings(store: Frozen<ScheduleStore>, series: Frozen<Series>): boolean {
  return silenceOf(store, series) === null;
}

function topicOf(work: Work, seriesId: string): string {
  const series = work.next.series[seriesId] ?? work.next.removed[seriesId];
  return series === undefined ? seriesId : resolveTopicId(work.env.topics.doc, series.topic);
}

function when(series: Frozen<Series> | undefined, ms: number): string {
  return series === undefined ? isoSeconds(ms) : localLabel(series.tz, ms);
}

function titleOf(series: Frozen<Series> | undefined, seriesId: string): string {
  return series?.title ?? seriesId;
}

/** Whether an occurrence of `series` that ends by time is sent as a notice: it rings, and the setting says so. */
function endsAloud(store: Frozen<ScheduleStore>, series: Frozen<Series> | undefined): boolean {
  return series !== undefined && rings(store, series) && store.settings.end_notice === "notice";
}

/**
 * Ends an open occurrence at its closes_by: nobody took it, or the taker
 * never closed it. Its end notice's id goes into the entry before the notice
 * is handed over, as a missed one's does.
 */
function endByTime(work: Work, key: string, occurrence: Occurrence): void {
  const series = work.next.series[occurrence.series];
  const taken = occurrence.state === "taken";
  const outcome = taken ? "timed_out" : "untaken";
  const words = taken ? "逾時結束" : "沒有人接（時間到）";
  const atMs = Date.parse(occurrence.at);
  const aloud = endsAloud(work.next, series);
  delete work.next.occurrences[key];
  const entry: RecentEntry = {
    key,
    outcome,
    by: "board",
    ...askedOf(occurrence),
    note: taken && occurrence.note !== undefined ? occurrence.note : words,
    closed_at: isoSeconds(work.env.nowMs),
    duration_s: durationOf(occurrence, work.env.nowMs),
    ...(aloud ? { notice: noticeId(occurrence.series, atMs, "end") } : {}),
    ...(occurrence.notices === undefined ? {} : { notices: { ...occurrence.notices } }),
  };
  pushRecent(work.next, occurrence.series, entry);
  if (aloud)
    work.fresh.push(
      endNotice(work.next, work.env.topics, endedRun(occurrence.series, entry, outcome)),
    );
  work.records.push({
    kind: "occurrence.closed",
    topic: topicOf(work, occurrence.series),
    outcome,
    text: `排程「${titleOf(series, occurrence.series)}」${when(series, atMs)} 那一場${words}`,
  });
  work.touched.add(occurrence.series);
  work.counts.closed += 1;
}

/** An entry the clock ended by time, as its end notice needs it. */
function endedRun(series: string, entry: Frozen<RecentEntry>, outcome: EndOutcome): EndedRun {
  const ended = { series, key: entry.key, atMs: instantOf(entry.key), outcome };
  return isRunNow(entry) && entry.closed_at !== undefined
    ? { ...ended, endedMs: Date.parse(entry.closed_at) }
    : ended;
}

/** Makes an upcoming occurrence due at its time, with its due notice unless the schedule is silent. */
function makeDue(work: Work, key: string, occurrence: Occurrence): void {
  const series = work.next.series[occurrence.series];
  const atMs = Date.parse(occurrence.at);
  occurrence.state = "due";
  const loud = series !== undefined && rings(work.next, series);
  if (loud) {
    occurrence.notices = {
      ...occurrence.notices,
      start: noticeId(occurrence.series, atMs, "start"),
    };
    work.fresh.push(startNotice(work, key, occurrence, atMs));
  }
  const silent = loud ? "" : "（排程暫停中，沒有送通知）";
  work.records.push({
    kind: "occurrence.due",
    topic: topicOf(work, occurrence.series),
    text: `排程「${titleOf(series, occurrence.series)}」${when(series, atMs)} 那一場時間到了${silent}`,
  });
  work.touched.add(occurrence.series);
}

function startNotice(
  work: Work,
  key: string,
  occurrence: Frozen<Occurrence>,
  dueMs: number,
): ScheduleNotice {
  return clockNotice(
    work.next,
    work.env.topics,
    { series: occurrence.series, key, atMs: Date.parse(occurrence.at), phase: "start" },
    { nowMs: work.env.nowMs, dueMs, expiresMs: Date.parse(occurrence.closes_by) },
  );
}

/** Ends what has run out and makes due what has come; an occurrence taken before its time stays taken. */
function advanceOpen(work: Work): void {
  for (const [key, occurrence] of Object.entries(work.next.occurrences)) {
    if (hasEnded(occurrence, work.env.nowMs)) endByTime(work, key, occurrence);
    else if (occurrence.state === "upcoming" && Date.parse(occurrence.at) <= work.env.nowMs)
      makeDue(work, key, occurrence);
  }
}

/** The occurrences of a schedule whose window has come since its scan base. */
interface Found {
  inWindow: number | null;
  missed: number[];
}

/** Whether occurrence `at` comes before a schedule's end, `endMs`, or the schedule has none. */
function beforeEnd(endMs: number | null, at: number): boolean {
  return endMs === null || at < endMs;
}

function findDue(store: Frozen<ScheduleStore>, seriesId: string, nowMs: number): Found {
  const series = store.series[seriesId] as Frozen<Series>;
  const rule = ruleOf(series);
  const { lead, duration } = effective(series, store.settings);
  const handled = new Set((store.recent[seriesId] ?? []).map((entry) => entry.key));
  const endMs = endOf(series);
  const found: Found = { inWindow: null, missed: [] };
  for (
    let at = occurrenceAfter(rule, series.tz, scanBase(store, seriesId, series));
    at - lead * MINUTE_MS <= nowMs && beforeEnd(endMs, at);
    at = occurrenceAfter(rule, series.tz, at)
  ) {
    if (handled.has(occurrenceKey(seriesId, at))) continue;
    if (nowMs < at + duration * MINUTE_MS) found.inWindow = at;
    else found.missed.push(at);
  }
  return found;
}

/**
 * Opens occurrence `atMs` now: coming up before its time, due after it. Its
 * notice is due from the later of its moment and `sinceMs`, so one that
 * opens late says how late. `closesMs` is when it ends if nobody takes it.
 */
function open(work: Work, seriesId: string, atMs: number, sinceMs: number, closesMs: number): void {
  const series = work.next.series[seriesId] as Series;
  const { lead } = effective(series, work.next.settings);
  const { nowMs } = work.env;
  const key = occurrenceKey(seriesId, atMs);
  const upcoming = nowMs < atMs;
  const phase = upcoming ? "pre" : "start";
  const occurrence: Occurrence = {
    series: seriesId,
    at: isoSeconds(atMs),
    state: upcoming ? "upcoming" : "due",
    opened_at: isoSeconds(nowMs),
    closes_by: isoSeconds(closesMs),
    notices: { [phase]: noticeId(seriesId, atMs, phase) },
  };
  work.next.occurrences[key] = occurrence;
  const moment = upcoming ? atMs - lead * MINUTE_MS : atMs;
  const dueMs = Math.max(moment, sinceMs);
  work.fresh.push(
    upcoming
      ? clockNotice(
          work.next,
          work.env.topics,
          { series: seriesId, key, atMs, phase: "pre" },
          { nowMs, dueMs, expiresMs: atMs },
        )
      : startNotice(work, key, occurrence, dueMs),
  );
  const what = upcoming ? "快到了" : "時間到了";
  work.records.push({
    kind: "occurrence.opened",
    topic: topicOf(work, seriesId),
    text: `排程「${series.title}」${when(series, atMs)} 那一場開了：${what}`,
  });
  work.touched.add(seriesId);
  work.counts.opened += 1;
}

/**
 * Records occurrences whose window passed while the board was not running,
 * as one entry for the latest that counts the others. `notice` says whether
 * the latest gets its missed notice.
 */
function recordMissed(work: Work, seriesId: string, missed: number[], notice: boolean): void {
  const latest = missed[missed.length - 1];
  const first = missed[0];
  if (latest === undefined || first === undefined) return;
  const series = work.next.series[seriesId] as Series;
  const key = occurrenceKey(seriesId, latest);
  const entry: RecentEntry = {
    key,
    outcome: "missed",
    by: "board",
    closed_at: isoSeconds(work.env.nowMs),
    ...(notice ? { notice: noticeId(seriesId, latest, "missed") } : {}),
    ...(missed.length > 1
      ? { count: missed.length, from: isoSeconds(first), to: isoSeconds(latest) }
      : {}),
  };
  pushRecent(work.next, seriesId, entry);
  if (notice)
    work.fresh.push(
      missedNotice(work.next, work.env.topics, { series: seriesId, key, atMs: latest }),
    );
  const span =
    missed.length > 1
      ? `錯過 ${missed.length} 場（${when(series, first)} 到 ${when(series, latest)}）`
      : `${when(series, latest)} 那一場錯過了`;
  work.records.push({
    kind: "occurrence.missed",
    topic: topicOf(work, seriesId),
    outcome: "missed",
    text: `排程「${series.title}」${span}：看板當時沒在跑${notice ? "" : "，只記下來"}`,
  });
  work.touched.add(seriesId);
  work.counts.missed += missed.length;
}

/**
 * Looks for occurrences of one ringing schedule with nothing open. The latest
 * still inside its window opens as usual, and the ones before it are only
 * recorded. When none is, the latest missed is handled as the captain's
 * `missed` setting says: a missed notice, only a record, or reopened now as
 * due with a late due notice.
 */
function openOrMiss(work: Work, seriesId: string): void {
  const series = work.next.series[seriesId] as Series;
  const { duration } = effective(series, work.next.settings);
  const { nowMs } = work.env;
  const since = scanBase(work.next, seriesId, series);
  const found = findDue(work.next, seriesId, nowMs);
  if (found.inWindow !== null) {
    recordMissed(work, seriesId, found.missed, false);
    open(work, seriesId, found.inWindow, since, found.inWindow + duration * MINUTE_MS);
    return;
  }
  const mode = work.next.settings.missed;
  if (mode !== "due") {
    recordMissed(work, seriesId, found.missed, mode === "notice");
    return;
  }
  const latest = found.missed.pop();
  recordMissed(work, seriesId, found.missed, false);
  if (latest !== undefined) open(work, seriesId, latest, latest, nowMs + duration * MINUTE_MS);
}

function hasOpen(store: Frozen<ScheduleStore>, seriesId: string): boolean {
  return Object.values(store.occurrences).some((occurrence) => occurrence.series === seriesId);
}

/** Whether `series` has passed its end date with nothing of it open, so the clock ends it now. */
function isPastUntil(work: Work, seriesId: string, series: Frozen<Series>): boolean {
  const endMs = endOf(series);
  if (endMs === null || series.state === "ended") return false;
  return endMs <= work.env.nowMs && !hasOpen(work.next, seriesId);
}

/**
 * Ends a schedule past its end date: it rings no more. A schedule that rang
 * until then says so with one schedule.ended notice, its id saved first.
 */
function endSchedule(work: Work, seriesId: string, series: Series): void {
  const aloud = rings(work.next, series);
  series.state = "ended";
  if (aloud) {
    const notice = endedNotice(work.next, work.env.topics, seriesId);
    series.ended_notice = notice.fixed.id;
    work.fresh.push(notice);
  }
  work.records.push({
    kind: "schedule.ended",
    topic: topicOf(work, seriesId),
    text: `排程「${series.title}」到 ${series.until} 為止，已經結束${aloud ? "" : "（排程暫停中，沒有送通知）"}`,
  });
  work.touched.add(seriesId);
  work.counts.ended += 1;
}

/** The notices the store says were handed over and may still be wanted, built again. */
function recorded(store: Frozen<ScheduleStore>, env: ClockEnv): ScheduleNotice[] {
  const notices: ScheduleNotice[] = [];
  for (const [key, occurrence] of Object.entries(store.occurrences)) {
    const series = store.series[occurrence.series];
    if (series === undefined || !rings(store, series)) continue;
    const atMs = Date.parse(occurrence.at);
    const { lead } = effective(series, store.settings);
    const base = { series: occurrence.series, key, atMs };
    if (occurrence.notices?.["pre"] !== undefined)
      notices.push(
        clockNotice(
          store,
          env.topics,
          { ...base, phase: "pre" },
          {
            nowMs: env.nowMs,
            dueMs: atMs - lead * MINUTE_MS,
            expiresMs: atMs,
          },
        ),
      );
    if (occurrence.notices?.["start"] !== undefined)
      notices.push(
        clockNotice(
          store,
          env.topics,
          { ...base, phase: "start" },
          {
            nowMs: env.nowMs,
            dueMs: atMs,
            expiresMs: Date.parse(occurrence.closes_by),
          },
        ),
      );
  }
  return [...notices, ...recordedEntries(store, env), ...recordedEnded(store, env)];
}

/**
 * Whether the notices a schedule's entries say were handed over are still
 * wanted: it rings, or it ended after them, so its last occurrence's end
 * notice survives a stop between saving and handing over.
 */
function stillWanted(store: Frozen<ScheduleStore>, series: Frozen<Series> | undefined): boolean {
  return series !== undefined && (series.state === "ended" || rings(store, series));
}

/** The notice an entry in `recent` says was handed over: missed, or ended by time; null for none. */
function entryNotice(
  store: Frozen<ScheduleStore>,
  env: ClockEnv,
  seriesId: string,
  entry: Frozen<RecentEntry>,
): ScheduleNotice | null {
  if (entry.notice === undefined) return null;
  const occurrence = { series: seriesId, key: entry.key, atMs: instantOf(entry.key) };
  const { outcome } = entry;
  if (outcome === "missed") return missedNotice(store, env.topics, occurrence);
  if (outcome === "untaken" || outcome === "timed_out")
    return endNotice(store, env.topics, endedRun(seriesId, entry, outcome));
  return null;
}

function recordedEntries(store: Frozen<ScheduleStore>, env: ClockEnv): ScheduleNotice[] {
  const notices: ScheduleNotice[] = [];
  for (const [seriesId, entries] of Object.entries(store.recent)) {
    if (!stillWanted(store, store.series[seriesId])) continue;
    for (const entry of entries) {
      const notice = entryNotice(store, env, seriesId, entry);
      if (notice !== null) notices.push(notice);
    }
  }
  return notices;
}

/** The schedule.ended notices the store says were handed over. */
function recordedEnded(store: Frozen<ScheduleStore>, env: ClockEnv): ScheduleNotice[] {
  return Object.entries(store.series)
    .filter(([, series]) => series.state === "ended" && series.ended_notice !== undefined)
    .map(([seriesId]) => endedNotice(store, env.topics, seriesId));
}

/**
 * The fixed ids of the notices of occurrences that ended: whatever of them
 * was not handed over yet is no longer worth sending.
 */
export function endedNotices(store: Frozen<ScheduleStore>): string[] {
  return Object.values(store.recent)
    .flat()
    .flatMap((entry) => Object.values(entry.notices ?? {}));
}

/** The notices once each by fixed id, the first of each kept: this tick's own come first. */
function once(notices: ScheduleNotice[]): ScheduleNotice[] {
  const ids = new Set<string>();
  return notices.filter((notice) => {
    const id = notice.fixed?.id;
    if (id === undefined) return true;
    if (ids.has(id)) return false;
    ids.add(id);
    return true;
  });
}

function summary(counts: Work["counts"], notices: number): string {
  const parts = [
    counts.opened > 0 ? `開了 ${counts.opened} 場` : "",
    counts.closed > 0 ? `結束 ${counts.closed} 場` : "",
    counts.missed > 0 ? `錯過 ${counts.missed} 場` : "",
    counts.ended > 0 ? `排程結束 ${counts.ended} 筆` : "",
    notices > 0 ? `新的通知 ${notices} 則` : "",
  ].filter((part) => part !== "");
  return parts.length === 0
    ? "ok schedule tick：沒有要做的"
    : `ok schedule tick：${parts.join("、")}`;
}

/** One check of the clock at `env.nowMs`; running it again at the same time changes nothing. */
export function tick(store: Frozen<ScheduleStore>, env: ClockEnv): TickResult {
  const work: Work = {
    next: structuredClone(store) as ScheduleStore,
    env,
    records: [],
    fresh: [],
    touched: new Set(),
    counts: { opened: 0, closed: 0, missed: 0, ended: 0 },
  };
  advanceOpen(work);
  for (const [seriesId, series] of Object.entries(work.next.series)) {
    if (rings(work.next, series) && !hasOpen(work.next, seriesId)) openOrMiss(work, seriesId);
    if (isPastUntil(work, seriesId, series)) endSchedule(work, seriesId, series);
  }
  for (const seriesId of work.touched) {
    const series = work.next.series[seriesId];
    if (series !== undefined) restartCount(series, env.nowMs);
  }
  const [first, ...rest] = work.records;
  const line = summary(work.counts, work.fresh.length);
  if (first === undefined) return { change: null, notices: recorded(store, env), line };
  return {
    change: { store: work.next, records: [first, ...rest] },
    notices: once([...work.fresh, ...recorded(work.next, env)]),
    line,
  };
}
