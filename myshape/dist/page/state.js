/** The queues in display order. Kept here because page scripts cannot load modules outside dist/page. */
export const QUEUES = ["high", "normal", "later"];
export const QUEUE_LABEL = { high: "高", normal: "一般", later: "暫緩" };
export const LIGHT_LABEL = {
    decide: "待你決定",
    stuck: "卡住",
    working: "進行中",
    done: "完成",
    unknown: "未知",
};
export const WRITE_LABEL = {
    waiting: "等 aggregator 接上",
    sending: "送出中",
    retrying: "重試中",
    delivered: "已送達",
    handled_elsewhere: "已由別處處理",
    failed: "失敗",
    undelivered: "未送達",
    unknown: "結果不明",
    ignored: "已忽略",
    expired: "過期沒送",
};
export const BAD_WRITES = ["failed", "undelivered", "unknown"];
let label = "aggregator";
/** Remembers the name the board gave the agent side; called with every view. */
export function setAgentLabel(value) {
    label = value;
}
/** The name the page uses for the agent on the other side. */
export function agentName() {
    return label;
}
/** Whether the page was opened by one of the PC's own names. */
export function onThePc() {
    return location.hostname === "127.0.0.1" || location.hostname === "localhost";
}
/** Whether the board answers the API route `route` to this page. */
export function answersHere(view, route) {
    return onThePc() || !view.pc_only.includes(route);
}
export function currentTopic() {
    const match = /^#\/topic\/(.+)$/.exec(location.hash);
    return match === null ? null : decodeURIComponent(match[1]);
}
