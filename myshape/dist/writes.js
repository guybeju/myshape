// Everything the board hands the aggregator on the captain's behalf: messages,
// direct messages to agents, answers to decisions, filings under a topic, and
// notices of what happened on the board. Each write is one action record
// (contracts section 7.2), recorded in the audit log before it runs and at
// every state change, retried only when the deliverer says so, and resumed
// after a restart from the audit log alone. While the deliverer may not run,
// writes wait; they are handed over in record order, oldest first, when it may
// again: at the next start, at the page's confirmation of the deliverer,
// after a good read of the root home, and before any newer write is sent.
//
// A schedule notice comes with a fixed id from the clock, so handing it in
// again does nothing, and with a time after which it is no longer worth
// sending: it then ends expired instead of being sent, retried, released or
// resumed, and a newer notice of the same occurrence can expire it sooner.
import crypto from "node:crypto";
import { appendLine, isRecord, readCompleteLines, stringField } from "./files.js";
export const DEFAULT_WRITE_TIMINGS = {
    retryDelaysMs: [10_000, 30_000, 60_000, 300_000, 900_000],
    resumeWindowMs: 30 * 60_000,
    commandTimeoutMs: 400_000,
};
/**
 * The record a delivered write leaves, by its kind: an answer and a tag change
 * the aggregator's side, so the board records them; a message, a direct
 * message and a notice are communication, not a change, and leave none. A new
 * kind does not compile until it is listed here.
 */
export const ON_DELIVERED = {
    answer: "hold.answered",
    tag: "agent.tagged",
    message: null,
    direct: null,
    notice: null,
};
/**
 * The record a write handled elsewhere leaves: an answer found its decision
 * already ended, which the board records; a tag found the task filed by
 * someone else, which is that filing's own record.
 */
export const ON_HANDLED_ELSEWHERE = {
    answer: "hold.closed",
    tag: null,
    message: null,
    direct: null,
    notice: null,
};
/** The kind of record a write that ended in `state` leaves, or null when it leaves none. */
function recordKind(action, state) {
    if (state !== "delivered" && state !== "handled_elsewhere")
        return null;
    // A deferral leaves its decision open, and one handled elsewhere may have too.
    if (action.kind === "answer" && action.mode === "defer")
        return "hold.deferred";
    return (state === "delivered" ? ON_DELIVERED : ON_HANDLED_ELSEWHERE)[action.kind];
}
/** What the record of an answer to the decision `who` says. */
function answerText(record, action, who) {
    if (record.state === "delivered")
        return `在看板回答 ${who}：${record.text}${action.mode === "defer" ? `（延到 ${action.until}）` : ""}`;
    return action.mode === "defer"
        ? `待決事項 ${who} 已在別處處理過，看板上的回答「${record.text}」沒有生效`
        : `待決事項 ${who} 已在別處結束，看板上的回答「${record.text}」沒有送出`;
}
/** The record of how a write ended, or null when it leaves none. */
export function deliveryRecord(record) {
    const { action, state } = record;
    const kind = recordKind(action, state);
    if (kind === null)
        return null;
    const where = { topic: record.topic, home: record.home, task: record.task };
    const who = `${record.home}/${record.task ?? ""}`;
    if (action.kind !== "answer")
        return { kind, ...where, text: `${who} ${record.text}` };
    const said = action.label === "" ? action.answer : action.label;
    const outcome = state === "delivered" ? said : "elsewhere";
    return { kind, ...where, outcome, text: answerText(record, action, who) };
}
const AUDIT_MODE = 0o600;
const ERROR_MAX = 600;
const UNFINISHED = ["sending", "retrying"];
export const NEEDS_ATTENTION = ["failed", "undelivered", "unknown"];
const OUTCOMES = ["delivered", "handled_elsewhere", "retry", "failed"];
function errorText(result) {
    return (result.stderr.trim() || result.stdout.trim() || `exit ${result.code ?? "?"}`).slice(0, ERROR_MAX);
}
/** The deliverer's outcome: its last stdout line; anything else is a failure with its stderr. */
export function parseOutcome(result) {
    const lines = result.stdout.split("\n").filter((line) => line.trim() !== "");
    let parsed = null;
    try {
        parsed = JSON.parse(lines[lines.length - 1] ?? "");
    }
    catch {
        parsed = null;
    }
    const outcome = isRecord(parsed) ? parsed["outcome"] : undefined;
    if (typeof outcome !== "string" || !OUTCOMES.includes(outcome))
        return { kind: "failed", error: errorText(result) };
    if (outcome === "delivered" || outcome === "handled_elsewhere")
        return { kind: outcome };
    const error = isRecord(parsed) ? stringField(parsed, "error") : null;
    return {
        kind: outcome,
        error: (error ?? errorText(result)).slice(0, ERROR_MAX),
    };
}
/** When a write stops being worth handing over: a schedule notice's expires_at; null when never. */
export function expiresAt(action) {
    if (action.kind !== "notice")
        return null;
    const at = action.occurrence?.expires_at;
    return at === undefined ? null : Date.parse(at);
}
/** Why `record` may no longer be handed over at `nowMs`, or null when it may. */
function overdue(record, nowMs) {
    const at = expiresAt(record.action);
    if (at === null || nowMs < at)
        return null;
    return `沒送：已過期限 ${new Date(at).toISOString()}`;
}
/** The states a write may expire from: it has not reached the deliverer, or will try again. */
const EXPIRABLE = ["waiting", "sending", "retrying"];
/** True when handing the same record over again cannot make it take effect twice. */
export function isDedupable(action) {
    return action.kind !== "direct";
}
/** The one line the deliverer reads on stdin. */
export function actionRecord(record) {
    return JSON.stringify({ v: 1, id: record.id, attempt: record.attempt, ...record.action });
}
function lastLine(text) {
    const lines = text.trimEnd().split("\n");
    return lines[lines.length - 1];
}
/** One audit line about a write; lines about rejected requests carry no write id and yield null. */
function parseAuditLine(line) {
    let entry;
    try {
        entry = JSON.parse(line);
    }
    catch {
        return null;
    }
    if (!isRecord(entry))
        return null;
    const id = stringField(entry, "write_id");
    const state = stringField(entry, "state");
    return id === null || state === null ? null : { id, state, fields: entry };
}
export class WriteEngine {
    auditFile;
    host;
    timings;
    records = new Map();
    queues = new Map();
    timers = new Set();
    /** The writes whose deliverer is running now; they can no longer expire. */
    running = new Set();
    /** When each write reached the state it is in, epoch ms, from its last audit line. */
    settled = new Map();
    constructor(auditFile, host, timings) {
        this.auditFile = auditFile;
        this.host = host;
        this.timings = timings;
        for (const line of readCompleteLines(this.auditFile))
            this.replay(line);
    }
    /** When the write reached the state it is in, epoch ms, or null when the board does not know. */
    settledAt(id) {
        const at = this.settled.get(id);
        return at === undefined ? null : at;
    }
    /** True when writes go to the deliverer now; false when they wait. */
    get connected() {
        return this.host.blocked() === null;
    }
    /** The waiting writes, oldest first. */
    waiting() {
        return [...this.records.values()].filter((record) => record.state === "waiting");
    }
    /**
     * Hands over, in record order, every write a restart left waiting or
     * unfinished. Called once, before the service answers anyone, so nothing
     * submitted afterwards can overtake them.
     */
    resumeUnfinished() {
        this.expireOverdue();
        const released = this.connected && this.recordRelease();
        for (const record of this.records.values()) {
            if (record.state === "waiting") {
                if (released)
                    this.release(record);
            }
            else if (UNFINISHED.includes(record.state)) {
                this.resume(record);
            }
        }
    }
    /**
     * Hands every waiting write over, oldest first, when the deliverer may run
     * and the record of it was saved; returns how many went.
     */
    releaseWaiting() {
        this.expireOverdue();
        const waiting = this.waiting();
        if (waiting.length === 0 || !this.connected || !this.recordRelease())
            return 0;
        for (const record of waiting)
            this.release(record);
        return waiting.length;
    }
    /** Saves the record of releasing the waiting writes; true when there are none. */
    recordRelease() {
        const ids = this.waiting().map((record) => record.id);
        return ids.length === 0 || this.host.onRelease(ids);
    }
    /**
     * Records a new write and starts delivering it, or leaves it waiting. With
     * a fixed id that is already known, nothing happens and the known write is
     * returned; a new one first expires the writes it supersedes. A write
     * already past its expiry is recorded expired and never handed over.
     */
    submit(input, fixed) {
        const known = fixed === undefined ? undefined : this.records.get(fixed.id);
        if (known !== undefined)
            return known;
        for (const id of fixed?.supersedes ?? [])
            this.expire(id, "沒送：同一場的「到了」取代了它");
        const record = {
            ...input,
            id: fixed?.id ?? `w-${Date.now().toString(36)}-${crypto.randomBytes(3).toString("hex")}`,
            state: "waiting",
            attempt: 0,
            error: null,
            nextAt: null,
            createdAt: Date.now(),
        };
        const late = overdue(record, Date.now());
        if (late === null)
            this.start(record);
        else {
            this.records.set(record.id, record);
            this.audit(record, { sending: record });
            this.finishExpired(record, late);
        }
        return record;
    }
    /** Records a new write and sends it, or leaves it waiting for the deliverer. */
    start(record) {
        // Older writes waiting for the deliverer go first, or this one would overtake them.
        const connected = this.connected && (this.waiting().length === 0 || this.releaseWaiting() > 0);
        if (connected)
            record.state = "sending";
        this.records.set(record.id, record);
        this.audit(record, { sending: record });
        if (connected)
            this.enqueue(record, false);
        // A waiting write changes nothing else later, so the page must hear of it now.
        else
            this.host.onChange();
    }
    /**
     * Gives up on a write that has not reached the deliverer: it ends expired
     * with `reason`. Returns false, changing nothing, when the write is unknown,
     * already ended, or its deliverer is running.
     */
    expire(id, reason) {
        const record = this.records.get(id);
        if (record === undefined || !EXPIRABLE.includes(record.state) || this.running.has(id))
            return false;
        this.finishExpired(record, reason);
        return true;
    }
    /** Expires every write that waits or retries past its expiry. */
    expireOverdue() {
        const nowMs = Date.now();
        for (const record of this.records.values()) {
            const late = overdue(record, nowMs);
            if (late !== null)
                this.expire(record.id, late);
        }
    }
    finishExpired(record, reason) {
        this.setState(record, "expired", reason);
        this.host.onExpired(record);
    }
    /** Sends a failed write again under the same id; one past its expiry ends expired instead. */
    resend(id, confirmed) {
        const record = this.records.get(id);
        if (record === undefined)
            return "沒有這筆寫入。";
        if (!NEEDS_ATTENTION.includes(record.state))
            return "這筆寫入不需要重送。";
        if (record.state === "unknown" && !confirmed)
            return "這筆寫入結果不明，重送可能會重複，需要先確認。";
        const late = overdue(record, Date.now());
        if (late !== null) {
            this.finishExpired(record, late);
            return "這則通知已經過期，不再送。";
        }
        record.attempt = 0;
        if (!this.connected) {
            this.setState(record, "waiting", null);
            return null;
        }
        this.setState(record, "sending", null);
        this.enqueue(record, true);
        return null;
    }
    ignore(id) {
        const record = this.records.get(id);
        if (record === undefined)
            return "沒有這筆寫入。";
        if (!NEEDS_ATTENTION.includes(record.state))
            return "這筆寫入不需要忽略。";
        this.setState(record, "ignored", null);
        return null;
    }
    stop() {
        for (const timer of this.timers)
            clearTimeout(timer);
        this.timers.clear();
    }
    audit(record, extra) {
        const at = Date.now();
        this.settled.set(record.id, at);
        const line = {
            ts: new Date(at).toISOString(),
            write_id: record.id,
            state: record.state,
            attempt: record.attempt,
            ...extra,
        };
        appendLine(this.auditFile, JSON.stringify(line), AUDIT_MODE);
    }
    setState(record, state, error, nextAt = null) {
        record.state = state;
        record.error = error;
        record.nextAt = nextAt;
        this.audit(record, {
            ...(error === null ? {} : { error }),
            ...(nextAt === null ? {} : { next_at: new Date(nextAt).toISOString() }),
        });
        this.host.onChange();
    }
    enqueue(record, reconcileFirst) {
        void this.deliver(record, reconcileFirst).catch((error) => {
            this.setState(record, "failed", `看板內部錯誤：${error.message}`);
        });
    }
    /**
     * Runs `task` after every earlier run for the same home has finished. Only
     * runs are serialized; a write waiting for its next retry does not hold up
     * the other writes to that home.
     */
    exclusive(home, task) {
        const queued = this.queues.get(home);
        const previous = queued === undefined ? Promise.resolve() : queued;
        const result = previous.then(task);
        this.queues.set(home, result.then(() => undefined, () => undefined));
        return result;
    }
    sleep(ms) {
        return new Promise((resolve) => {
            const timer = setTimeout(() => {
                this.timers.delete(timer);
                resolve();
            }, ms);
            this.timers.add(timer);
        });
    }
    /** Runs a write to a final state, waiting out the retry delays in between. */
    async deliver(record, reconcileFirst) {
        let reconcile = reconcileFirst;
        for (;;) {
            const outcome = await this.exclusive(record.home, () => this.attempt(record, reconcile));
            reconcile = true;
            if (outcome === null)
                return;
            if (outcome.kind === "wait") {
                this.setState(record, "waiting", null);
                return;
            }
            if (outcome.kind !== "retry") {
                this.setState(record, outcome.kind, outcome.kind === "failed" ? outcome.error : null);
                if (outcome.kind !== "failed")
                    this.host.onFinished(record);
                return;
            }
            const delay = this.timings.retryDelaysMs[record.attempt];
            if (delay === undefined) {
                this.setState(record, "undelivered", outcome.error);
                return;
            }
            record.attempt += 1;
            this.setState(record, "retrying", outcome.error, Date.now() + delay);
            await this.sleep(delay);
            if (record.state === "expired")
                return;
        }
    }
    /**
     * One run of the deliverer, or null when the write expired first: it is
     * checked here, after any wait behind another run for the same home.
     */
    async attempt(record, reconcile) {
        if (record.state === "expired")
            return null;
        const late = overdue(record, Date.now());
        if (late !== null) {
            this.finishExpired(record, late);
            return null;
        }
        this.running.add(record.id);
        try {
            if (record.action.kind === "tag" && reconcile) {
                const settled = await this.reconcileTag(record.action);
                if (settled !== null)
                    return settled;
            }
            const result = await this.host.run({ kind: "deliver", record: actionRecord(record) }, this.timings.commandTimeoutMs);
            return result.blocked === undefined ? parseOutcome(result) : { kind: "wait" };
        }
        finally {
            this.running.delete(record.id);
        }
    }
    /**
     * Before any attempt to file a task after the first, the home is read
     * afresh: the tag may already be in place, or someone else may have filed
     * the task under another topic since, in which case it is left alone.
     */
    async reconcileTag(action) {
        const tags = await this.host.readTags(action.home, action.task);
        if (tags === null)
            return { kind: "retry", error: "對帳時讀不到那個 home。" };
        const current = lastLine(tags);
        if (current.split(" ")[0] === action.topic)
            return { kind: "delivered" };
        return current === action.last_tag_line ? null : { kind: "handled_elsewhere" };
    }
    replay(line) {
        const entry = parseAuditLine(line);
        if (entry === null)
            return;
        const sending = entry.fields["sending"];
        // A write a board recorded before action records existed carries a plan
        // instead; it is not loaded, so it is neither resumed nor shown.
        if (isRecord(sending) && isRecord(sending["action"]))
            this.records.set(entry.id, sending);
        const record = this.records.get(entry.id);
        if (record === undefined)
            return;
        const attempt = entry.fields["attempt"];
        record.state = entry.state;
        record.attempt = typeof attempt === "number" ? attempt : record.attempt;
        record.error = stringField(entry.fields, "error");
        record.nextAt = null;
        const ts = stringField(entry.fields, "ts");
        const at = ts === null ? Number.NaN : Date.parse(ts);
        if (Number.isNaN(at))
            this.settled.delete(entry.id);
        else
            this.settled.set(entry.id, at);
    }
    /** A waiting write never ran: it starts from attempt 0 whatever its age. */
    release(record) {
        record.attempt = 0;
        this.setState(record, "sending", null);
        this.enqueue(record, false);
    }
    resume(record) {
        const late = overdue(record, Date.now());
        if (late !== null) {
            this.finishExpired(record, late);
        }
        else if (!isDedupable(record.action)) {
            this.setState(record, "unknown", "看板在送出途中重啟，不知道有沒有送到。");
        }
        else if (Date.now() - record.createdAt > this.timings.resumeWindowMs) {
            this.setState(record, "undelivered", "看板重啟時這筆已經放太久，沒有自動接著送。");
        }
        else if (!this.connected) {
            this.setState(record, "waiting", null);
        }
        else {
            this.enqueue(record, true);
        }
    }
}
