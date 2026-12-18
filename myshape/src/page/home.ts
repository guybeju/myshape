// The home page in five parts, 待辦, 佇列, 排程, 動態 and 更多: tabs above the
// page on a wide screen and at the bottom of a narrow one. Every part is drawn
// and board.css shows the one the tab calls for. 用量 is in the header, which
// every tab shows (frame.ts).
import type { CardOrder } from "#board/hashtags.js";
import type { AgentView, HoldView, QueuedView, SummaryView } from "#board/view.js";
import { h, hold as holdChildren } from "./dom.js";
import type { Child } from "./dom.js";
import { linked } from "./links.js";
import {
  agentRow,
  closedFold,
  closedTodoEntries,
  fileMenu,
  noTopicPill,
  holdCard,
  queuedRow,
  questionRow,
  summaryRow,
  topicLink,
  untaggedQueued,
} from "./parts.js";
import { topicName } from "./fields.js";
import { QUEUES, QUEUE_LABEL } from "./state.js";
import type { Actions, Page, View } from "./state.js";
import { TABS, isShown, resolveFilter, shownTopics } from "./filter.js";
import type { Tab } from "./filter.js";
import { ORDER_LABEL } from "./sort.js";
import { FILTER_PANEL, filterPanel, hashtagBar, mergeTagNote, owedLine } from "./tags.js";
import { schedulesPart } from "./schedule-parts.js";
import { enableOwed } from "./schedules.js";
import {
  lifecycleSettings,
  snoozedCard,
  undelivered,
  waitCards,
  waitTodo,
  waitingCount,
} from "./cards.js";
import { machinesPart, machinesTabDot } from "./machines.js";
import { queuePart, queueTopics } from "./queues.js";
import type { Shown } from "./queues.js";
import { snoozedAt } from "./snooze.js";
import { laterHolds, waitLists } from "./wait.js";
import type { SnoozedCard } from "./wait.js";

function shownOf(page: Page, view: View): Shown {
  return shownTopics(view, resolveFilter(page.filter, view.hashtags.hashtags));
}

const RECENT_SUMMARIES = 12;

function section(title: string, ...children: Child[]): Child {
  const content = children
    .flat(4)
    .filter((child) => child !== null && child !== undefined && child !== false);
  return h(
    "section",
    {},
    h("h2", {}, title),
    content.length > 0 ? content : h("p", { class: "note" }, "目前沒有。"),
  );
}

const UNSORTED_REASON: Record<string, string> = {
  "no-tag": "沒有標記",
  "unknown-topic": "標記的議題不存在",
};

/** A menu that starts merging `from` into the chosen topic. */
export function mergeMenu(view: View, actions: Actions, from: string, key: string): Child {
  const choose = (event: Event): void => {
    const into = (event.target as HTMLSelectElement).value;
    if (into !== "") actions.ask(key, "topics/merge", { from, into });
  };
  return h(
    "select",
    { class: "auto", onchange: choose },
    h("option", { value: "" }, "併入其他議題…"),
    QUEUES.flatMap((queue) => view.queues[queue])
      .filter((id) => id !== from)
      .map((id) => h("option", { value: id }, topicName(view, id))),
  );
}

export function mergeConfirm(page: Page, view: View, actions: Actions, key: string): Child {
  const pending = page.pending.get(key);
  if (pending === undefined) return null;
  const from = topicName(view, String(pending.body["from"]));
  const into = topicName(view, String(pending.body["into"]));
  return h(
    "div",
    { class: "confirm" },
    `併入之後不能拆開，「${from}」的 agent 與更新都會顯示在「${into}」底下。`,
    mergeTagNote(view, String(pending.body["from"]), String(pending.body["into"])),
    h(
      "div",
      { class: "btns" },
      h("button", { class: "danger", onclick: () => actions.confirm(key) }, `併入「${into}」`),
      h("button", { onclick: () => actions.cancel(key) }, "取消"),
    ),
  );
}

function unsortedRow(view: View, actions: Actions, agent: AgentView): Child {
  const reason = agent.unsorted_reason === null ? null : UNSORTED_REASON[agent.unsorted_reason];
  return h(
    "div",
    { class: "row", "data-key": `row:${agent.home}/${agent.task}` },
    h(
      "span",
      { class: "grow" },
      h("b", {}, agent.task),
      " ",
      agent.topic_ask === undefined
        ? h("span", { class: "note" }, reason)
        : noTopicPill(agent.topic_ask),
    ),
    h("span", { class: "pill" }, agent.home),
    fileMenu(view, actions, agent, "歸併到…"),
  );
}

/** A queued item with no topic: the item, its topic question if it asks one, and the menu that files it. */
function untaggedQueuedRow(view: View, actions: Actions, item: QueuedView): Child {
  return h(
    "div",
    { class: "row", "data-key": `queued:${item.home}/${item.task}` },
    h("span", { class: "grow" }, queuedRow(item)),
    item.topic_ask === undefined ? null : noTopicPill(item.topic_ask),
    fileMenu(view, actions, item, "歸到…"),
  );
}

/** The agents with no valid topic, split into running and finished. */
function untaggedAgents(view: View): { open: AgentView[]; finished: AgentView[] } {
  const untagged = view.agents.filter((agent) => agent.topic === null);
  return {
    open: untagged.filter((agent) => !agent.finished),
    finished: untagged.filter((agent) => agent.finished),
  };
}

/** The summaries with no topic that belong to one of `agents`. */
function summariesOf(view: View, agents: AgentView[]): SummaryView[] {
  const tasks = new Set(agents.map((agent) => `${agent.home}/${agent.task}`));
  return view.summaries.filter(
    (summary) => summary.topic === null && tasks.has(`${summary.home}/${summary.task}`),
  );
}

/**
 * Work and questions that still need a topic, and below them, folded,
 * finished work that never got one: it waits for nothing. A decision with no
 * topic is on 待辦, in 等你決定 or 之後再決定.
 */
function unsorted(page: Page, view: View, actions: Actions): Child {
  const { open, finished } = untaggedAgents(view);
  return section(
    "未分類",
    open.map((agent) => unsortedRow(view, actions, agent)),
    summariesOf(view, open).map((summary) => summaryRow(page, view, actions, summary, false)),
    view.questions
      .filter((question) => question.topic === null)
      .map((question) => questionRow(view, actions, question, false)),
    untaggedList(view, actions),
    finishedList(page, view, actions, finished),
  );
}

/** Finished work with no topic, folded: kept so its history can still be filed under a topic. */
function finishedList(page: Page, view: View, actions: Actions, agents: AgentView[]): Child {
  if (agents.length === 0) return null;
  return h(
    "details",
    { "data-key": "finished:untagged" },
    h("summary", {}, `已結束、沒標議題 ${agents.length}`),
    agents.map((agent) => unsortedRow(view, actions, agent)),
    summariesOf(view, agents).map((summary) => summaryRow(page, view, actions, summary, false)),
  );
}

/** Queued work nobody gave a topic, folded: it is there to be noticed, not to crowd the page. */
function untaggedList(view: View, actions: Actions): Child {
  const items = untaggedQueued(view);
  if (items.length === 0) return null;
  return h(
    "details",
    { "data-key": "queued:untagged" },
    h("summary", {}, `沒標議題的排隊項目 ${items.length}`),
    items.map((item) => untaggedQueuedRow(view, actions, item)),
  );
}

/** Closed hands-on items that have no topic, folded as on a topic page; shown only when there is one. */
function noTopic(view: View): Child {
  const closed = view.closed_todos.filter((entry) => entry.topic === null);
  if (closed.length === 0) return null;
  return section(
    "沒有議題",
    closedFold("closed-no-topic", closedTodoEntries("closed-no-topic", closed)),
  );
}

/** The three orders the queues' and 待辦's cards can be listed in, and what the chosen one means. */
function orderButtons(page: Page, view: View, actions: Actions, order: CardOrder): Child {
  const saved = view.hashtags.views.find((entry) => entry.id === page.filter.view);
  return h(
    "div",
    { class: "order" },
    h(
      "div",
      { class: "btns" },
      h("span", { class: "note" }, "排列："),
      (Object.keys(ORDER_LABEL) as CardOrder[]).map((entry) =>
        h(
          "button",
          { class: entry === order ? "primary" : "", onclick: () => actions.setOrder(entry) },
          ORDER_LABEL[entry],
        ),
      ),
    ),
    order === "priority"
      ? null
      : h(
          "p",
          { class: "note" },
          "照建立時間排列只改顯示的順序，優先順序、派工與哪些決定在前面都不變；「佇列」分頁的三個佇列也一起換，拖到別的佇列會排在那裡的最後。",
        ),
    saved === undefined ? null : h("p", { class: "note" }, `排列記在視圖「${saved.name}」`),
  );
}

/** The 待辦 tab's own fold key for 之後再決定; the 5-second redraw keeps it open or closed. */
export const LATER_KEY = "later-decisions";

/**
 * 之後再決定: the decisions not yet due, folded at the very bottom of 待辦,
 * each with the card and answer buttons it has once due. Nothing when there are none.
 */
function laterPart(page: Page, view: View, actions: Actions, holds: HoldView[]): Child {
  if (holds.length === 0) return null;
  return h(
    "section",
    { class: "later" },
    h(
      "details",
      { "data-key": LATER_KEY },
      h("summary", {}, h("h2", {}, `之後再決定（${holds.length}）`)),
      h(
        "p",
        { class: "note" },
        "日期到了、或不再等別的事時，就移到上面的「等你決定」，才算進「待辦」的數字；現在就答也可以。",
      ),
      holds.map((hold) => holdCard(page, view, actions, hold, true)),
    ),
  );
}

/** The 待辦 tab's own fold key for 已延後; the 5-second redraw keeps it open or closed. */
export const SNOOZED_KEY = "snoozed-cards";

/**
 * 已延後: the cards the captain put off, folded above 之後再決定, the soonest
 * back first, each with when it comes back and 取消延後. Nothing when there are none.
 */
function snoozedPart(page: Page, view: View, actions: Actions, cards: SnoozedCard[]): Child {
  if (cards.length === 0) return null;
  return h(
    "section",
    { class: "later" },
    h(
      "details",
      { "data-key": SNOOZED_KEY },
      h("summary", {}, h("h2", {}, `已延後（${cards.length}）`)),
      h(
        "p",
        { class: "note" },
        "你延後的卡，時間到了就回到上面原來的位置，才算進「待辦」的數字；提醒照常。現在就答也可以。",
      ),
      cards.map((card) => snoozedCard(page, view, actions, card)),
    ),
  );
}

/**
 * 待辦: what waits on the captain, under the buttons that choose the order its
 * cards and the 佇列 tab's lanes are listed in, and at the bottom, folded, the
 * cards the captain put off and the decisions that come due later.
 */
export function waitPart(page: Page, view: View, actions: Actions, shown: Shown): Child {
  const shows = (topic: string | null): boolean => isShown(shown, topic);
  const lists = waitLists(page, view, shows, snoozedAt(view, Date.now()));
  const { todos } = lists;
  return [
    orderButtons(page, view, actions, lists.order),
    todos.length === 0
      ? null
      : section(
          "要你動手",
          todos.map((todo) => waitTodo(page, view, actions, todo)),
        ),
    shown === null ? noTopic(view) : null,
    section("等你決定", waitCards(page, view, actions, lists.turns)),
    undelivered(page, actions),
    snoozedPart(page, view, actions, lists.snoozed),
    laterPart(page, view, actions, lists.later),
  ];
}

/** Where 排定的 sends the captain for the decisions put off: 待辦's 之後再決定. */
function laterNote(actions: Actions, count: number): Child {
  if (count === 0) return null;
  return h(
    "p",
    { class: "note" },
    `延後的決定 ${count} 個，列在`,
    h("button", { class: "link", onclick: () => actions.setTab("wait") }, "「待辦」分頁"),
    "最下面的「之後再決定」",
  );
}

/** 動態: what came back and what is under way; no decision card, those are all on 待辦. */
export function activityPart(page: Page, view: View, actions: Actions, shown: Shown): Child {
  const active = ["working", "stuck", "unknown", "decide"];
  const mine = <T extends { topic: string | null }>(items: T[]): T[] =>
    items.filter((item) => isShown(shown, item.topic));
  return [
    section(
      "最近的結果",
      mine(view.summaries)
        .slice(0, RECENT_SUMMARIES)
        .map((summary) => summaryRow(page, view, actions, summary, true)),
    ),
    section(
      "進行中",
      mine(view.agents)
        .filter((agent) => agent.topic !== null && active.includes(agent.light))
        .map((agent) => agentRow(page, view, actions, agent)),
    ),
    section(
      "排定的",
      queueTopics(view, "later", shown).map((id) =>
        h(
          "div",
          { class: "row" },
          topicLink(view, id, actions),
          h("span", { class: "note" }, `${QUEUE_LABEL.later}，不自動開工`),
        ),
      ),
      laterNote(actions, laterHolds(view, (topic) => isShown(shown, topic)).length),
    ),
    shown === null ? unsorted(page, view, actions) : null,
  ];
}

/** The archived topics the filter shows, folded; each can be reopened into 一般. */
function archivedBox(view: View, actions: Actions, shown: Shown): Child {
  const archived = Object.entries(view.topics).filter(
    ([id, topic]) => topic.status === "archived" && isShown(shown, id),
  );
  return h(
    "details",
    { "data-key": "archived" },
    h("summary", {}, `已封存 ${archived.length}`),
    archived.map(([id, topic]) =>
      h(
        "div",
        { class: "card" },
        h("button", { class: "link", onclick: () => actions.open(id) }, topic.name),
        h("div", { class: "goal" }, linked(topic.goal)),
        h(
          "div",
          { class: "btns" },
          h("button", { onclick: () => actions.topic("reopen", { id }) }, "重開（放「一般」）"),
        ),
      ),
    ),
  );
}

/**
 * 更多: the settings and 已封存. The programs waiting for the captain's
 * confirmation are not here but below the not-connected note (frame.ts).
 */
function morePart(page: Page, view: View, actions: Actions, shown: Shown): Child {
  return [
    hashtagBar(page, view, actions),
    lifecycleSettings(page, actions, view),
    archivedBox(view, actions, shown),
  ];
}

function waitingPill(view: View): Child {
  const count = waitingCount(view, snoozedAt(view, Date.now()));
  return h("span", { class: count > 0 ? "count red" : "count" }, count);
}

/**
 * The schedules waiting for the captain's 啟用 that the 排程 tab lists with no
 * filter, red like 待辦's; nothing when none waits. An archived topic's is not
 * listed, so it is not counted: the mark points only at cards that have 啟用.
 * Like 待辦's, a filter does not change it: the ones the filter hides are
 * named in 這個篩選之外還有 (tags.ts owedLine), so every one it counts is
 * either a card on the tab or in that line.
 */
function enablePill(view: View): Child {
  const count = enableOwed(view.schedules, view.topics).length;
  return count > 0 ? h("span", { class: "count red", title: "等你按啟用的排程" }, count) : null;
}

const TAB_LABEL: Record<Tab, string> = {
  wait: "待辦",
  queue: "佇列",
  schedules: "排程",
  activity: "動態",
  machines: "機器",
  more: "更多",
};

/**
 * The tabs: above the page on a wide screen and at the bottom of a narrow one.
 * 待辦 always shows its count; 排程 shows how many schedules wait for 啟用,
 * only while one does; 機器 shows a dot while a machine is unreachable.
 */
export function tabBar(page: Page, view: View, actions: Actions): Child {
  const marks: Record<Tab, Child> = {
    wait: waitingPill(view),
    queue: null,
    schedules: enablePill(view),
    activity: null,
    machines: machinesTabDot(view)
      ? h("span", { class: "dot l-decide", title: "有機器問不到" })
      : null,
    more: null,
  };
  return h(
    "nav",
    { class: "tabs" },
    TABS.map((tab) =>
      h(
        "button",
        {
          class: tab === page.tab ? "on" : "",
          "data-tab": tab,
          onclick: () => actions.setTab(tab),
        },
        TAB_LABEL[tab],
        marks[tab],
      ),
    ),
  );
}

/** What each tab's pane holds. */
const PANE_PARTS: Record<Tab, (page: Page, view: View, actions: Actions, shown: Shown) => Child> = {
  wait: waitPart,
  queue: queuePart,
  schedules: schedulesPart,
  activity: (page, view, actions, shown) => activityPart(page, view, actions, shown),
  machines: (_page, view, actions) => machinesPart(view, actions),
  more: morePart,
};

/** What a tab's pane holds. */
export function paneContent(
  page: Page,
  view: View,
  actions: Actions,
  tab: Tab,
  shown: Shown = shownOf(page, view),
): Child {
  return PANE_PARTS[tab](page, view, actions, shown);
}

/**
 * The home page's tab panes. Only the shown tab's pane is built: a hidden one keeps
 * what the page has (board.ts brings it up to date right after the redraw),
 * and is built only when the page has none.
 */
export function panes(shownTab: Tab, content: (tab: Tab) => Child): Child {
  return TABS.map((tab) => {
    const props = { class: "pane", "data-pane": tab };
    return tab === shownTab
      ? h("div", props, content(tab))
      : holdChildren(h("div", props), () => content(tab));
  });
}

/** The home page, below the banners and notes frame.ts draws. */
export function home(page: Page, view: View, actions: Actions): Child {
  const shown = shownOf(page, view);
  return [
    page.open.has(FILTER_PANEL) ? filterPanel(page, view, actions) : null,
    h(
      "div",
      { class: "home", "data-tab": page.tab },
      tabBar(page, view, actions),
      owedLine(view, actions, shown),
      panes(page.tab, (tab) => paneContent(page, view, actions, tab, shown)),
    ),
  ];
}
