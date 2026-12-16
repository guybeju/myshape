// The 佇列 tab: only the three queues 高, 一般 and 暫緩, as lanes side by side.
// The page scrolls as a whole; no lane scrolls on its own. On a narrow screen
// the lanes stack and the segment buttons choose the one board.css shows. The
// cards are listed in the order chosen on the 待辦 tab (sort.ts). Scheduled
// topics and those another recurring job runs stay in 暫緩 but are listed on
// the 排程 tab; 暫緩 says how many.
import type { CardOrder } from "#board/hashtags.js";
import type { Queue } from "#board/topics.js";
import type { AgentView } from "#board/view.js";
import { h } from "./dom.js";
import type { Child } from "./dom.js";
import { linked } from "./links.js";
import { cardTools } from "./card-menu.js";
import { liveTodos, needsCaptain } from "./parts.js";
import { BAD_WRITES, LIGHT_LABEL, QUEUES, QUEUE_LABEL } from "./state.js";
import type { Actions, Page, View } from "./state.js";
import { dropHint } from "./drop.js";
import { isShown } from "./filter.js";
import { ORDER_LABEL, cardOrder, sortCards } from "./sort.js";
import { topicChips } from "./tags.js";
import { listedMarked, listedSeries, timedTopics } from "./schedules.js";

/** The topics the captain's filter shows, with what each matched; null when nothing is filtered. */
export type Shown = Map<string, string[]> | null;

function lightCounts(agents: AgentView[]): Child {
  return Object.keys(LIGHT_LABEL)
    .map((name) => ({ name, count: agents.filter((agent) => agent.light === name).length }))
    .filter((entry) => entry.count > 0)
    .map((entry) =>
      h("span", {}, h("span", { class: `dot l-${entry.name}` }), String(entry.count)),
    );
}

/** Which fields a keyword matched in, under a topic's card. */
function matchedFields(shown: Shown, id: string): Child {
  const fields = shown?.get(id);
  return fields === undefined || fields.length === 0
    ? null
    : h("div", { class: "note matched" }, `符合：${fields.join("、")}`);
}

/** The topic's goal under its name, cut to two lines by board.css and whole on hover; none when empty. */
function subtitle(goal: string): Child {
  return goal.trim() === "" ? null : h("div", { class: "goal sub", title: goal }, linked(goal));
}

function topicMeta(view: View, id: string, proposed: boolean): Child {
  const agents = view.agents.filter((agent) => agent.topic === id);
  const deciding = view.holds.filter((hold) => hold.topic === id && hold.live).length;
  const doing = liveTodos(view, id).filter(needsCaptain).length;
  const waiting = view.queued.filter((item) => item.topic === id).length;
  const unsent = view.writes.filter(
    (write) => write.topic === id && BAD_WRITES.includes(write.state),
  ).length;
  return h(
    "div",
    { class: "meta" },
    h("span", {}, `${agents.length} 個 agent`),
    lightCounts(agents),
    waiting > 0 ? h("span", {}, `排隊 ${waiting}`) : null,
    doing > 0 ? h("span", { class: "pill red" }, `要你動手 ${doing}`) : null,
    deciding > 0 ? h("span", { class: "pill red" }, `待你決定 ${deciding}`) : null,
    proposed ? h("span", { class: "pill warn" }, "提議關閉") : null,
    unsent > 0 ? h("span", { class: "pill red" }, `沒送到 ${unsent}`) : null,
  );
}

/** A topic's card in a lane: its name, its goal as the subtitle, its counts and hashtags. */
export function topicCard(
  page: Page,
  view: View,
  actions: Actions,
  id: string,
  shown: Shown,
): Child {
  const topic = view.topics[id];
  if (topic === undefined) return null;
  const tools = cardTools(
    page,
    view,
    actions,
    { kind: "議題", title: null, topic: id, ids: [] },
    true,
  );
  return h(
    "div",
    { class: "card topic", draggable: "true", "data-topic": id, "data-key": `topic:${id}` },
    // Shown on a touch screen only: a long press on it drags the card (board.ts, touch.ts).
    h("span", { class: "handle", role: "img", "aria-label": "按住拖曳" }, "⠿"),
    tools.buttons,
    h("button", { class: "link name", onclick: () => actions.open(id) }, topic.name),
    subtitle(topic.goal),
    topicMeta(view, id, topic.close_reason !== null),
    topicChips(view, id),
    matchedFields(shown, id),
    tools.panel,
  );
}

/**
 * The topics a queue's lane lists: those the filter shows, without the ones
 * a schedule or another recurring job runs, which stay in 暫緩 but are
 * listed on the 排程 tab and cannot be dragged.
 */
export function queueTopics(view: View, queue: Queue, shown: Shown): string[] {
  const timed = timedTopics(view);
  return view.queues[queue].filter((id) => isShown(shown, id) && !timed.has(id));
}

/**
 * Under 暫緩's heading: how many topics the 排程 tab lists instead, scheduled
 * or run by another recurring job; nothing for none.
 */
function scheduledNote(view: View, actions: Actions, shown: Shown): Child {
  const scheduled = listedSeries(view.schedules, view.topics, shown).length;
  const marked = listedMarked(view, shown).length;
  const count = scheduled + marked;
  if (count === 0) return null;
  const which = marked === 0 ? "有排程的" : "有排程或由別的週期工作跑的";
  return h(
    "p",
    { class: "note sched-note" },
    `另有 ${count} 個${which}議題，列在`,
    h("button", { class: "link", onclick: () => actions.setTab("schedules") }, "「排程」分頁"),
  );
}

/**
 * A queue's box, its cards in `order`. `data-filtered` says whether a filter
 * is on and `data-by-time` whether the cards are listed by creation time,
 * which the drop reads.
 */
function queueBox(page: Page, view: View, actions: Actions, queue: Queue, shown: Shown): Child {
  const order = cardOrder(page, view.hashtags.views);
  const createdAt = (id: string): string | undefined => view.topics[id]?.created_at;
  const listed = sortCards(queueTopics(view, queue, shown), order, createdAt);
  const unlisted = view.queues[queue].length - listed.length;
  const byTime = order !== "priority";
  return h(
    "div",
    {
      class: "queue",
      "data-queue": queue,
      "data-filtered": String(shown !== null),
      "data-by-time": String(byTime),
    },
    h("h3", {}, queue === "later" ? `${QUEUE_LABEL.later}（不自動開工）` : QUEUE_LABEL[queue]),
    queue === "later" ? scheduledNote(view, actions, shown) : null,
    h(
      "div",
      { class: "list" },
      listed.map((id) => topicCard(page, view, actions, id, shown)),
      h("div", { class: "empty" }, dropHint(listed.length, unlisted, shown !== null, byTime)),
    ),
  );
}

/** On a narrow screen, the buttons that choose the one lane the 佇列 tab shows, each with its count. */
function segmentButtons(page: Page, actions: Actions, counts: Record<Queue, number>): Child {
  return h(
    "div",
    { class: "segs" },
    QUEUES.map((segment) =>
      h(
        "button",
        {
          class: segment === page.segment ? "on" : "",
          "data-segment": segment,
          onclick: () => actions.setSegment(segment),
        },
        QUEUE_LABEL[segment],
        h("span", { class: "count" }, String(counts[segment])),
      ),
    ),
  );
}

/** Says the lanes are listed by creation time, which the 待辦 tab chose; nothing when by priority. */
function orderNote(order: CardOrder): Child {
  return order === "priority"
    ? null
    : h(
        "p",
        { class: "note order-note" },
        `排列：${ORDER_LABEL[order]}（只改顯示的順序，在「待辦」分頁換回照優先順序）`,
      );
}

/** 佇列: what is in each queue, side by side. */
export function queuePart(page: Page, view: View, actions: Actions, shown: Shown): Child {
  const order = cardOrder(page, view.hashtags.views);
  const counts: Record<Queue, number> = {
    high: queueTopics(view, "high", shown).length,
    normal: queueTopics(view, "normal", shown).length,
    later: queueTopics(view, "later", shown).length,
  };
  return [
    h("h2", {}, "優先順序"),
    segmentButtons(page, actions, counts),
    orderNote(order),
    h(
      "div",
      { class: "lanes", "data-segment": page.segment },
      QUEUES.map((queue) =>
        h(
          "div",
          { class: "lane", "data-lane": queue },
          queueBox(page, view, actions, queue, shown),
        ),
      ),
    ),
  ];
}
