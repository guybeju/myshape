// What the page shows of the schedules (schedules.json): the 現在 strip of
// open occurrences in the order the board publishes them, one card per
// schedule with its next occurrences and its last `keep_runs`, the settings with
// their defaults and ranges, and the aggregator's recent schedule changes.
// Local times are worked out here, since page scripts cannot load the time
// maths. Pure: the service passes the store, the topics, the records and now.
import * as oversight from "./oversight.js";
import type { RecentChange } from "./oversight.js";
import type { Frozen } from "./records.js";
import { isReportName } from "./result-link.js";
import { rings } from "./schedule-clock.js";
import { describeRule, localLabel, occurrenceAfter } from "./schedule-time.js";
import type { Weekday } from "./schedule-time.js";
import {
  DEFAULT_SETTINGS,
  END_NOTICE_MODES,
  MISSED_MODES,
  RANGES,
  RT_VALUES,
  WATCHED,
  activeCount,
  effective,
  hasEnded,
  instantOf,
  isAdvanceSkip,
  isNew,
  isPastEnd,
  nextOccurrence,
  ruleOf,
} from "./schedules.js";
import type {
  AskedBy,
  EndNoticeMode,
  MissedMode,
  OccurrenceState,
  RecentEntry,
  Rt,
  ScheduleRecord,
  ScheduleStore,
  Series,
  Settings,
} from "./schedules.js";
import type { PartOutcome, RecentPart } from "./schedule-result.js";
import { resolveTopicId } from "./topics.js";
import type { TopicState } from "./topics.js";

/** How many coming occurrences a schedule's card lists. */
export const NEXT_SHOWN = 3;

/** An open occurrence in the 現在 strip. Times are epoch milliseconds, `local` is in the schedule's zone. */
export interface NowEntry {
  key: string;
  series: string;
  topic: string;
  title: string;
  at: number;
  local: string;
  state: OccurrenceState;
  rt: Rt;
  taken_at: number | null;
  taken_local: string | null;
  note: string | null;
  closes_by: number;
  closes_local: string;
}

/** One of a schedule's last `keep_runs` occurrences, as a cell of its record strip. */
export interface StripCell {
  key: string;
  local: string;
  outcome: string;
  by: string;
  /** Who asked for it to run now; null for one of the rule's. */
  asked_by: AskedBy | null;
  /** A skip saved before the occurrence's time: asked for, or the board holding back a too-early first ring. */
  advance: boolean;
  note: string | null;
  closed_at: number | null;
  /** How many occurrences a missed entry stands for, when more than one. */
  count: number | null;
  /** The result's address or path, drawn through the page's links.ts unless it is a report. */
  link: string | null;
  /** Whether the link names a report the board may open, by its text: no file is looked at here. */
  report: boolean;
  /** Whole seconds it was open, from its take (or opening) to its end; null when never opened. */
  duration_s: number | null;
  parts: StripPart[];
}

/** One sub-item of an occurrence; `topic` is the topic it reports on now, merges followed. */
export interface StripPart {
  /** Its number in the occurrence's list, from 1, by which the page asks for its report. */
  n: number;
  name: string;
  outcome: PartOutcome;
  note: string | null;
  link: string | null;
  /** As StripCell's. */
  report: boolean;
  topic: string | null;
}

/** A sub-item another schedule's occurrence reported on a topic, for that topic's page. */
export interface TopicPart {
  /** The schedule that ran it, its title and the topic it is on now. */
  series: string;
  title: string;
  topic: string;
  key: string;
  local: string;
  /** How the whole occurrence ended. */
  outcome: string;
  part: StripPart;
}

/** One schedule as its card and its topic page show it. */
export interface ScheduleCard {
  id: string;
  /** The topic it is on now, merges followed. */
  topic: string;
  title: string;
  rule_text: string;
  /** The rule's days and time, for the edit form. */
  days: "daily" | Weekday[];
  at: string;
  tz: string;
  /** The schedule's own lead and duration, or null when the settings decide them. */
  lead_min: number | null;
  duration_min: number | null;
  lead: number;
  duration: number;
  rt: Rt;
  rt_locked: boolean;
  locked: boolean;
  state: Series["state"];
  /** The last local date it rings on, or null for none. */
  until: string | null;
  /** The note for the agent that runs it next, with its line breaks, or null. */
  note: string | null;
  by: Series["by"];
  /** Made by the aggregator and not yet seen by the captain. */
  new: boolean;
  /** Waits for the captain's 啟用 before it rings (aggregator_needs_enable). */
  awaiting_enable: boolean;
  /** Whether the clock rings for it now. */
  rings: boolean;
  next: { at: number; local: string }[];
  /** The key of its open occurrence, or null. */
  open: string | null;
  /** Newest first. */
  strip: StripCell[];
}

export interface ScheduleView {
  settings: Settings;
  defaults: Settings;
  ranges: typeof RANGES;
  missed_modes: readonly MissedMode[];
  end_notice_modes: readonly EndNoticeMode[];
  rt_values: readonly Rt[];
  /** How many schedules are switched on. */
  active: number;
  series: ScheduleCard[];
  now: NowEntry[];
  /** The aggregator's schedule changes since the captain last marked them seen, newest first. */
  recent: RecentChange[];
  /**
   * The parts of the schedules' last `keep_runs` that name a topic other than
   * their schedule's, by that topic (merges followed), newest first.
   */
  parts_by_topic: Record<string, TopicPart[]>;
}

const RT_RANK: Record<Rt, number> = { "hard-rt": 0, "soft-rt": 1, none: 2 };

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function msOrNull(text: string | undefined): number | null {
  return text === undefined ? null : Date.parse(text);
}

/** The order of the 現在 strip: hard-rt, then soft-rt, then none, then by time. */
export function nowOrder(a: Pick<NowEntry, "rt" | "at">, b: Pick<NowEntry, "rt" | "at">): number {
  return RT_RANK[a.rt] - RT_RANK[b.rt] || a.at - b.at;
}

/**
 * The keys of the occurrences open at `nowMs`, sorted. An occurrence past its
 * closes_by counts as ended even while the file still holds it, so the
 * page's version changes when one ends without the clock saving anything.
 */
export function openKeys(store: Frozen<ScheduleStore>, nowMs: number): string[] {
  return Object.entries(store.occurrences)
    .filter(([, occurrence]) => !hasEnded(occurrence, nowMs))
    .map(([key]) => key)
    .toSorted();
}

function nowEntries(
  store: Frozen<ScheduleStore>,
  topics: Frozen<TopicState>,
  nowMs: number,
): NowEntry[] {
  const entries: NowEntry[] = [];
  for (const key of openKeys(store, nowMs)) {
    const occurrence = store.occurrences[key];
    const series = occurrence === undefined ? undefined : store.series[occurrence.series];
    if (occurrence === undefined || series === undefined) continue;
    const at = Date.parse(occurrence.at);
    const takenAt = msOrNull(occurrence.taken_at);
    const closesBy = Date.parse(occurrence.closes_by);
    entries.push({
      key,
      series: occurrence.series,
      topic: resolveTopicId(topics.doc, series.topic),
      title: series.title,
      at,
      local: localLabel(series.tz, at),
      state: occurrence.state,
      rt: series.rt,
      taken_at: takenAt,
      taken_local: takenAt === null ? null : localLabel(series.tz, takenAt),
      note: occurrence.note ?? null,
      closes_by: closesBy,
      closes_local: localLabel(series.tz, closesBy),
    });
  }
  return entries.toSorted(nowOrder);
}

/** A stored link as the page gets it. */
function shownLink(link: string | undefined): Pick<StripCell, "link" | "report"> {
  return link === undefined ? { link: null, report: false } : { link, report: isReportName(link) };
}

function stripPart(topics: Frozen<TopicState>, part: Frozen<RecentPart>, n: number): StripPart {
  return {
    n,
    name: part.name,
    outcome: part.outcome,
    note: part.note || null,
    ...shownLink(part.link),
    topic: part.topic === undefined ? null : resolveTopicId(topics.doc, part.topic),
  };
}

function stripCell(
  topics: Frozen<TopicState>,
  series: Frozen<Series>,
  entry: Frozen<RecentEntry>,
): StripCell {
  const at = instantOf(entry.key);
  const { asked_by = null } = entry;
  return {
    key: entry.key,
    local: Number.isFinite(at) ? localLabel(series.tz, at) : entry.key,
    outcome: entry.outcome,
    by: entry.by,
    asked_by,
    advance: isAdvanceSkip(entry),
    note: entry.note ?? null,
    closed_at: msOrNull(entry.closed_at),
    count: entry.count ?? null,
    ...stripResult(topics, entry),
  };
}

/** What an entry's close carried besides its outcome, and how long it was open. */
function stripResult(
  topics: Frozen<TopicState>,
  entry: Frozen<RecentEntry>,
): Pick<StripCell, "link" | "report" | "duration_s" | "parts"> {
  return {
    ...shownLink(entry.link),
    duration_s: entry.duration_s ?? null,
    parts: (entry.parts || []).map((part, at) => stripPart(topics, part, at + 1)),
  };
}

/** The next `NEXT_SHOWN` occurrences the schedule would open, in its zone; none after its end date. */
function nextOf(store: Frozen<ScheduleStore>, id: string, nowMs: number): ScheduleCard["next"] {
  const series = store.series[id] as Frozen<Series>;
  const rule = ruleOf(series);
  const next: ScheduleCard["next"] = [];
  if (series.state === "ended") return next;
  let at = nextOccurrence(store, id, nowMs);
  while (next.length < NEXT_SHOWN && !isPastEnd(series, at)) {
    next.push({ at, local: localLabel(series.tz, at) });
    at = occurrenceAfter(rule, series.tz, at);
  }
  return next;
}

function openOf(store: Frozen<ScheduleStore>, id: string, nowMs: number): string | null {
  return openKeys(store, nowMs).find((key) => store.occurrences[key]?.series === id) ?? null;
}

function card(
  store: Frozen<ScheduleStore>,
  topics: Frozen<TopicState>,
  id: string,
  nowMs: number,
): ScheduleCard {
  const series = store.series[id] as Frozen<Series>;
  const rule = ruleOf(series);
  const { lead, duration } = effective(series, store.settings);
  const fresh = isNew(series);
  return {
    id,
    topic: resolveTopicId(topics.doc, series.topic),
    title: series.title,
    rule_text: describeRule(rule),
    days: rule.kind === "daily" ? "daily" : [...rule.days],
    at: `${pad(rule.hour)}:${pad(rule.minute)}`,
    tz: series.tz,
    lead_min: series.lead_min,
    duration_min: series.duration_min,
    lead,
    duration,
    rt: series.rt,
    rt_locked: series.rt_locked,
    locked: series.locked,
    state: series.state,
    until: series.until ?? null,
    note: series.note || null,
    by: series.by,
    new: fresh,
    awaiting_enable: store.settings.aggregator_needs_enable && fresh,
    rings: rings(store, series),
    next: nextOf(store, id, nowMs),
    open: openOf(store, id, nowMs),
    strip: (store.recent[id] || []).map((entry) => stripCell(topics, series, entry)).toReversed(),
  };
}

/** The parts a schedule's strip reports on topics other than its own, with when each happened. */
function reportedElsewhere(owner: ScheduleCard): { at: number; entry: TopicPart }[] {
  const { id: series, title, topic } = owner;
  return owner.strip.flatMap((cell) =>
    cell.parts
      .filter((part) => part.topic !== null && part.topic !== topic)
      .map((part) => ({
        at: instantOf(cell.key),
        entry: {
          series,
          title,
          topic,
          key: cell.key,
          local: cell.local,
          outcome: cell.outcome,
          part,
        },
      })),
  );
}

/** The parts each card's strip reports on another topic, by that topic, newest first. */
function partsByTopic(cards: readonly ScheduleCard[]): Record<string, TopicPart[]> {
  const found = cards.flatMap(reportedElsewhere).toSorted((a, b) => b.at - a.at);
  const byTopic: Record<string, TopicPart[]> = {};
  for (const { entry } of found) (byTopic[entry.part.topic as string] ??= []).push(entry);
  return byTopic;
}

/** What the page shows of the schedules. `records` are the board's saved records, oldest first. */
export function scheduleView(
  store: Frozen<ScheduleStore>,
  topics: Frozen<TopicState>,
  records: readonly (ScheduleRecord & { topic?: string | null; text?: string })[],
  nowMs: number,
): ScheduleView {
  const ids = Object.keys(store.series).toSorted();
  const series = ids.map((id) => card(store, topics, id, nowMs));
  return {
    settings: { ...store.settings },
    defaults: { ...DEFAULT_SETTINGS },
    ranges: RANGES,
    missed_modes: MISSED_MODES,
    end_notice_modes: END_NOTICE_MODES,
    rt_values: RT_VALUES,
    active: activeCount(store),
    series,
    now: nowEntries(store, topics, nowMs),
    recent: oversight.recentChanges(records, WATCHED),
    parts_by_topic: partsByTopic(series),
  };
}
