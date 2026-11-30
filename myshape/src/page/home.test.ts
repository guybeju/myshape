import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CardOrder } from "#board/hashtags.js";
import type { Child } from "./dom.js";
import { byClass, elements, stubDocument, textOf } from "./fake-dom.test-helper.js";
import type { FakeElement } from "./fake-dom.test-helper.js";
import { tabBar, waitPart } from "./home.js";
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
