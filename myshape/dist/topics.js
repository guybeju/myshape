export const QUEUES = ["high", "normal", "later"];
export const RUNNER_KINDS = ["topic", "schedule"];
export const HISTORY_KINDS = [
    "merged",
    "renamed",
    "split",
    "archived",
    "reopened",
    "moved",
    "goal",
];
export const HISTORY_ACTORS = ["page", "command"];
export const TODO_STATES = ["claimed", "rejected", "obsolete"];
export const NAME_MAX = 80;
export const CADENCE_MAX = 80;
export const GOAL_MAX = 200;
const ID_MAX = 64;
export const QUEUE_LABEL = { high: "高", normal: "一般", later: "暫緩" };
export function emptyState() {
    return {
        doc: {
            v: 1,
            next_seq: 1,
            queues: { high: [], normal: [], later: [] },
            topics: {},
            merged: {},
            history: [],
            todos: {},
        },
        archive: { v: 1, topics: {} },
    };
}
export function isQueue(value) {
    return typeof value === "string" && QUEUES.includes(value);
}
/** A usable topic id: the id grammar, and not the name of something every object inherits. */
export function isValidTopicId(id) {
    return (id.length <= ID_MAX && /^[A-Za-z0-9_][A-Za-z0-9._-]*$/.test(id) && !(id in Object.prototype));
}
/** Follows the merged table from `id` to the id that currently owns it. */
export function resolveTopicId(doc, id) {
    let current = id;
    for (let hops = 0; hops < 64; hops += 1) {
        const next = doc.merged[current];
        if (next === undefined)
            return current;
        current = next;
    }
    return current;
}
function refuse(line) {
    return { ok: false, code: "refused", line };
}
function unchanged(state, line) {
    return { ok: true, changed: false, state, line };
}
function changed(state, line, records, dispatchable = []) {
    return { ok: true, changed: true, state, line, records, dispatchable };
}
/** A change that made the topic `subject` (a create or a split). */
function made(state, line, subject, record) {
    return { ok: true, changed: true, state, line, records: [record], dispatchable: [], subject };
}
function clone(state) {
    return structuredClone(state);
}
function codePoints(text) {
    return [...text].length;
}
// Control characters (line breaks, tabs, terminal escapes) and the characters
// that reorder the text around them: a name is printed in terminals and tables.
const NOT_PLAIN_TEXT = /[\p{Cc}\u202A-\u202E\u2066-\u2069]/u;
/** Trims `text` and returns it when it is one non-empty line of plain text within `max` code points. */
export function oneLine(text, max) {
    const trimmed = text.trim();
    if (trimmed === "" || NOT_PLAIN_TEXT.test(trimmed) || codePoints(trimmed) > max)
        return null;
    return trimmed;
}
function idInUse(state, id) {
    return (state.doc.topics[id] !== undefined ||
        state.archive.topics[id] !== undefined ||
        state.doc.merged[id] !== undefined);
}
function slugOf(name) {
    return name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, ID_MAX - 4);
}
/** Picks a fresh id for `name`, advancing `next_seq` when the name has no usable slug. */
function mintId(state, name) {
    const slug = slugOf(name);
    if (slug === "") {
        for (;;) {
            const id = `t${state.doc.next_seq}`;
            state.doc.next_seq += 1;
            if (!idInUse(state, id))
                return id;
        }
    }
    if (!idInUse(state, slug))
        return slug;
    for (let n = 2;; n += 1) {
        const id = `${slug}-${n}`;
        if (!idInUse(state, id))
            return id;
    }
}
function queueOf(doc, id) {
    return QUEUES.find((queue) => doc.queues[queue].includes(id));
}
function removeFromQueues(doc, id) {
    for (const queue of QUEUES) {
        doc.queues[queue] = doc.queues[queue].filter((entry) => entry !== id);
    }
}
/** The id a new topic gets: the caller's `--id` when given and free, else a minted one. */
function chooseId(state, name, wanted) {
    if (wanted === undefined)
        return mintId(state, name);
    if (!isValidTopicId(wanted))
        return refuse(`議題 id 格式不對：${wanted}`);
    if (idInUse(state, wanted))
        return refuse(`議題 id ${wanted} 已經用過，不能重用。`);
    return wanted;
}
/**
 * Makes a new topic, confirmed and last in its queue: `normal` unless the
 * caller names another. A live topic with the same name and goal is the same
 * topic, so a repeat changes nothing and leaves it where it is.
 */
export function create(state, input, now) {
    const name = oneLine(input.name, NAME_MAX);
    const goal = oneLine(input.goal, GOAL_MAX);
    if (name === null)
        return refuse(`名稱要是一行、不能是空的、最多 ${NAME_MAX} 個字。`);
    if (goal === null)
        return refuse(`目標要是一行、不能是空的、最多 ${GOAL_MAX} 個字。`);
    const existing = Object.entries(state.doc.topics).find(([, topic]) => topic.name === name && topic.goal === goal);
    if (existing !== undefined) {
        const [id] = existing;
        const queue = queueOf(state.doc, id);
        const place = queue === undefined ? "沒有排進佇列" : `在「${QUEUE_LABEL[queue]}」`;
        return {
            ok: true,
            changed: false,
            state,
            line: `ok ${id} 本來就有這個議題，${place}`,
            subject: id,
        };
    }
    const next = clone(state);
    const id = chooseId(next, name, input.id);
    if (typeof id !== "string")
        return id;
    const queue = input.queue ?? "normal";
    next.doc.topics[id] = { name, goal, status: "confirmed", created_at: now };
    next.doc.queues[queue].push(id);
    const placed = `排在「${QUEUE_LABEL[queue]}」最後`;
    return made(next, `ok ${id} 已建立，${placed}`, id, {
        kind: "topic.created",
        topic: id,
        text: `議題「${name}」已建立，${placed}`,
    });
}
/** Why a topic that is not live cannot be acted on: it is archived, or it does not exist. */
function unusable(state, id, rawId) {
    if (state.archive.topics[id] !== undefined)
        return refuse(`議題 ${id} 已封存，要先 reopen。`);
    return missing(rawId);
}
function missing(id) {
    return refuse(`沒有 ${id} 這個議題。用 list --all 看有哪些。`);
}
export function merge(state, rawFrom, rawInto, now, reason) {
    const why = reasonOf(reason);
    if (why === null)
        return refuse(REASON_PROBLEM);
    const into = resolveTopicId(state.doc, rawInto);
    const from = resolveTopicId(state.doc, rawFrom);
    if (from === into) {
        if (state.doc.merged[rawFrom] !== undefined)
            return unchanged(state, `ok ${rawFrom} 本來就已併入 ${into}`);
        return refuse("不能把議題併進它自己。");
    }
    const target = state.doc.topics[into];
    if (target === undefined)
        return unusable(state, into, rawInto);
    const source = state.doc.topics[from];
    if (source === undefined)
        return unusable(state, from, rawFrom);
    const next = clone(state);
    delete next.doc.topics[from];
    removeFromQueues(next.doc, from);
    next.doc.merged[from] = into;
    next.doc.history.push({
        at: now,
        kind: "merged",
        topic: into,
        name: target.name,
        from,
        from_name: source.name,
        ...why,
    });
    const marks = mergeMarks(next, source, { id: into, topic: target }, now);
    return changed(next, `ok ${from} 已併入 ${into}${marks.line}`, [
        { kind: "topic.merged", topic: into, text: `議題「${source.name}」已併入「${target.name}」` },
        ...marks.records,
    ]);
}
/**
 * A merge keeps the recurring mark with the topic that stays: the merged
 * topic's mark moves over when the staying topic has none, and the staying
 * topic goes last in 暫緩; when both have one, the staying topic's is kept.
 */
function mergeMarks(next, source, into, now) {
    if (source.recurring === undefined)
        return { line: "", records: [] };
    if (into.topic.recurring !== undefined)
        return { line: `，留下「${into.topic.name}」自己的週期標記`, records: [] };
    next.doc.topics[into.id].recurring = structuredClone(source.recurring);
    const name = into.topic.name;
    const parked = next.doc.queues.later.includes(into.id)
        ? []
        : [putLast(next, { id: into.id, name }, "later", now)];
    const text = `週期標記跟著議題併到「${name}」，議題放在「${QUEUE_LABEL.later}」`;
    return {
        line: `，週期標記跟著過來，議題放在「${QUEUE_LABEL.later}」`,
        records: [...parked, { kind: "topic.recurring_merged", topic: into.id, text }],
    };
}
/** Puts a topic last in `queue`, with the history entry and the record a move there writes. */
function putLast(next, topic, queue, now) {
    const { id, name } = topic;
    removeFromQueues(next.doc, id);
    next.doc.queues[queue].push(id);
    const position = next.doc.queues[queue].length;
    next.doc.history.push({ at: now, kind: "moved", topic: id, name, queue, position });
    const text = `議題「${name}」移到「${QUEUE_LABEL[queue]}」第 ${position}`;
    return { kind: "topic.moved", topic: id, text };
}
const REASON_PROBLEM = `原因要是一行，最多 ${GOAL_MAX} 個字。`;
/** The history fields for an optional reason: none when absent, null when it is not one line. */
function reasonOf(reason) {
    if (reason === undefined)
        return {};
    const line = oneLine(reason, GOAL_MAX);
    return line === null ? null : { reason: line };
}
/**
 * Splits a new confirmed topic off `input.from`, placed right after it in the
 * same queue so work moved to it keeps its priority. Moving the tasks is the
 * caller's job; the history records only that the topic was split off.
 */
export function split(state, input, now) {
    const why = reasonOf(input.reason);
    if (why === null)
        return refuse(REASON_PROBLEM);
    const found = liveTopic(state, input.from);
    if ("ok" in found)
        return found;
    const name = oneLine(input.name, NAME_MAX);
    const goal = oneLine(input.goal, GOAL_MAX);
    if (name === null)
        return refuse(`名稱要是一行、不能是空的、最多 ${NAME_MAX} 個字。`);
    if (goal === null)
        return refuse(`目標要是一行、不能是空的、最多 ${GOAL_MAX} 個字。`);
    const earlier = state.doc.history.find((entry) => entry.kind === "split" &&
        entry.from !== undefined &&
        resolveTopicId(state.doc, entry.from) === found.id &&
        state.doc.topics[entry.topic]?.name === name);
    if (earlier !== undefined)
        return unchanged(state, `ok ${earlier.topic} 本來就已從 ${found.id} 拆出`);
    const queue = QUEUES.find((entry) => state.doc.queues[entry].includes(found.id));
    if (queue === undefined)
        return refuse(`${found.id} 不在任何佇列裡，先用 move 把它排進去。`);
    const next = clone(state);
    const id = chooseId(next, name, input.id);
    if (typeof id !== "string")
        return id;
    next.doc.topics[id] = { name, goal, status: "confirmed", created_at: now };
    const order = next.doc.queues[queue];
    order.splice(order.indexOf(found.id) + 1, 0, id);
    next.doc.history.push({
        at: now,
        kind: "split",
        topic: id,
        name,
        from: found.id,
        from_name: found.topic.name,
        ...why,
    });
    return made(next, `ok ${id} 已從 ${found.id} 拆出，放進「${QUEUE_LABEL[queue]}」`, id, {
        kind: "topic.split",
        topic: id,
        text: `從議題「${found.topic.name}」拆出「${name}」`,
    });
}
function liveTopic(state, rawId) {
    const id = resolveTopicId(state.doc, rawId);
    const topic = state.doc.topics[id];
    if (topic === undefined)
        return unusable(state, id, rawId);
    return { id, topic };
}
export function closePropose(state, rawId, rawReason, now) {
    const found = liveTopic(state, rawId);
    if ("ok" in found)
        return found;
    const reason = oneLine(rawReason, GOAL_MAX);
    if (reason === null)
        return refuse(`理由要是一行、不能是空的、最多 ${GOAL_MAX} 個字。`);
    if (found.topic.close_proposal?.reason === reason)
        return unchanged(state, `ok ${found.id} 已經提議過關閉`);
    const next = clone(state);
    next.doc.topics[found.id].close_proposal = { at: now, reason };
    return changed(next, `ok ${found.id} 已提議關閉，等使用者決定`, [
        { kind: "topic.close_proposed", topic: found.id, text: `提議關閉：${reason}` },
    ]);
}
/** Where `anchor` (merges followed) is in `queue`, or -1 when it is not there or is `id` itself. */
function anchorIndex(queue, id, anchor, doc) {
    const resolved = resolveTopicId(doc, anchor);
    return resolved === id ? -1 : queue.indexOf(resolved);
}
function insertAt(queue, id, position, doc) {
    const without = queue.filter((entry) => entry !== id);
    if (position === undefined)
        return queue.includes(id) ? queue : [...without, id];
    if ("first" in position)
        return [id, ...without];
    if ("last" in position)
        return [...without, id];
    if ("after" in position) {
        const above = anchorIndex(without, id, position.after, doc);
        if (above === -1)
            return `落點上面的 ${position.after} 已經不在那個佇列裡；等頁面更新後再拖一次。`;
        return [...without.slice(0, above + 1), id, ...without.slice(above + 1)];
    }
    const at = anchorIndex(without, id, position.before, doc);
    if (at === -1)
        return `--before 指的 ${position.before} 不在那個佇列裡。`;
    return [...without.slice(0, at), id, ...without.slice(at)];
}
export function move(state, rawId, queue, position, now) {
    const found = liveTopic(state, rawId);
    if ("ok" in found)
        return found;
    const { id } = found;
    const from = queueOf(state.doc, id);
    const target = insertAt(state.doc.queues[queue], id, position, state.doc);
    if (typeof target === "string")
        return refuse(target);
    if (from === queue && target.join("\n") === state.doc.queues[queue].join("\n")) {
        return unchanged(state, `ok ${id} 本來就在「${QUEUE_LABEL[queue]}」的這個位置`);
    }
    const next = clone(state);
    removeFromQueues(next.doc, id);
    next.doc.queues[queue] = [...target];
    const place = target.indexOf(id) + 1;
    const name = found.topic.name;
    next.doc.history.push({ at: now, kind: "moved", topic: id, name, queue, position: place });
    const dispatchable = from === "later" && queue !== "later" ? [id] : [];
    const text = `議題「${name}」移到「${QUEUE_LABEL[queue]}」第 ${place}`;
    return changed(next, `ok ${id} 已移到「${QUEUE_LABEL[queue]}」`, [{ kind: "topic.moved", topic: id, text }], dispatchable);
}
function setText(state, rawId, field, value, now) {
    const id = resolveTopicId(state.doc, rawId);
    const topic = state.doc.topics[id];
    if (topic === undefined)
        return unusable(state, id, rawId);
    const max = field === "name" ? NAME_MAX : GOAL_MAX;
    const label = field === "name" ? "名稱" : "目標";
    const text = oneLine(value, max);
    if (text === null)
        return refuse(`${label}要是一行、不能是空的、最多 ${max} 個字。`);
    if (topic[field] === text)
        return unchanged(state, `ok ${id} ${label}沒有變`);
    const next = clone(state);
    next.doc.topics[id][field] = text;
    if (field === "name") {
        next.doc.history.push({
            at: now,
            kind: "renamed",
            topic: id,
            name: text,
            from_name: topic.name,
        });
        return changed(next, `ok ${id} ${label}已改`, [
            { kind: "topic.renamed", topic: id, text: `議題「${topic.name}」改名為「${text}」` },
        ]);
    }
    next.doc.history.push({ at: now, kind: "goal", topic: id, name: topic.name, goal: text });
    return changed(next, `ok ${id} ${label}已改`, [
        { kind: "topic.goal_changed", topic: id, text: `議題「${topic.name}」的目標改為「${text}」` },
    ]);
}
export function rename(state, rawId, name, now) {
    return setText(state, rawId, "name", name, now);
}
export function setGoal(state, rawId, goal, now) {
    return setText(state, rawId, "goal", goal, now);
}
export function archive(state, rawId, now) {
    const id = resolveTopicId(state.doc, rawId);
    if (state.archive.topics[id] !== undefined)
        return unchanged(state, `ok ${id} 本來就已封存`);
    const topic = state.doc.topics[id];
    if (topic === undefined)
        return missing(rawId);
    const next = clone(state);
    const { close_proposal: _dropped, ...kept } = topic;
    void _dropped;
    next.archive.topics[id] = { ...kept, archived_at: now };
    delete next.doc.topics[id];
    removeFromQueues(next.doc, id);
    const why = topic.close_proposal === undefined ? {} : { reason: topic.close_proposal.reason };
    next.doc.history.push({ at: now, kind: "archived", topic: id, name: topic.name, ...why });
    return changed(next, `ok ${id} 已封存`, [
        { kind: "topic.archived", topic: id, text: `議題「${topic.name}」已封存` },
    ]);
}
export function reopen(state, rawId, queue, now) {
    const id = resolveTopicId(state.doc, rawId);
    const archived = state.archive.topics[id];
    if (archived === undefined) {
        if (state.doc.topics[id] !== undefined)
            return unchanged(state, `ok ${id} 本來就沒有封存`);
        return missing(rawId);
    }
    const next = clone(state);
    const target = queue === undefined ? "normal" : queue;
    const { archived_at: _dropped, ...kept } = archived;
    void _dropped;
    next.doc.topics[id] = { ...kept, status: "confirmed" };
    next.doc.history.push({ at: now, kind: "reopened", topic: id, name: archived.name });
    delete next.archive.topics[id];
    next.doc.queues[target].push(id);
    const dispatchable = target === "later" ? [] : [id];
    return changed(next, `ok ${id} 已重開，放進「${QUEUE_LABEL[target]}」`, [
        {
            kind: "topic.reopened",
            topic: id,
            text: `議題「${archived.name}」已重開，放進「${QUEUE_LABEL[target]}」`,
        },
    ], dispatchable);
}
/** Turns down firstmate's proposal to close a topic. */
export function keepOpen(state, rawId) {
    const id = resolveTopicId(state.doc, rawId);
    const topic = state.doc.topics[id];
    if (topic === undefined)
        return unusable(state, id, rawId);
    if (topic.close_proposal === undefined)
        return unchanged(state, `ok ${id} 沒有關閉的提議`);
    const next = clone(state);
    delete next.doc.topics[id].close_proposal;
    return changed(next, `ok ${id} 先不關`, [
        { kind: "topic.kept", topic: id, text: `議題「${topic.name}」先不關` },
    ]);
}
function sameMark(mark, run_by, cadence) {
    return (mark !== undefined &&
        mark.run_by.kind === run_by.kind &&
        mark.run_by.id === run_by.id &&
        mark.cadence_text === cadence);
}
/** The cadence as stored: none when none was given, null when it is not one short line. */
function cadenceOf(text) {
    return text === undefined ? undefined : oneLine(text, CADENCE_MAX);
}
/** How a line names who runs a marked topic, e.g. 由議題「每日整理」跑（每週一）. */
function runsWords(runner, cadence) {
    return `由${runner}跑${cadence === undefined ? "" : `（${cadence}）`}`;
}
/**
 * Marks a live topic as run by another recurring job and keeps it in 暫緩:
 * a topic elsewhere goes last there. The same mark again changes nothing.
 */
export function setRecurring(state, rawId, input, now) {
    const found = liveTopic(state, rawId);
    if ("ok" in found)
        return found;
    const cadence = cadenceOf(input.cadence_text);
    if (cadence === null)
        return refuse(`頻率要是一行、不能是空的、最多 ${CADENCE_MAX} 個字。`);
    const { id, topic } = found;
    const parked = state.doc.queues.later.includes(id);
    const runs = runsWords(input.runner_words, cadence);
    if (sameMark(topic.recurring, input.run_by, cadence) && parked)
        return unchanged(state, `ok ${id} 本來就${runs}`);
    const next = clone(state);
    next.doc.topics[id].recurring = {
        run_by: { kind: input.run_by.kind, id: input.run_by.id },
        ...(cadence === undefined ? {} : { cadence_text: cadence }),
        by: input.by,
        at: now,
    };
    const set = {
        kind: "topic.recurring_set",
        topic: id,
        text: `議題「${topic.name}」${runs}`,
    };
    if (parked)
        return changed(next, `ok ${id} 已標記：${runs}`, [set]);
    const moved = putLast(next, { id, name: topic.name }, "later", now);
    return changed(next, `ok ${id} 已標記：${runs}，放進「${QUEUE_LABEL.later}」`, [set, moved]);
}
/**
 * Takes a topic's recurring mark off: it goes back under the ordinary queue
 * rules, last in `queue` (staying put when that is where it already is).
 */
export function clearRecurring(state, rawId, queue, now) {
    const found = liveTopic(state, rawId);
    if ("ok" in found)
        return found;
    const { id, topic } = found;
    if (topic.recurring === undefined)
        return unchanged(state, `ok ${id} 沒有週期標記`);
    const next = clone(state);
    delete next.doc.topics[id].recurring;
    const line = `ok ${id} 已清掉週期標記，放在「${QUEUE_LABEL[queue]}」`;
    const cleared = {
        kind: "topic.recurring_cleared",
        topic: id,
        text: `議題「${topic.name}」不再由別的週期工作跑，放在「${QUEUE_LABEL[queue]}」`,
    };
    const from = queueOf(state.doc, id);
    if (from === queue)
        return changed(next, line, [cleared]);
    const moved = putLast(next, { id, name: topic.name }, queue, now);
    const dispatchable = from === "later" && queue !== "later" ? [id] : [];
    return changed(next, line, [cleared, moved], dispatchable);
}
/** Marks the history entries a change just added with where the change was made. */
export function stampHistory(result, before, by) {
    if (result.state.doc.history.length <= before)
        return result;
    const state = clone(result.state);
    for (const entry of state.doc.history.slice(before))
        entry.by = by;
    return { ...result, state };
}
