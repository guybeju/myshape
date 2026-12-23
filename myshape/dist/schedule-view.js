// What the page shows of the schedules (schedules.json): the 現在 strip of
// open occurrences in the order the board publishes them, one card per
// schedule with its next occurrences and its last `keep_runs`, the settings with
// their defaults and ranges, and the aggregator's recent schedule changes.
// Local times are worked out here, since page scripts cannot load the time
// maths. Pure: the service passes the store, the topics, the records and now.
import * as oversight from "./oversight.js";
import { isReportName } from "./result-link.js";
import { rings } from "./schedule-clock.js";
import { describeRule, localLabel, occurrenceAfter } from "./schedule-time.js";
import { DEFAULT_SETTINGS, END_NOTICE_MODES, MISSED_MODES, RANGES, RT_VALUES, WATCHED, activeCount, effective, hasEnded, instantOf, isAdvanceSkip, isNew, isPastEnd, nextOccurrence, ruleOf, } from "./schedules.js";
import { resolveTopicId } from "./topics.js";
/** How many coming occurrences a schedule's card lists. */
export const NEXT_SHOWN = 3;
const RT_RANK = { "hard-rt": 0, "soft-rt": 1, none: 2 };
function pad(value) {
    return String(value).padStart(2, "0");
}
function msOrNull(text) {
    return text === undefined ? null : Date.parse(text);
}
/** The order of the 現在 strip: hard-rt, then soft-rt, then none, then by time. */
export function nowOrder(a, b) {
    return RT_RANK[a.rt] - RT_RANK[b.rt] || a.at - b.at;
}
/**
 * The keys of the occurrences open at `nowMs`, sorted. An occurrence past its
 * closes_by counts as ended even while the file still holds it, so the
 * page's version changes when one ends without the clock saving anything.
 */
export function openKeys(store, nowMs) {
    return Object.entries(store.occurrences)
        .filter(([, occurrence]) => !hasEnded(occurrence, nowMs))
        .map(([key]) => key)
        .toSorted();
}
function nowEntries(store, topics, nowMs) {
    const entries = [];
    for (const key of openKeys(store, nowMs)) {
        const occurrence = store.occurrences[key];
        const series = occurrence === undefined ? undefined : store.series[occurrence.series];
        if (occurrence === undefined || series === undefined)
            continue;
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
function shownLink(link) {
    return link === undefined ? { link: null, report: false } : { link, report: isReportName(link) };
}
function stripPart(topics, part, n) {
    return {
        n,
        name: part.name,
        outcome: part.outcome,
        note: part.note || null,
        ...shownLink(part.link),
        topic: part.topic === undefined ? null : resolveTopicId(topics.doc, part.topic),
    };
}
function stripCell(topics, series, entry) {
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
function stripResult(topics, entry) {
    return {
        ...shownLink(entry.link),
        duration_s: entry.duration_s ?? null,
        parts: (entry.parts || []).map((part, at) => stripPart(topics, part, at + 1)),
    };
}
/** The next `NEXT_SHOWN` occurrences the schedule would open, in its zone; none after its end date. */
function nextOf(store, id, nowMs) {
    const series = store.series[id];
    const rule = ruleOf(series);
    const next = [];
    if (series.state === "ended")
        return next;
    let at = nextOccurrence(store, id, nowMs);
    while (next.length < NEXT_SHOWN && !isPastEnd(series, at)) {
        next.push({ at, local: localLabel(series.tz, at) });
        at = occurrenceAfter(rule, series.tz, at);
    }
    return next;
}
function openOf(store, id, nowMs) {
    return openKeys(store, nowMs).find((key) => store.occurrences[key]?.series === id) ?? null;
}
function card(store, topics, id, nowMs) {
    const series = store.series[id];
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
function reportedElsewhere(owner) {
    const { id: series, title, topic } = owner;
    return owner.strip.flatMap((cell) => cell.parts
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
    })));
}
/** The parts each card's strip reports on another topic, by that topic, newest first. */
function partsByTopic(cards) {
    const found = cards.flatMap(reportedElsewhere).toSorted((a, b) => b.at - a.at);
    const byTopic = {};
    for (const { entry } of found)
        (byTopic[entry.part.topic] ??= []).push(entry);
    return byTopic;
}
/** What the page shows of the schedules. `records` are the board's saved records, oldest first. */
export function scheduleView(store, topics, records, nowMs) {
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
