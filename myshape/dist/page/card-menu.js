import { h } from "./dom.js";
import { scheduledTopics } from "./schedules.js";
import { BAD_WRITES, QUEUES, QUEUE_LABEL, WRITE_LABEL, agentName } from "./state.js";
/** The most a message holds, in characters (actions.ts MESSAGE_MAX; page scripts cannot load it). */
export const MESSAGE_MAX = 4000;
/** How long a request just sent cannot be sent again, so a second press sends no second note. */
export const REPEAT_MS = 30_000;
/** How long the line of a delivered note stays on its card. */
export const SHOWN_MS = 600_000;
const TITLE_MAX = 120;
/** A title on one line, cut to TITLE_MAX characters. */
function shortTitle(title) {
    const chars = [...title.replace(/\s+/g, " ").trim()];
    return chars.length > TITLE_MAX ? `${chars.slice(0, TITLE_MAX).join("")}…` : chars.join("");
}
/** The words that name a card in a note: its kind, title, topic and ids. */
export function cardRef(subject, topicName) {
    const title = subject.title === null ? "" : `「${shortTitle(subject.title)}」`;
    const ids = subject.ids.map((id) => `，${id}`).join("");
    return `${subject.kind}卡${title}（議題「${topicName}」，id ${subject.topic}${ids}）`;
}
const ASKS = {
    info: {
        label: "需要更多資訊",
        text: (ref) => `使用者在看板上按了「需要更多資訊」：${ref}。請補上這張卡的細節：更新它的原因或內容，讓使用者看得懂要決定或要做的是什麼。卡留著，不要關掉。`,
    },
    relevant: {
        label: "還要做嗎？",
        text: (ref) => `使用者在看板上按了「還要做嗎？」：${ref}。請對照現況重新確認這一項：已經不需要了，就附上證據關掉它；還需要，就回一句說明它為什麼仍然成立。`,
    },
};
/** The message a request sends about the card `ref` names. */
export function askText(ask, ref) {
    return ASKS[ask].text(ref);
}
/** The message a typed note sends about the card `ref` names. */
export function noteText(ref, typed) {
    return `使用者在看板上對${ref}寫了：${typed.trim()}`;
}
const SENT_WORDS = {
    info: ASKS.info.label,
    relevant: ASKS.relevant.label,
    note: "你寫的話",
};
/** Which of the card's requests a message's text is, or null when it is not about the card. */
export function sentAs(text, ref) {
    if (text === askText("info", ref))
        return "info";
    if (text === askText("relevant", ref))
        return "relevant";
    return text.startsWith(noteText(ref, "")) ? "note" : null;
}
/**
 * The newest message about the card on `topic`; a delivered one only for
 * SHOWN_MS after it was sent, one that did not arrive until it is ignored.
 */
export function latestSent(writes, topic, ref, nowMs) {
    const mine = writes.filter((write) => write.kind === "message" &&
        write.topic === topic &&
        write.state !== "ignored" &&
        sentAs(write.text, ref) !== null &&
        (write.state !== "delivered" || nowMs - write.created_at <= SHOWN_MS));
    return mine.toSorted((a, b) => b.created_at - a.created_at)[0] ?? null;
}
/**
 * The moves a topic's card offers: first and last in its queue, then the end
 * of each other queue; none when the topic is in no queue. A scheduled topic
 * stays in 暫緩, its place set by its time.
 */
export function priorityMoves(view, topic) {
    const queue = QUEUES.find((name) => view.queues[name].includes(topic));
    if (queue === undefined)
        return [];
    const list = view.queues[queue];
    const first = list[0] ?? topic;
    const stays = scheduledTopics(view.schedules).has(topic) ? "有排程，位置由時間決定" : null;
    return [
        {
            label: "移到最前",
            queue,
            anchor: { before: first },
            why: first === topic ? "已經在最前" : null,
        },
        {
            label: "移到最後",
            queue,
            anchor: { last: true },
            why: list.at(-1) === topic ? "已經在最後" : null,
        },
        ...QUEUES.filter((other) => other !== queue).map((other) => ({
            label: `移到「${QUEUE_LABEL[other]}」`,
            queue: other,
            anchor: { last: true },
            why: stays,
        })),
    ];
}
/** When each card's request was last pressed, by card and request, in epoch milliseconds. */
const pressedAt = new Map();
function justSent(key, nowMs) {
    const at = pressedAt.get(key);
    return at !== undefined && nowMs - at < REPEAT_MS;
}
/** Calls `close` on Escape. */
function onEscape(close) {
    return (event) => {
        if (event.key === "Escape")
            close();
    };
}
function askButton(tools, ask) {
    const { actions, subject, key, ref } = tools;
    const pressKey = `${key}|${ask}`;
    const sent = justSent(pressKey, Date.now());
    const press = () => {
        if (justSent(pressKey, Date.now()))
            return;
        pressedAt.set(pressKey, Date.now());
        actions.send("messages", { topic: subject.topic, text: askText(ask, ref) });
        actions.toggle(`menu:${key}`);
    };
    const label = ASKS[ask].label;
    return h("button", { role: "menuitem", disabled: sent, onclick: press }, sent ? `${label}（剛送出）` : label);
}
/** Why a topic has no priority to change. */
function noMoves(view, topic) {
    return view.topics[topic]?.status === "archived"
        ? "議題已封存，沒有優先順序"
        : "這個議題不在任何佇列裡";
}
function moveButton(tools, move) {
    const press = () => {
        tools.actions.move(tools.subject.topic, move.queue, move.anchor);
        tools.actions.toggle(`menu:${tools.key}`);
    };
    return h("button", { role: "menuitem", disabled: move.why !== null, onclick: press }, move.why === null ? move.label : `${move.label}（${move.why}）`);
}
/** 改議題優先順序 and, once opened, its moves. */
function priorityPart(tools) {
    const { view, subject, key } = tools;
    const moves = priorityMoves(view, subject.topic);
    if (moves.length === 0)
        return h("button", { role: "menuitem", disabled: true }, `改議題優先順序（${noMoves(view, subject.topic)}）`);
    const openKey = `move:${key}`;
    const open = tools.page.open.has(openKey);
    return [
        h("button", {
            role: "menuitem",
            "aria-expanded": String(open),
            onclick: () => tools.actions.toggle(openKey),
        }, "改議題優先順序…"),
        open
            ? h("div", { class: "card-moves" }, moves.map((move) => moveButton(tools, move)))
            : null,
    ];
}
function menuPanel(tools) {
    const close = () => tools.actions.toggle(`menu:${tools.key}`);
    return h("div", { class: "card-menu", role: "menu", onkeydown: onEscape(close) }, askButton(tools, "info"), askButton(tools, "relevant"), priorityPart(tools));
}
function notePanel(tools) {
    const { page, actions, subject, key, ref } = tools;
    const draftKey = `note-text:${key}`;
    const send = () => actions.message(subject.topic, draftKey, (typed) => noteText(ref, typed));
    return h("div", { class: "card-note btns", onkeydown: onEscape(() => actions.toggle(`note:${key}`)) }, h("input", {
        type: "text",
        "data-key": draftKey,
        maxlength: MESSAGE_MAX - [...noteText(ref, "")].length,
        placeholder: `給 ${agentName()} 的話（會附上這張卡）`,
        value: page.drafts.get(draftKey) ?? "",
        oninput: (event) => actions.draft(draftKey, event.target.value),
        onkeydown: (event) => {
            if (event.key === "Enter")
                send();
        },
    }), h("button", { class: "primary", onclick: send }, "送出"));
}
/** Where the card's last note among `writes` stands, in the words the topic page's lines use. */
function sentLine(tools, writes) {
    const { subject, ref } = tools;
    const write = latestSent(writes, subject.topic, ref, Date.now());
    if (write === null)
        return null;
    return h("div", { class: BAD_WRITES.includes(write.state) ? "wr bad" : "wr" }, h("span", { class: "pill" }, WRITE_LABEL[write.state] ?? write.state), ` ${SENT_WORDS[sentAs(write.text, ref) ?? "note"]}`, write.error === null ? null : h("span", { class: "note" }, write.error));
}
function toolButton(tools, panel, icon, label) {
    const openKey = `${panel}:${tools.key}`;
    const open = tools.page.open.has(openKey);
    const toggle = () => tools.actions.toggle(openKey);
    return h("button", {
        class: "tool",
        "aria-label": label,
        title: label,
        "aria-expanded": String(open),
        onclick: toggle,
        onkeydown: onEscape(() => {
            if (open)
                toggle();
        }),
    }, icon);
}
/**
 * The tools of the card `subject` names: ☰, ✎ when `note`, and whichever of
 * their panels is open; nothing for a card with no topic.
 */
export function cardTools(page, view, actions, subject, note) {
    const { topic } = subject;
    if (topic === null)
        return { buttons: null, panel: null };
    const key = `${subject.kind}:${topic}:${subject.ids.join("/")}`;
    const menu = page.open.has(`menu:${key}`);
    const noting = note && page.open.has(`note:${key}`);
    const writes = (page.view?.writes ?? []).filter((write) => write.kind === "message" && write.topic === topic);
    // Named only when something reads the name: most cards on a big board have no panel and no note.
    const mine = { ...subject, topic };
    const named = menu || noting || writes.length > 0;
    const ref = named ? cardRef(mine, view.topics[topic]?.name ?? topic) : "";
    const tools = { page, view, actions, subject: mine, key, ref };
    return {
        buttons: h("span", { class: "card-tools" }, toolButton(tools, "menu", "☰", "這張卡的選單"), note ? toolButton(tools, "note", "✎", `寫給 ${agentName()}`) : null),
        panel: [
            menu ? menuPanel(tools) : null,
            noting ? notePanel(tools) : null,
            writes.length > 0 ? sentLine(tools, writes) : null,
        ],
    };
}
