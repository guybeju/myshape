import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CardOrder } from "#board/hashtags.js";
import type { Child } from "./dom.js";
import { byClass, elements, stubDocument, textOf } from "./fake-dom.test-helper.js";
import type { FakeElement } from "./fake-dom.test-helper.js";
import { activityPart, mergeConfirm, mergeMenu, panes, tabBar, waitPart } from "./home.js";
import { h, morph } from "./dom.js";
import { TABS } from "./filter.js";
import type { Tab } from "./filter.js";
import { FakeElement as Root } from "./fake-dom.test-helper.js";
import type { Actions, Page, View } from "./state.js";

/** A board with nothing waiting on the captain, and the saved view `w`. */
function board(): View {
  return {
    topics: {},
    queues: { high: [], normal: [], later: [] },
    agents: [],
    holds: [],
    todos: [],
    closed_todos: [],
    turns: [],
    idle: [],
    stalls: [],
    queued: [],
    writes: [],
    aggregator: { confirm: [] },
    hashtags: { views: [{ id: "w", name: "工作", order: "newest" }], topics: {}, hashtags: [] },
  } as unknown as View;
}

function page(order: CardOrder, view: string | null = null): Page {
  return {
    order,
    tab: "queue",
    filter: { view },
    pending: new Map(),
    drafts: new Map(),
    open: new Set(),
    view: board(),
  } as unknown as Page;
}

const attr = (element: FakeElement | undefined, name: string): string | null =>
  element?.getAttribute(name) ?? null;

describe("the home page's tabs", () => {
  beforeEach(stubDocument);
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("are 待辦, 佇列, 動態 and 更多, in that order, with 佇列 a tab like the others", () => {
    const buttons = elements(tabBar(page("priority"), board(), {} as Actions)).filter(
      (element) => element.tagName === "button",
    );
    expect(buttons.map((button) => [attr(button, "data-tab"), textOf(button)])).toEqual([
      ["wait", "待辦0"],
      ["queue", "佇列"],
      ["activity", "動態"],
      ["more", "更多"],
    ]);
    expect(buttons.map((button) => button.className)).toEqual(["", "on", "", ""]);
  });

  it("mark 待辦's count red while something waits, and 更多 with a dot while a program waits for confirmation", () => {
    const marks = (view: View): [string, string][] =>
      elements(tabBar(page("priority"), view, {} as Actions))
        .filter((element) => ["count", "count red", "dot-new"].includes(element.className))
        .map((element) => [element.className, textOf(element)]);
    expect(marks(board())).toEqual([["count", "0"]]);
    const waiting = {
      ...board(),
      todos: [{ state: "open" }],
      aggregator: { confirm: [{}] },
    } as unknown as View;
    expect(marks(waiting)).toEqual([
      ["count red", "1"],
      ["dot-new", ""],
    ]);
  });

  it("show the tab a button names", () => {
    const setTab = vi.fn();
    const bar = tabBar(page("priority"), board(), { setTab } as unknown as Actions);
    const buttons = elements(bar).filter((element) => element.tagName === "button");
    buttons[0]?.click();
    expect(setTab).toHaveBeenCalledWith("wait");
    buttons[1]?.click();
    expect(setTab).toHaveBeenLastCalledWith("queue");
  });
});

describe("the 待辦 tab", () => {
  beforeEach(stubDocument);
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const top = (part: Child): FakeElement => (part as unknown as FakeElement[])[0] as FakeElement;

  it("starts with the order buttons, the chosen one marked", () => {
    const order = top(waitPart(page("oldest"), board(), {} as Actions, null));
    expect(order.className).toBe("order");
    const buttons = elements(order).filter((element) => element.tagName === "button");
    expect(buttons.map((button) => [textOf(button), button.className])).toEqual([
      ["照優先順序", ""],
      ["新的在上", ""],
      ["舊的在上", "primary"],
    ]);
  });

  it("says by creation time that the 佇列 tab's lanes change with it, and nothing more by priority", () => {
    const byPriority = top(waitPart(page("priority"), board(), {} as Actions, null));
    expect(byClass(byPriority, "note").map(textOf)).toEqual(["排列："]);
    const byTime = top(waitPart(page("newest"), board(), {} as Actions, null));
    expect(byClass(byTime, "note").map(textOf)).toEqual([
      "排列：",
      "照建立時間排列只改顯示的順序，優先順序、派工與哪些決定在前面都不變；「佇列」分頁的三個佇列也一起換，拖到別的佇列會排在那裡的最後。",
    ]);
  });

  it("names the saved view the order is kept in, and shows that view's order", () => {
    const order = top(waitPart(page("priority", "w"), board(), {} as Actions, null));
    expect(byClass(order, "note").map(textOf).at(-1)).toBe("排列記在視圖「工作」");
    const marked = elements(order).filter((element) => element.className === "primary");
    expect(marked.map(textOf)).toEqual(["新的在上"]);
  });

  const titles = (part: Child): string[] =>
    elements(part)
      .filter((element) => element.tagName === "section")
      .map((section) => textOf(section.childNodes[0]!));

  it("shows 要你動手 only while there is a hands-on item, each card naming its topic", () => {
    expect(titles(waitPart(page("priority"), board(), {} as Actions, null))).toEqual(["等你決定"]);
    const view = {
      ...board(),
      topics: { login: { name: "Login", goal: "g", status: "confirmed" } },
      todos: [
        {
          task: "k1",
          title: "登入 VPN",
          topic: "login",
          what: "登入",
          guidance: "",
          commands: [],
          state: "open",
          reason: null,
          created_at: "T",
        },
      ],
    } as unknown as View;
    const part = waitPart(page("priority"), view, {} as Actions, null);
    expect(titles(part)).toEqual(["要你動手", "等你決定"]);
    const [card] = byClass(part, "card", "todo");
    expect(textOf(card!)).toContain("Login");
  });

  it("folds the closed items with no topic under 沒有議題, but not under a filter", () => {
    const view = {
      ...board(),
      closed_todos: [
        {
          item: "k9",
          topic: null,
          ts: 1_800_000_000,
          text: "沒有議題的動手已關",
          outcome: "done",
          records: [],
        },
        {
          item: "k8",
          topic: "login",
          ts: 1_800_000_000,
          text: "有議題的",
          outcome: "done",
          records: [],
        },
        {
          item: "k7",
          topic: "login",
          ts: 1_800_000_000,
          text: "有議題的另一個",
          outcome: "done",
          records: [],
        },
      ],
    } as unknown as View;
    const all = waitPart(page("priority"), view, {} as Actions, null);
    expect(titles(all)).toEqual(["沒有議題", "等你決定"]);
    expect(
      elements(all)
        .find((element) => element.tagName === "summary")
        ?.childNodes.map(textOf),
    ).toEqual(["已關 1"]);
    expect(titles(waitPart(page("priority"), board(), {} as Actions, null))).toEqual(["等你決定"]);
    expect(titles(waitPart(page("priority"), view, {} as Actions, new Map()))).toEqual([
      "等你決定",
    ]);
  });

  it("sets the order a button names", () => {
    const setOrder = vi.fn();
    const order = top(
      waitPart(page("priority"), board(), { setOrder } as unknown as Actions, null),
    );
    const buttons = elements(order).filter((element) => element.tagName === "button");
    buttons.find((button) => textOf(button) === "舊的在上")?.click();
    expect(setOrder).toHaveBeenCalledWith("oldest");
    buttons.find((button) => textOf(button) === "新的在上")?.click();
    expect(setOrder).toHaveBeenLastCalledWith("newest");
  });
});

/** A board with a topic in 暫緩, another scheduled there, and work in every light. */
function busy(): View {
  const agent = (task: string, light: string, topic: string | null): unknown => ({
    task,
    light,
    topic,
    home: "main",
    state: "s",
    detail: "d",
    unstarted: false,
    stale: false,
    updated_at: null,
  });
  return {
    ...board(),
    topics: {
      parked: { name: "Parked", goal: "g", status: "confirmed" },
      weekly: { name: "Weekly", goal: "g", status: "confirmed" },
      web: { name: "Web", goal: "g", status: "confirmed" },
    },
    queues: { high: ["web"], normal: [], later: ["parked", "weekly"] },
    schedules: { series: [{ topic: "weekly" }] },
    summaries: Array.from({ length: 14 }, (_, at) => ({
      kind: "ready",
      ts: 1_800_000_000 + at,
      topic: "web",
      home: "main",
      task: `s${at}`,
      text: `摘要 ${at}`,
      pr: null,
    })),
    agents: [
      agent("a-work", "working", "web"),
      agent("a-stuck", "stuck", "web"),
      agent("a-unknown", "unknown", "web"),
      agent("a-decide", "decide", "web"),
      agent("a-done", "done", "web"),
      agent("a-loose", "working", null),
    ],
    questions: [],
    holds: [
      hold("h-later", "延後的決定", "web", false),
      hold("h-live", "現在的決定", "web", true),
      hold("h-loose", "沒有議題的延後", null, false),
    ],
  } as unknown as View;
}

function hold(task: string, title: string, topic: string | null, live: boolean): unknown {
  return {
    home: "main",
    task,
    title,
    question: "?",
    options: [],
    on_answer: { action: "release" },
    on_answer_recorded: true,
    live,
    deferred_reason: live ? null : "等下週",
    note: null,
    bucket: live ? "live" : "deferred",
    blockers: [],
    topic,
    stale: false,
    hold_set: null,
  };
}

describe("the 動態 tab", () => {
  beforeEach(stubDocument);
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const sections = (part: Child): [string, string][] =>
    elements(part)
      .filter((element) => element.tagName === "section")
      .map((section) => [textOf(section.childNodes[0]!), textOf(section)]);

  it("lists the last results, the work under way, 暫緩's unscheduled topics, and 未分類", () => {
    const shown = sections(activityPart(page("priority"), busy(), {} as Actions, null));
    expect(shown.map(([title]) => title)).toEqual(["最近的結果", "進行中", "排定的", "未分類"]);
    const [results, active, planned] = shown.map(([, text]) => text);
    expect(results).toContain("摘要 0");
    expect(results).toContain("Web");
    expect(results).toContain("摘要 11");
    expect(results).not.toContain("摘要 12");
    for (const task of ["a-work", "a-stuck", "a-unknown", "a-decide"])
      expect(active).toContain(task);
    expect(active).not.toContain("a-done");
    expect(active).not.toContain("a-loose");
    expect(planned).toContain("Parked暫緩，不自動開工");
    expect(planned).toContain("延後的決定");
    expect(planned).toContain("Web");
    expect(planned).not.toContain("現在的決定");
    expect(planned).not.toContain("沒有議題的延後");
  });

  it("says 目前沒有 for a section with nothing, and leaves 未分類 out under a filter", () => {
    const shown = sections(
      activityPart(page("priority"), busy(), {} as Actions, new Map([["parked", []]])),
    );
    expect(shown).toEqual([
      ["最近的結果", "最近的結果目前沒有。"],
      ["進行中", "進行中目前沒有。"],
      ["排定的", "排定的Parked暫緩，不自動開工"],
    ]);
  });

  it("lists under 未分類 the open work, decisions put off and questions with no topic, and folds the finished", () => {
    const view = busy() as unknown as Record<string, unknown>;
    const agent = (task: string, finished: boolean, reason: string): unknown => ({
      task,
      light: "working",
      topic: null,
      home: "main",
      state: "s",
      detail: "d",
      unstarted: false,
      stale: false,
      updated_at: null,
      finished,
      unsorted_reason: reason,
    });
    const summary = (task: string, topic: string | null, text: string): unknown => ({
      kind: "ready",
      ts: 1_800_000_000,
      topic,
      home: "main",
      task,
      text,
      pr: null,
    });
    view["agents"] = [agent("j-open", false, "no-tag"), agent("j-done", true, "unknown-topic")];
    view["summaries"] = [
      summary("j-open", null, "開著的摘要"),
      summary("j-done", null, "結束的摘要"),
      summary("j-other", null, "別人的摘要"),
      summary("j-open", "web", "有議題的摘要"),
    ];
    view["holds"] = [
      hold("h-loose", "沒有議題的延後", null, false),
      hold("h-live", "沒有議題的現在", null, true),
      hold("h-later", "延後的決定", "web", false),
    ];
    view["questions"] = [
      { home: "main", task: "q1", key: "q1", summary: "孤兒提問", topic: null },
      { home: "main", task: "q2", key: "q2", summary: "Web 提問", topic: "web" },
    ];
    const part = activityPart(page("priority"), view as unknown as View, {} as Actions, null);
    const unsorted = elements(part)
      .filter((element) => element.tagName === "section")
      .at(-1)!;
    const folded = elements(unsorted).find(
      (element) => attr(element, "data-key") === "finished:untagged",
    )!;
    const open = textOf(unsorted).replace(textOf(folded), "");
    for (const text of ["j-open", "沒有標記", "開著的摘要", "沒有議題的延後", "孤兒提問"])
      expect(open).toContain(text);
    for (const text of [
      "j-done",
      "結束的摘要",
      "別人的摘要",
      "有議題的摘要",
      "沒有議題的現在",
      "延後的決定",
      "Web 提問",
    ])
      expect(open).not.toContain(text);
    expect(textOf(folded)).toContain("已結束、沒標議題 1");
    expect(textOf(folded)).toContain("標記的議題不存在");
    expect(textOf(folded)).toContain("結束的摘要");
    expect(byClass(unsorted, "pill").filter((pill) => textOf(pill) === "未分類")).toEqual([]);
  });

  it("says 目前沒有 under 未分類 when nothing lacks a topic", () => {
    const quiet = { ...busy(), agents: [], holds: [] } as unknown as View;
    const shown = sections(activityPart(page("priority"), quiet, {} as Actions, null));
    expect(shown.at(-1)).toEqual(["未分類", "未分類目前沒有。"]);
  });
});

describe("merging a topic into another", () => {
  beforeEach(stubDocument);
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const topics = (): View =>
    ({
      ...board(),
      topics: {
        a: { name: "甲" },
        b: { name: "乙" },
        c: { name: "丙" },
      },
      queues: { high: ["b"], normal: ["a"], later: ["c"] },
    }) as unknown as View;

  it("offers every other topic in queue order, and asks to merge into the one chosen", () => {
    const ask = vi.fn();
    const menu = mergeMenu(
      topics(),
      { ask } as unknown as Actions,
      "a",
      "merge:a",
    ) as unknown as FakeElement;
    expect(menu.childNodes.map(textOf)).toEqual(["併入其他議題…", "乙", "丙"]);
    menu.listeners.get("change")?.({ target: { value: "" } });
    expect(ask).not.toHaveBeenCalled();
    menu.listeners.get("change")?.({ target: { value: "c" } });
    expect(ask).toHaveBeenCalledWith("merge:a", "topics/merge", { from: "a", into: "c" });
  });

  it("asks to confirm a merge it is waiting on, naming both topics, and nothing otherwise", () => {
    const view = topics();
    const idle = { ...page("priority") } as Page;
    expect(mergeConfirm(idle, view, {} as Actions, "merge:a")).toBeNull();
    const confirm = vi.fn();
    const cancel = vi.fn();
    const waiting = {
      ...idle,
      pending: new Map([["merge:a", { body: { from: "a", into: "b" } }]]),
    } as unknown as Page;
    view.hashtags = { ...view.hashtags, settings: { per_topic_max: 8 } } as View["hashtags"];
    const box = mergeConfirm(waiting, view, { confirm, cancel } as unknown as Actions, "merge:a");
    expect(textOf(box as unknown as FakeElement)).toContain(
      "「甲」的 agent 與更新都會顯示在「乙」底下",
    );
    const buttons = elements(box).filter((element) => element.tagName === "button");
    expect(buttons.map(textOf)).toEqual(["併入「乙」", "取消"]);
    buttons[0]?.click();
    buttons[1]?.click();
    expect(confirm).toHaveBeenCalledWith("merge:a");
    expect(cancel).toHaveBeenCalledWith("merge:a");
  });
});

describe("a redraw of the home page", () => {
  beforeEach(stubDocument);
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const draw = (root: Root, tab: Tab, round: string, built: string[]): void => {
    morph(
      root as unknown as Element,
      panes(tab, (pane) => {
        built.push(pane);
        return `${pane} ${round}`;
      }),
    );
  };
  const texts = (root: Root): string[] => root.childNodes.map((pane) => textOf(pane as Root));

  it("builds every pane the first time, then only the shown tab's, leaving the others as the page has them", () => {
    const root = new Root("div");
    root.isDocument = true;
    const built: string[] = [];
    draw(root, "queue", "1", built);
    expect(built.toSorted()).toEqual(["activity", "more", "queue", "wait"]);
    expect(texts(root)).toEqual(["wait 1", "queue 1", "activity 1", "more 1"]);
    const panesBefore = [...root.childNodes];
    built.length = 0;
    draw(root, "wait", "2", built);
    expect(built).toEqual(["wait"]);
    expect(texts(root)).toEqual(["wait 2", "queue 1", "activity 1", "more 1"]);
    expect(root.childNodes).toEqual(panesBefore);
    expect(root.childNodes.map((pane) => (pane as Root).getAttribute("data-pane"))).toEqual(TABS);
  });

  it("builds the hidden panes too when the page has none, as after a topic page", () => {
    const root = new Root("div");
    root.isDocument = true;
    morph(root as unknown as Element, "a topic page");
    const built: string[] = [];
    morph(
      root as unknown as Element,
      h(
        "div",
        { class: "home" },
        panes("more", (pane) => {
          built.push(pane);
          return pane;
        }),
      ),
    );
    expect(built.toSorted()).toEqual(["activity", "more", "queue", "wait"]);
    expect(textOf(root)).toBe("waitqueueactivitymore");
  });
});
