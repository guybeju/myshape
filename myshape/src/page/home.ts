// The home page in four parts, 待辦, 佇列, 動態 and 更多: tabs above the page
// on a wide screen and at the bottom of a narrow one. Every part is drawn and
// board.css shows the one the tab calls for.
import type { CardOrder } from "#board/hashtags.js";
import type { AgentView, SummaryView } from "#board/view.js";
import { h, hold as holdChildren } from "./dom.js";
import type { Child } from "./dom.js";
import {
  agentRow,
  closedFold,
  closedTodoEntries,
  fileMenu,
  holdCard,
  todoCard,
  queuedRow,
  questionRow,
  summaryRow,
  topicLink,
  topicName,
  untaggedQueued,
} from "./parts.js";
import { QUEUES, QUEUE_LABEL } from "./state.js";
import type { Actions, Page, View } from "./state.js";
import { TABS, isShown, resolveFilter, shownTopics } from "./filter.js";
import type { Tab } from "./filter.js";
import { ORDER_LABEL } from "./sort.js";
import { FILTER_PANEL, filterPanel, hashtagBar, mergeTagNote, owedLine } from "./tags.js";
import { scheduleBar } from "./schedule-parts.js";
import { lifecycleSettings, queueCards, undelivered, waitingCount } from "./cards.js";
import { queuePart, queueTopics } from "./queues.js";
import type { Shown } from "./queues.js";
import { usagePanel } from "./usage.js";
import { waitLists } from "./wait.js";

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
  return h(
    "div",
    { class: "row", "data-key": `row:${agent.home}/${agent.task}` },
    h(
      "span",
      { class: "grow" },
      h("b", {}, agent.task),
      " ",
      h("span", { class: "note" }, UNSORTED_REASON[agent.unsorted_reason ?? ""] ?? ""),
    ),
    h("span", { class: "pill" }, agent.home),
    fileMenu(view, actions, agent, "歸併到…"),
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
 * Work, decisions, and questions that still need a topic, and below them,
 * folded, finished work that never got one: it waits for nothing.
 */
function unsorted(page: Page, view: View, actions: Actions): Child {
  const { open, finished } = untaggedAgents(view);
  return section(
    "未分類",
    open.map((agent) => unsortedRow(view, actions, agent)),
    summariesOf(view, open).map((summary) => summaryRow(view, actions, summary, false)),
    view.holds
      .filter((hold) => hold.topic === null && !hold.live)
      .map((hold) => holdCard(page, view, actions, hold, false)),
    view.questions
      .filter((question) => question.topic === null)
      .map((question) => questionRow(view, actions, question, false)),
    untaggedList(view),
    finishedList(view, actions, finished),
  );
}

/** Finished work with no topic, folded: kept so its history can still be filed under a topic. */
function finishedList(view: View, actions: Actions, agents: AgentView[]): Child {
  if (agents.length === 0) return null;
  return h(
    "details",
    { "data-key": "finished:untagged" },
    h("summary", {}, `已結束、沒標議題 ${agents.length}`),
    agents.map((agent) => unsortedRow(view, actions, agent)),
    summariesOf(view, agents).map((summary) => summaryRow(view, actions, summary, false)),
  );
}

/** Queued work nobody gave a topic, folded: it is there to be noticed, not to crowd the page. */
function untaggedList(view: View): Child {
  const items = untaggedQueued(view);
  if (items.length === 0) return null;
  return h(
    "details",
    { "data-key": "queued:untagged" },
    h("summary", {}, `沒標議題的排隊項目 ${items.length}`),
    items.map(queuedRow),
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

/**
 * 待辦: what waits on the captain, under the buttons that choose the order its
 * cards and the 佇列 tab's lanes are listed in.
 */
export function waitPart(page: Page, view: View, actions: Actions, shown: Shown): Child {
  const lists = waitLists(page, view, (topic) => isShown(shown, topic));
  const { todos } = lists;
  return [
    orderButtons(page, view, actions, lists.order),
    todos.length === 0
      ? null
      : section(
          "要你動手",
          todos.map((todo) => todoCard(page, view, actions, todo, true)),
        ),
    shown === null ? noTopic(view) : null,
    section("等你決定", queueCards(page, view, actions, lists.turns)),
    undelivered(page, actions),
  ];
}

/** 動態: what came back and what is under way. */
export function activityPart(page: Page, view: View, actions: Actions, shown: Shown): Child {
  const active = ["working", "stuck", "unknown", "decide"];
  const mine = <T extends { topic: string | null }>(items: T[]): T[] =>
    items.filter((item) => isShown(shown, item.topic));
  return [
    section(
      "最近的結果",
      mine(view.summaries)
        .slice(0, RECENT_SUMMARIES)
        .map((summary) => summaryRow(view, actions, summary, true)),
    ),
    section(
      "進行中",
      mine(view.agents)
        .filter((agent) => agent.topic !== null && active.includes(agent.light))
        .map((agent) => agentRow(view, actions, agent)),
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
      mine(view.holds)
        .filter((hold) => !hold.live && hold.topic !== null)
        .map((hold) => holdCard(page, view, actions, hold, true)),
    ),
    shown === null ? unsorted(page, view, actions) : null,
  ];
}

/**
 * 更多: the programs waiting for the captain's confirmation first, then 用量
 * (shown here only on a narrow screen) and the settings.
 */
function morePart(page: Page, view: View, actions: Actions, confirms: Child): Child {
  return [
    confirms,
    usagePanel(view.metrics, Date.now()),
    hashtagBar(page, view, actions),
    scheduleBar(page, view, actions),
    lifecycleSettings(page, actions, view),
  ];
}

function waitingPill(view: View): Child {
  const count = waitingCount(view);
  return h("span", { class: count > 0 ? "count red" : "count" }, count);
}

function confirmDot(view: View): Child {
  return view.aggregator.confirm.length > 0
    ? h("span", { class: "dot-new", title: "有程式等你確認" })
    : null;
}

const TAB_LABEL: Record<Tab, string> = {
  wait: "待辦",
  queue: "佇列",
  activity: "動態",
  more: "更多",
};

/**
 * The tabs: above the page on a wide screen and at the bottom of a narrow one.
 * 待辦 always shows its count; 更多 has a dot while a program waits for confirmation.
 */
export function tabBar(page: Page, view: View, actions: Actions): Child {
  const marks: Record<Tab, Child> = {
    wait: waitingPill(view),
    queue: null,
    activity: null,
    more: confirmDot(view),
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

/** What each tab's pane holds; `confirms` are the programs waiting for the captain's confirmation (frame.ts). */
const PANE_PARTS: Record<
  Tab,
  (page: Page, view: View, actions: Actions, shown: Shown, confirms: Child) => Child
> = {
  wait: (page, view, actions, shown) => waitPart(page, view, actions, shown),
  queue: (page, view, actions, shown) => queuePart(page, view, actions, shown),
  activity: (page, view, actions, shown) => activityPart(page, view, actions, shown),
  more: (page, view, actions, _shown, confirms) => morePart(page, view, actions, confirms),
};

/** What a tab's pane holds; `confirms` are the programs waiting for the captain's confirmation (frame.ts). */
export function paneContent(
  page: Page,
  view: View,
  actions: Actions,
  tab: Tab,
  confirms: Child,
  shown: Shown = shownOf(page, view),
): Child {
  return PANE_PARTS[tab](page, view, actions, shown, confirms);
}

/**
 * The four tabs' panes. Only the shown tab's pane is built: a hidden one keeps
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

/** The home page; `confirms` are the programs waiting for the captain's confirmation (frame.ts). */
export function home(page: Page, view: View, actions: Actions, confirms: Child): Child {
  const shown = shownOf(page, view);
  return [
    page.open.has(FILTER_PANEL) ? filterPanel(page, view, actions) : null,
    h(
      "div",
      { class: "home", "data-tab": page.tab },
      tabBar(page, view, actions),
      owedLine(view, actions, shown),
      panes(page.tab, (tab) => paneContent(page, view, actions, tab, confirms, shown)),
    ),
  ];
}
