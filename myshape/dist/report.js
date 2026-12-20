// The JSON report the aggregator's feed prints for one home (contracts
// section 4), parsed and checked once where it enters the service.
import { isRecord, stringField, stringRecord, textField } from "./files.js";
import { isValidItemId } from "./todos.js";
import { parseMachines } from "./machines.js";
import { parseMetrics } from "./metrics.js";
export const REPORT_SCHEMA = 1;
const ON_ANSWER = ["close", "release"];
/** The longest "later" an option may carry, in days. */
export const LATER_MAX_DAYS = 90;
export const HOLD_BUCKETS = ["live", "aged", "dated", "deferred", "blocked"];
/** How often a further home may be read, and how long one read may take, in seconds. */
export const READ_EVERY_S = { min: 1, max: 3600 };
export const READ_TIMEOUT_S = { min: 1, max: 3600 };
function records(value) {
    return Array.isArray(value) ? value.filter(isRecord) : [];
}
/** The strings of an array, or none when `value` is not one. */
export function strings(value) {
    return Array.isArray(value)
        ? value.filter((entry) => typeof entry === "string")
        : [];
}
function onAnswerOf(value) {
    const found = ON_ANSWER.find((name) => name === value);
    return found === undefined ? null : found;
}
const LATER = /^later:([1-9][0-9]?)d$/;
function optionResultOf(value) {
    if (value === "close" || value === "release")
        return { kind: value };
    const later = typeof value === "string" ? LATER.exec(value) : null;
    if (later === null)
        return null;
    const days = Number(later[1]);
    return days <= LATER_MAX_DAYS ? { kind: "later", days } : null;
}
/** The recorded option results, or null when there are none or any entry cannot be read. */
function optionResultsOf(value) {
    if (!Array.isArray(value) || value.length === 0)
        return null;
    const outcomes = [];
    for (const entry of value) {
        if (!isRecord(entry) || typeof entry["option"] !== "string")
            return null;
        const result = optionResultOf(entry["result"]);
        if (result === null)
            return null;
        outcomes.push({ option: entry["option"], result });
    }
    return outcomes;
}
/** A value the board could not read, as it shows it: the JSON it got, cut to 64 characters. */
function shownValue(value) {
    return String(JSON.stringify(value)).slice(0, 64);
}
/** A hold with no bucket is due now; any other word the board does not know is unreadable. */
function bucketOf(value) {
    if (value === undefined || value === null)
        return "live";
    return HOLD_BUCKETS.find((name) => name === value) ?? "unknown";
}
/**
 * The record's `id` when it is a task id the board can use (the id grammar,
 * at most 128 characters); null for any other value, so that entry is dropped.
 */
function taskIdOf(raw) {
    const id = stringField(raw, "id");
    return id !== null && isValidItemId(id) ? id : null;
}
/** A date (YYYY-MM-DD) or a time in ISO 8601 with its zone. */
const UNTIL = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2}))?$/;
/** A `hold_until`: absent or null is none; anything but a real date or time is unreadable. */
function untilOf(value) {
    if (value === undefined || value === null)
        return { value: null };
    if (typeof value === "string" && UNTIL.test(value) && !Number.isNaN(Date.parse(value)))
        return { value };
    return { unreadable: `hold_until: ${shownValue(value)}` };
}
/**
 * The `hold_until` a hold carries, and what the board could not read: an
 * unknown bucket word, or a dated hold's `hold_until` that is missing or not
 * a real date or time (both D9).
 */
function holdTimeOf(raw, bucket) {
    if (bucket === "unknown")
        return {
            hold_until: stringField(raw, "hold_until"),
            unreadable: shownValue(raw["hold_bucket"]),
        };
    // Deferred with no date set: a date sent along with it means nothing.
    if (bucket === "deferred")
        return { hold_until: null };
    if (bucket !== "dated")
        return { hold_until: stringField(raw, "hold_until") };
    const until = untilOf(raw["hold_until"]);
    if ("unreadable" in until)
        return { hold_until: null, unreadable: until.unreadable };
    if (until.value === null)
        return { hold_until: null, unreadable: "沒有 hold_until" };
    return { hold_until: until.value };
}
function parseHold(raw) {
    const id = taskIdOf(raw);
    if (id === null)
        return null;
    const bucket = bucketOf(raw["hold_bucket"]);
    const age = raw["hold_age_days"];
    return {
        ...holdTimeOf(raw, bucket),
        id,
        title: textField(raw, "title"),
        question: textField(raw, "question"),
        hold_bucket: bucket,
        unresolved_blocker_ids: strings(raw["unresolved_blocker_ids"]),
        hold_age_days: typeof age === "number" ? age : null,
        origin: textField(raw, "origin"),
        on_answer: onAnswerOf(raw["on_answer"]),
        option_results: optionResultsOf(raw["option_results"]),
        hold_set: stringField(raw, "hold_set"),
    };
}
function epochOrNull(value) {
    return typeof value === "number" && Number.isFinite(value) ? value : null;
}
function parseClosedHold(raw) {
    const id = taskIdOf(raw);
    const digest = stringField(raw, "digest");
    const occurrence = raw["occurrence"];
    if (id === null || digest === null || typeof occurrence !== "number")
        return null;
    return {
        id,
        title: textField(raw, "title"),
        origin: textField(raw, "origin"),
        mode: textField(raw, "mode"),
        answer: textField(raw, "answer"),
        label: textField(raw, "label"),
        source: textField(raw, "source"),
        digest,
        occurrence,
        opened_at: epochOrNull(raw["opened_at"]),
        closed_at: epochOrNull(raw["closed_at"]),
    };
}
const CURSOR_STATUSES = ["start", "delta", "continuity-broken", "absent"];
function parseClosedCursor(raw) {
    if (!isRecord(raw))
        return null;
    const status = CURSOR_STATUSES.find((name) => name === raw["status"]);
    const offset = raw["to_offset"];
    const sha = stringField(raw, "to_prefix_sha256");
    if (status === undefined || typeof offset !== "number" || sha === null)
        return null;
    return { status, to_offset: offset, to_prefix_sha256: sha, more: raw["more"] === true };
}
function parseLedger(raw) {
    if (!isRecord(raw))
        return null;
    const status = raw["status"];
    const offset = raw["to_offset"];
    const sha = stringField(raw, "to_prefix_sha256");
    if (status !== "delta" && status !== "continuity-broken" && status !== "absent")
        return null;
    if (typeof offset !== "number" || sha === null)
        return null;
    return {
        status,
        to_offset: offset,
        to_prefix_sha256: sha,
        more: raw["more"] === true,
        lines: strings(raw["lines"]),
    };
}
/** Builds an entry from a record that must carry a valid task `id`. */
function withId(raw, build) {
    const id = taskIdOf(raw);
    return id === null ? null : build(id);
}
/** A task's crew state; a report that omits it means the state is not known. */
function stateOf(raw) {
    const state = stringField(raw, "state");
    return state === null ? "unknown" : state;
}
function parseTask(raw) {
    return withId(raw, (id) => ({
        id,
        kind: textField(raw, "kind"),
        state: stateOf(raw),
        source: textField(raw, "source"),
        detail: textField(raw, "detail"),
        unstarted: raw["unstarted"] === true,
    }));
}
/** A queued item's `turn`: absent or null is false; anything but a boolean is unreadable. */
function queuedTurn(value) {
    if (value === undefined || value === null)
        return { value: false };
    if (typeof value === "boolean")
        return { value };
    return { unreadable: `turn: ${shownValue(value)}` };
}
function parseQueued(raw) {
    return withId(raw, (id) => {
        const until = untilOf(raw["hold_until"]);
        const turn = queuedTurn(raw["turn"]);
        const unreadable = [until, turn].flatMap((field) => "unreadable" in field ? [field.unreadable] : []);
        return {
            id,
            kind: textField(raw, "kind"),
            title: textField(raw, "title"),
            hold: stringField(raw, "hold"),
            captain: raw["captain"] === true,
            blockers: strings(raw["blockers"]),
            topic_hint: stringField(raw, "topic_hint"),
            hold_until: "value" in until ? until.value : null,
            turn: "value" in turn ? turn.value : false,
            ...(unreadable.length === 0 ? {} : { unreadable: unreadable.join("；") }),
        };
    });
}
/** A number of seconds within `bounds`, or null when `value` is not a finite number. */
function seconds(value, bounds) {
    if (typeof value !== "number" || !Number.isFinite(value))
        return null;
    return Math.min(bounds.max, Math.max(bounds.min, value));
}
const HOME_ID = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;
function parseFeedHome(raw) {
    const id = stringField(raw, "id");
    if (id === null || !HOME_ID.test(id) || id === "main")
        return null;
    return {
        id,
        read_every_s: seconds(raw["read_every_s"], READ_EVERY_S),
        read_timeout_s: seconds(raw["read_timeout_s"], READ_TIMEOUT_S),
    };
}
/** The aggregator block of a root report, or of the board's own copy of the last one. */
export function parseAggregator(raw) {
    if (!isRecord(raw))
        return null;
    return {
        name: stringField(raw, "name"),
        label: stringField(raw, "label"),
        update_hint: stringField(raw, "update_hint"),
    };
}
function parseQuestion(raw) {
    return withId(raw, (id) => ({
        id,
        key: textField(raw, "key"),
        summary: textField(raw, "summary"),
    }));
}
function present(value) {
    return value !== null;
}
export function parseReport(stdout) {
    let raw;
    try {
        raw = JSON.parse(stdout);
    }
    catch {
        return { kind: "invalid" };
    }
    if (!isRecord(raw))
        return { kind: "invalid" };
    if (raw["schema"] !== REPORT_SCHEMA)
        return { kind: "incompatible" };
    const ledger = parseLedger(raw["ledger"]);
    if (ledger === null)
        return { kind: "invalid" };
    return {
        kind: "ok",
        report: {
            code_commit: textField(raw, "code_commit"),
            ledger_enabled: raw["ledger_enabled"] === true,
            tasks: records(raw["tasks"]).map(parseTask).filter(present),
            queued: records(raw["queued"]).map(parseQueued).filter(present),
            holds: records(raw["holds"]).map(parseHold).filter(present),
            status_decisions: records(raw["status_decisions"]).map(parseQuestion).filter(present),
            topics: stringRecord(raw["topics"]),
            topic_asks: stringRecord(raw["topic_asks"]),
            ledger,
            ledger_hint: stringField(raw, "ledger_hint"),
            aggregator: parseAggregator(raw["aggregator"]),
            secondmates: records(raw["secondmates"]).map(parseFeedHome).filter(present),
            closed_holds: records(raw["closed_holds"]).map(parseClosedHold).filter(present),
            closed_cursor: parseClosedCursor(raw["closed_cursor"]),
            metrics: parseMetrics(raw["metrics"]),
            machines: parseMachines(raw["machines"]),
        },
    };
}
/**
 * The tag files a feed's topics call printed: `{"topics": {"<task>": "<tag text>"}}`,
 * the same shape and meaning as a report's `topics` (C7). Only the tasks asked
 * for are kept; a task left out has no tag file.
 *
 * Returns:
 *   The tag texts by task, or null when the output is not that shape, which
 *   the board reads as "not supported or failed".
 */
export function parseTopicsAnswer(stdout, tasks) {
    let raw;
    try {
        raw = JSON.parse(stdout);
    }
    catch {
        return null;
    }
    if (!isRecord(raw) || !isRecord(raw["topics"]))
        return null;
    const given = raw["topics"];
    // No prototype, so a task named __proto__ is kept like any other.
    const found = Object.create(null);
    for (const task of tasks) {
        if (!Object.hasOwn(given, task))
            continue;
        const text = given[task];
        if (typeof text !== "string")
            return null;
        found[task] = text;
    }
    return found;
}
