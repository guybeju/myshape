// Summaries the aggregator has not written (spec/contracts.markdown section
// 7.1, summary.missing): a task's PR went ready or was merged, by its home's
// ledger, and no matching summary came within the grace. The board marks the
// row on the topic page and hands the aggregator one notice per gap; rows
// older than go-live, the moment the first board with this code started, are
// never gaps. Pure, apart from the one go-live file: the service builds the
// gaps, shows them and hands over the notices under their fixed ids.
import crypto from "node:crypto";
import { isRecord, readJsonFile, writeFileAtomic } from "./files.js";
import { MAIN_HOME, SUMMARY_KINDS } from "./journal.js";
/** How long after its row a summary may come before the board counts it missing. */
export const GAP_GRACE_MINUTES = 15;
/** How much earlier than its row a summary may be and still answer it: far clocks may run ahead. */
const CLOCK_SKEW_S = 300;
const ID_MAX = { home: 64, task: 128 };
const PR_MAX = 300;
const ID = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;
/** An http(s) URL of plain characters only: no space, control, format or quoting character. */
const PR_URL = /^https?:\/\/[A-Za-z0-9.-]+(?::[0-9]{1,5})?(?:[/?#][A-Za-z0-9\-._~%/?#=&+:@,;]*)?$/;
const FILE_MODE = 0o644;
/** The ledger events a summary answers, and the kind each one wants. */
const WANTED = {
    "task.pr_ready": "ready",
    "task.merged": "landed",
};
/** The summaries that answer each kind of gap: a landed summary also says a ready PR went in. */
const ANSWERS = {
    ready: ["ready", "landed"],
    landed: ["landed"],
};
function isId(value, max) {
    return value.length <= max && ID.test(value);
}
function prOf(fields) {
    const pr = fields["pr"];
    return typeof pr === "string" && pr.length <= PR_MAX && PR_URL.test(pr) ? pr : null;
}
/** The row a ledger event gives, or null for any other event or one the board cannot name. */
function gapRow(event) {
    const kind = WANTED[event.event];
    if (kind === undefined)
        return null;
    if (!isId(event.home, ID_MAX.home) || !isId(event.task, ID_MAX.task))
        return null;
    const { home, task, ts } = event;
    return { home, task, kind, event: event.event, ts, pr: prOf(event.fields) };
}
/** Whether a summary or a retraction is about `row`'s task and of a kind that answers it. */
function answersRow(row, entry) {
    return (entry.home === row.home && entry.task === row.task && ANSWERS[row.kind].includes(entry.kind));
}
/**
 * When the gap of `latest` opened, or null when it is answered: its first
 * row of the same PR, or the latest retraction of a summary that had answered
 * it. A summary from then on answers it, and so does a later merge a ready one.
 */
function openedAt(latest, rows, merges, input) {
    const start = Math.min(...rows.filter((row) => row.pr === latest.pr).map((row) => row.ts));
    if (latest.kind === "ready" && merges.some((merge) => merge.ts >= start))
        return null;
    const answers = (entry) => answersRow(latest, entry) && entry.ts >= start - CLOCK_SKEW_S;
    if (input.summaries.some(answers))
        return null;
    const retracted = input.retractions.filter((mark) => answers({ ...mark, ts: mark.target }));
    return Math.max(start, ...retracted.map((mark) => mark.ts));
}
/** The gap one task's rows of one kind leave once the grace has passed, or null. */
function gapOf(rows, merges, input) {
    const latest = rows.at(-1);
    if (latest === undefined)
        return null;
    const since = openedAt(latest, rows, merges, input);
    if (since === null || (since + GAP_GRACE_MINUTES * 60) * 1000 > input.nowMs)
        return null;
    const { home, task, kind, event, ts, pr } = latest;
    return { home, task, kind, event, rowTs: ts, since, pr };
}
/** Every summary still missing now, in the order of their tasks' first rows. */
export function summaryGaps(input) {
    const { goLive } = input;
    if (goLive === null)
        return [];
    const byTask = new Map();
    for (const event of input.events) {
        if (event.src !== "ledger" || event.ts < goLive)
            continue;
        const row = gapRow(event);
        if (row === null)
            continue;
        const key = `${row.home}\t${row.task}`;
        let rows = byTask.get(key);
        if (rows === undefined) {
            rows = { ready: [], landed: [] };
            byTask.set(key, rows);
        }
        rows[row.kind].push(row);
    }
    return [...byTask.values()].flatMap(({ ready, landed }) => [gapOf(ready, landed, input), gapOf(landed, [], input)].filter((gap) => gap !== null));
}
const HAPPENED = { ready: "PR 已就緒", landed: "已合併" };
/**
 * The one notice of a gap: what happened and which summary is missing, in
 * plain words, never a command to run. Its fixed id hashes what makes the
 * gap this one (home, task, kind, PR, when it opened), so a gap is handed
 * over once, across restarts too, and a retraction's new gap once more.
 */
export function gapNotice(gap) {
    const identity = JSON.stringify([gap.home, gap.task, gap.kind, gap.pr, gap.since]);
    const digest = crypto.createHash("sha256").update(identity).digest("hex").slice(0, 16);
    const pr = gap.pr === null ? "帳本裡沒有可用的 PR 網址" : `PR ${gap.pr}`;
    return {
        id: `w-g-${digest}`,
        text: `看板沒有收到一則摘要：home「${gap.home}」的 task「${gap.task}」${HAPPENED[gap.kind]}（${pr}），` +
            `${GAP_GRACE_MINUTES} 分鐘後看板還沒有收到它的 ${gap.kind} 摘要。` +
            "這不是要使用者決定的事，不用開待決事項，也不用動任何卡：" +
            `請照規則裡寫摘要的那一條，為這個 task 寫一則一到三句的 ${gap.kind} 摘要。同一個缺口只通知一次。`,
    };
}
/**
 * Go-live, epoch seconds, from data/myshape/summary-gaps.json: written the
 * first time the board starts with no such file, read back afterwards. A file
 * the board cannot read, or cannot write, gives null and a line for the log,
 * and is left as it is: the board never guesses an earlier go-live.
 */
export function loadGoLive(file, nowMs) {
    let raw;
    try {
        raw = readJsonFile(file);
    }
    catch (error) {
        return {
            since: null,
            problem: `summary gaps off: ${file} is not JSON: ${error.message}`,
        };
    }
    if (raw === null) {
        try {
            const since = new Date(nowMs).toISOString();
            writeFileAtomic(file, `${JSON.stringify({ v: 1, since })}\n`, FILE_MODE);
            return { since: nowMs / 1000, problem: null };
        }
        catch (error) {
            return {
                since: null,
                problem: `summary gaps off: cannot write ${file}: ${error.message}`,
            };
        }
    }
    const since = isRecord(raw) && raw["v"] === 1 ? raw["since"] : undefined;
    const at = typeof since === "string" ? Date.parse(since) : Number.NaN;
    return Number.isNaN(at)
        ? { since: null, problem: `summary gaps off: ${file} is not {"v":1,"since":<UTC time>}` }
        : { since: at / 1000, problem: null };
}
/** The kind as the log may show it: a summary kind, "-" when absent, "invalid" otherwise. */
function shownKind(value) {
    if (value === undefined)
        return "-";
    return SUMMARY_KINDS.some((name) => name === value) ? String(value) : "invalid";
}
/** One argument as the log may show it: an id, "-" when absent, "invalid" otherwise. */
function shown(value, max) {
    if (value === undefined)
        return "-";
    return typeof value === "string" && isId(value, max) ? value : "invalid";
}
/**
 * The service.log line of a refused `summary` or `retract`: the operation,
 * the home (main when none was given), the task, the kind and why. It never
 * carries the text.
 */
export function summaryRefusalLine(op, args, reason) {
    const home = args["home"] === undefined ? MAIN_HOME : shown(args["home"], ID_MAX.home);
    const task = shown(args["task"], ID_MAX.task);
    const kind = shownKind(args["kind"]);
    return `${op} refused: home=${home} task=${task} kind=${kind} reason=${reason}`;
}
