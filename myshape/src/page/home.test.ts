import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Mock } from "vitest";
import type { CardOrder } from "#board/hashtags.js";
import type { Child } from "./dom.js";
import { byClass, elements, stubDocument, textOf } from "./fake-dom.test-helper.js";
import type { FakeElement } from "./fake-dom.test-helper.js";
import {
  LATER_KEY,
  SNOOZED_KEY,
  activityPart,
  mergeConfirm,
  mergeMenu,
  panes,
  tabBar,
  waitPart,
} from "./home.js";
import { h, morph } from "./dom.js";
import { TABS } from "./filter.js";
import type { Tab } from "./filter.js";
import { FakeElement as Root } from "./fake-dom.test-helper.js";
import type { Actions, Page, View } from "./state.js";
import { owedLine } from "./tags.js";
import { holdCard } from "./parts.js";
import type { HoldView } from "#board/view.js";
import type { StallMember, StallView } from "#board/lifecycle.js";
import { stallCard } from "./cards.js";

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
    snoozes: [],
    aggregator: { confirm: [] },
    schedules: { series: [] },
    hashtags: { views: [{ id: "w", name: "工作", order: "newest" }], topics: {}, hashtags: [] },
    machines: {
      problem: null,
      note: "",
      stale_after_s: 120,
      score_stale_after_s: 691_200,
      dropped: [],
      machines: [],
    },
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

  it("are 待辦, 佇列, 排程, 動態, 機器 and 更多, in that order, with 佇列 and 排程 tabs like the others", () => {
    const buttons = elements(tabBar(page("priority"), board(), {} as Actions)).filter(
      (element) => element.tagName === "button",
    );
    expect(buttons.map((button) => [attr(button, "data-tab"), textOf(button)])).toEqual([
      ["wait", "待辦0"],
      ["queue", "佇列"],
      ["schedules", "排程"],
      ["activity", "動態"],
      ["machines", "機器"],
      ["more", "更多"],
    ]);
    expect(buttons.map((button) => button.className)).toEqual(["", "on", "", "", "", ""]);
  });

  /** Each tab button's marks: its tab, the mark's class and text. */
  const marks = (view: View): [string | null, string, string][] =>
    elements(tabBar(page("priority"), view, {} as Actions))
      .filter((element) => element.tagName === "button")
      .flatMap((button) =>
        elements(button)
          .filter((element) => element !== button && element.tagName === "span")
          .map((element): [string | null, string, string] => [
            attr(button, "data-tab"),
            element.className,
            textOf(element),
          ]),
      );

  it("mark 待辦's count red while something waits, and 排程 with how many schedules wait for 啟用", () => {
    expect(marks(board())).toEqual([["wait", "count", "0"]]);
    const waiting = {
      ...board(),
      todos: [{ state: "open" }],
      schedules: {
        series: [{ awaiting_enable: true }, { awaiting_enable: false }, { awaiting_enable: true }],
      },
    } as unknown as View;
    expect(marks(waiting)).toEqual([
      ["wait", "count red", "1"],
      ["schedules", "count red", "2"],
    ]);
    const pill = elements(tabBar(page("priority"), waiting, {} as Actions)).find(
      (element) => element.tagName === "span" && textOf(element) === "2",
    );
    expect(attr(pill, "title")).toBe("等你按啟用的排程");
  });

  it("leave out of 排程's count a schedule waiting for 啟用 on an archived topic, which 排程 does not list", () => {
    const view = (status: string): View =>
      ({
        ...board(),
        topics: { live: { status: "confirmed" }, old: { status } },
        schedules: {
          series: [
            { topic: "live", awaiting_enable: false },
            { topic: "old", awaiting_enable: true },
          ],
        },
      }) as unknown as View;
    expect(marks(view("confirmed"))).toEqual([
      ["wait", "count", "0"],
      ["schedules", "count red", "1"],
    ]);
    expect(marks(view("archived"))).toEqual([["wait", "count", "0"]]);
  });

  it("keep 排程's count under a filter, as 待辦's, and name the ones it hides in 這個篩選之外還有", () => {
    const view = {
      ...board(),
      topics: {
        live: { status: "confirmed", close_reason: null },
        hidden: { status: "confirmed", close_reason: null },
        old: { status: "archived", close_reason: null },
      },
      schedules: {
        series: [
          { topic: "live", awaiting_enable: true },
          { topic: "hidden", awaiting_enable: true },
          { topic: "old", awaiting_enable: true },
        ],
      },
    } as unknown as View;
    expect(marks(view)).toEqual([
      ["wait", "count", "0"],
      ["schedules", "count red", "2"],
    ]);
    const owed = (shown: Map<string, string[]>): [string, string] => {
      const line = owedLine(view, {} as Actions, shown) as unknown as FakeElement;
      return [textOf(line), line.className];
    };
    expect(owed(new Map([["live", []]]))).toEqual([
      "這個篩選之外還有：等你決定 0、等你按啟用 1",
      "owed red",
    ]);
    expect(owed(new Map())).toEqual(["這個篩選之外還有：等你決定 0、等你按啟用 2", "owed red"]);
    expect(
      owed(
        new Map([
          ["live", []],
          ["hidden", []],
        ]),
      ),
    ).toEqual(["這個篩選之外還有：等你決定 0", "owed"]);
  });

  it("put no mark on 更多 while a program waits for confirmation: that is below the not-connected note", () => {
    const confirming = { ...board(), aggregator: { confirm: [{}] } } as unknown as View;
    const more = elements(tabBar(page("priority"), confirming, {} as Actions)).find(
      (element) => attr(element, "data-tab") === "more",
    );
    expect(textOf(more!)).toBe("更多");
    expect(elements(more).filter((element) => element !== more)).toEqual([]);
  });

  it("show the tab a button names", () => {
    const setTab = vi.fn();
    const bar = tabBar(page("priority"), board(), { setTab } as unknown as Actions);
    const buttons = elements(bar).filter((element) => element.tagName === "button");
    buttons[0]?.click();
    expect(setTab).toHaveBeenCalledWith("wait");
    buttons[1]?.click();
    expect(setTab).toHaveBeenLastCalledWith("queue");
    buttons[2]?.click();
    expect(setTab).toHaveBeenLastCalledWith("schedules");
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

describe("之後再決定, at the bottom of 待辦", () => {
  beforeEach(stubDocument);
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** Two live decisions, and three put off: two dated, one waiting with no date, one with no topic. */
  function later(): View {
    return {
      ...busy(),
      holds: [
        hold("live-a", "現在答 A", "web", true),
        hold("late", "一月再看", "web", false, "2027-01-15"),
        hold("nodate", "沒有日期", "web", false),
        hold("soon", "年底再看", "parked", false, "2026-12-31"),
        hold("loose", "沒議題的晚點答", null, false, "2027-02-01"),
      ],
      turns: [{ kind: "hold", key: "main\tlive-a", topic: "web" }],
      writes: [{ id: "w1", state: "failed", text: "沒送到的那筆", error: null, created_at: 1 }],
    } as unknown as View;
  }

  const pageOf = (view: View, order: CardOrder = "priority"): Page =>
    ({ ...page(order), view }) as unknown as Page;
  const sectionsOf = (part: Child): FakeElement[] =>
    elements(part).filter((element) => element.tagName === "section");
  const fold = (part: Child): FakeElement | undefined =>
    elements(part).find((element) => attr(element, "data-key") === LATER_KEY);
  const titlesIn = (box: FakeElement): string[] =>
    byClass(box, "card").map((card) => textOf(elements(card).find((e) => e.tagName === "b")!));

  it("is the last section, below 沒送到, folded, counting what it lists", () => {
    const view = later();
    const part = waitPart(pageOf(view), view, {} as Actions, null);
    const titles = sectionsOf(part).map((section) =>
      textOf(elements(section).find((e) => e.tagName === "h2")!),
    );
    expect(titles).toEqual(["等你決定", "沒送到 1", "之後再決定（4）"]);
    const box = fold(part)!;
    expect(box.tagName).toBe("details");
    expect(attr(box, "open")).toBeNull();
    expect(sectionsOf(part).at(-1)?.className).toBe("later");
  });

  it("lists the earliest date first whatever the order, the ones with no date last", () => {
    const view = later();
    for (const order of ["priority", "newest", "oldest"] as CardOrder[]) {
      const box = fold(waitPart(pageOf(view, order), view, {} as Actions, null))!;
      expect(titlesIn(box)).toEqual(["年底再看", "一月再看", "沒議題的晚點答", "沒有日期"]);
    }
  });

  it("shows each one's date, topic and question, and leaves the live ones in 等你決定", () => {
    const view = later();
    const box = fold(waitPart(pageOf(view), view, {} as Actions, null))!;
    const [first] = byClass(box, "card");
    expect(textOf(first!)).toContain("暫緩：延到 2026-12-31");
    expect(textOf(first!)).toContain("Parked");
    expect(textOf(first!)).toContain("?");
    expect(textOf(box)).not.toContain("現在答 A");
  });

  it("under a filter lists and counts only the filter's, and none with no topic", () => {
    const view = later();
    const box = fold(waitPart(pageOf(view), view, {} as Actions, new Map([["web", []]])))!;
    expect(textOf(elements(box).find((e) => e.tagName === "summary")!)).toBe("之後再決定（2）");
    expect(titlesIn(box)).toEqual(["一月再看", "沒有日期"]);
  });

  it("is not there when nothing is put off, or the filter shows none", () => {
    const none = { ...later(), holds: [hold("live-a", "現在答 A", "web", true)] } as View;
    expect(fold(waitPart(pageOf(none), none, {} as Actions, null))).toBeUndefined();
    const view = later();
    const other = new Map([["weekly", []]]);
    expect(fold(waitPart(pageOf(view), view, {} as Actions, other))).toBeUndefined();
  });

  it("answers with the very write the live card sends", () => {
    const sent = (view: View, where: (part: Child) => FakeElement): unknown[][] => {
      const ask = vi.fn();
      const part = waitPart(pageOf(view), view, { ask } as unknown as Actions, null);
      elements(where(part))
        .find((element) => element.tagName === "button" && textOf(element) === "好")
        ?.click();
      return ask.mock.calls;
    };
    const putOff = {
      ...later(),
      holds: [hold("soon", "年底再看", "parked", false, "2026-12-31")],
      turns: [],
    } as unknown as View;
    const due = {
      ...putOff,
      holds: [hold("soon", "年底再看", "parked", true, "2026-12-31")],
      turns: [{ kind: "hold", key: "main\tsoon", topic: "parked" }],
    } as unknown as View;
    const early = sent(putOff, (part) => fold(part)!);
    const onTime = sent(due, (part) =>
      sectionsOf(part).find((s) => textOf(s).startsWith("等你決定"))!,
    );
    expect(early).toEqual([
      [
        "answer:main/soon",
        "holds/answer",
        { home: "main", task: "soon", answer: "好", label: "好" },
      ],
    ]);
    expect(onTime).toEqual(early);
  });

  it("counts nowhere: not in 待辦's number", () => {
    const marks = (view: View): string[] =>
      elements(tabBar(page("priority"), view, {} as Actions))
        .filter((element) => element.className.startsWith("count"))
        .map(textOf);
    expect(marks({ ...later(), writes: [] } as View)).toEqual(["1"]);
  });
});

describe("延後 on 待辦's cards", () => {
  beforeEach(stubDocument);
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const AHEAD = "2099-01-02T03:04:00.000Z";
  const PAST = "2000-01-01T00:00:00.000Z";

  /** Two hands-on items (one claimed), two live decisions, a close proposal and one put off by its date. */
  function cards(snoozes: unknown[] = []): View {
    return {
      ...busy(),
      topics: {
        ...Object.fromEntries(
          Object.entries(busy().topics).map(([id, topic]) => [
            id,
            { ...topic, close_reason: null },
          ]),
        ),
        old: { name: "Old", goal: "g", status: "confirmed", close_reason: "做完了" },
      },
      todos: [
        {
          task: "k1",
          title: "登入 VPN",
          topic: "web",
          what: "登入",
          guidance: "",
          commands: [],
          state: "open",
        },
        {
          task: "k2",
          title: "已按",
          topic: "web",
          what: "x",
          guidance: "",
          commands: [],
          state: "claimed",
        },
      ],
      holds: [
        hold("h1", "選區域", "web", true),
        hold("h2", "要合併嗎", "web", true),
        hold("soon", "年底再看", "parked", false, "2026-12-31"),
      ],
      turns: [
        { kind: "hold", key: "main\th1", topic: "web" },
        { kind: "hold", key: "main\th2", topic: "web" },
        { kind: "close", key: "old", topic: "old" },
        { kind: "idle", key: "web", topic: "web" },
        { kind: "stall", key: "parked", topic: "parked" },
      ],
      idle: [{ topic: "web", text: "沒有人處理這個議題", since: "2026-11-01T00:00:00Z" }],
      stalls: [
        {
          key: "parked",
          topic: "parked",
          state: "N2",
          since: "2026-11-01T00:00:00Z",
          deferred_until: null,
          asked_at: null,
          members: [],
        },
      ],
      writes: [{ id: "w1", state: "failed", text: "沒送到的那筆", error: null, created_at: 1 }],
      snoozes,
    } as unknown as View;
  }

  const pageOf = (view: View): Page => ({ ...page("priority"), view }) as unknown as Page;
  const sectionTitles = (part: Child): string[] =>
    elements(part)
      .filter((element) => element.tagName === "section")
      .map((section) => textOf(elements(section).find((e) => e.tagName === "h2")!));
  const sectionOf = (part: Child, title: string): FakeElement =>
    elements(part).find(
      (element) => element.tagName === "section" && textOf(element).startsWith(title),
    )!;
  const fold = (part: Child): FakeElement | undefined =>
    elements(part).find((element) => attr(element, "data-key") === SNOOZED_KEY);
  const buttonTexts = (root: unknown): string[] =>
    byClass(root, "snooze").flatMap((row) =>
      elements(row)
        .filter((e) => e.tagName === "button")
        .map(textOf),
    );
  /** Each card's title; the lifecycle's cards have none, so their kind and key stand in. */
  const cardTitles = (root: FakeElement): string[] =>
    byClass(root, "card").map((card) => {
      const title = elements(card).find((e) => e.tagName === "b");
      if (title !== undefined) return textOf(title);
      const kind = ["close", "idle", "stall"].find((name) => attr(card, `data-${name}`) !== null);
      return `${kind}:${attr(card, `data-${kind}`)}`;
    });

  it("are two quiet buttons under every card that waits on the captain, and none on a claimed item", () => {
    const view = cards();
    const part = waitPart(pageOf(view), view, {} as Actions, null);
    const hands = sectionOf(part, "要你動手");
    const decide = sectionOf(part, "等你決定");
    expect(byClass(hands, "card").map((card) => buttonTexts(card))).toEqual([
      ["延後 1 天", "延後 3 天"],
      [],
    ]);
    expect(cardTitles(decide)).toEqual([
      "選區域",
      "要合併嗎",
      "close:old",
      "idle:web",
      "stall:parked",
    ]);
    expect(byClass(decide, "card").map((card) => buttonTexts(card))).toEqual(
      Array.from({ length: 5 }, () => ["延後 1 天", "延後 3 天"]),
    );
    expect(byClass(part, "snooze", "btns").every((row) => byClass(row, "quiet").length === 2)).toBe(
      true,
    );
  });

  it("are not under the decisions in 之後再決定, which are put off already", () => {
    const view = cards();
    const part = waitPart(pageOf(view), view, {} as Actions, null);
    const later = elements(part).find((element) => attr(element, "data-key") === LATER_KEY)!;
    expect(cardTitles(later)).toEqual(["年底再看"]);
    expect(buttonTexts(later)).toEqual([]);
  });

  it("put the card off with one press, naming its kind, its key and the days", () => {
    const send = vi.fn();
    const view = cards();
    const part = waitPart(pageOf(view), view, { send } as unknown as Actions, null);
    for (const row of byClass(part, "snooze"))
      for (const button of elements(row).filter((e) => e.tagName === "button")) button.click();
    expect(send.mock.calls).toEqual([
      ["cards/snooze", { kind: "todo", key: "k1", days: 1 }],
      ["cards/snooze", { kind: "todo", key: "k1", days: 3 }],
      ["cards/snooze", { kind: "hold", key: "main\th1", days: 1 }],
      ["cards/snooze", { kind: "hold", key: "main\th1", days: 3 }],
      ["cards/snooze", { kind: "hold", key: "main\th2", days: 1 }],
      ["cards/snooze", { kind: "hold", key: "main\th2", days: 3 }],
      ["cards/snooze", { kind: "close", key: "old", days: 1 }],
      ["cards/snooze", { kind: "close", key: "old", days: 3 }],
      ["cards/snooze", { kind: "idle", key: "web", days: 1 }],
      ["cards/snooze", { kind: "idle", key: "web", days: 3 }],
      ["cards/snooze", { kind: "stall", key: "parked", days: 1 }],
      ["cards/snooze", { kind: "stall", key: "parked", days: 3 }],
    ]);
  });

  const putOff = (): View =>
    cards([
      { kind: "hold", key: "main\th2", until: AHEAD },
      { kind: "todo", key: "k1", until: "2098-06-01T00:00:00.000Z" },
    ]);

  it("lists the cards put off under 已延後, folded, above 之後再決定, the soonest back first", () => {
    const view = putOff();
    const part = waitPart(pageOf(view), view, {} as Actions, null);
    expect(sectionTitles(part)).toEqual([
      "要你動手",
      "等你決定",
      "沒送到 1",
      "已延後（2）",
      "之後再決定（1）",
    ]);
    const box = fold(part)!;
    expect(box.tagName).toBe("details");
    expect(attr(box, "open")).toBeNull();
    expect(cardTitles(box)).toEqual(["登入 VPN", "要合併嗎"]);
    expect(cardTitles(sectionOf(part, "等你決定"))).toEqual([
      "選區域",
      "close:old",
      "idle:web",
      "stall:parked",
    ]);
    expect(cardTitles(sectionOf(part, "要你動手"))).toEqual(["已按"]);
  });

  it("shows under each when it comes back and 取消延後, which brings it back at once", () => {
    const send = vi.fn();
    const view = putOff();
    const box = fold(waitPart(pageOf(view), view, { send } as unknown as Actions, null))!;
    const feet = byClass(box, "snooze");
    expect(feet.map((foot) => textOf(byClass(foot, "note")[0]!))).toEqual([
      expect.stringMatching(/^\d\d-\d\d \d\d:\d\d 回來$/),
      expect.stringMatching(/^\d\d-\d\d \d\d:\d\d 回來$/),
    ]);
    expect(buttonTexts(box)).toEqual(["取消延後", "取消延後"]);
    for (const foot of feet)
      elements(foot)
        .find((e) => e.tagName === "button")
        ?.click();
    expect(send.mock.calls).toEqual([
      ["cards/snooze", { kind: "todo", key: "k1", days: 0 }],
      ["cards/snooze", { kind: "hold", key: "main\th2", days: 0 }],
    ]);
  });

  it("answers a card put off with the very write the card sends in 等你決定", () => {
    const answered = (view: View, where: (part: Child) => FakeElement): unknown[][] => {
      const ask = vi.fn();
      const part = waitPart(pageOf(view), view, { ask } as unknown as Actions, null);
      const card = byClass(where(part), "card").find((c) => textOf(c).includes("要合併嗎"))!;
      elements(card)
        .find((element) => element.tagName === "button" && textOf(element) === "好")
        ?.click();
      return ask.mock.calls;
    };
    const early = answered(putOff(), (part) => fold(part)!);
    expect(early).toEqual([
      ["answer:main/h2", "holds/answer", { home: "main", task: "h2", answer: "好", label: "好" }],
    ]);
    expect(answered(cards(), (part) => sectionOf(part, "等你決定"))).toEqual(early);
  });

  it("is gone once its time has passed: the card is back in its place, with no mark", () => {
    const view = cards([{ kind: "hold", key: "main\th2", until: PAST }]);
    const part = waitPart(pageOf(view), view, {} as Actions, null);
    expect(fold(part)).toBeUndefined();
    expect(cardTitles(sectionOf(part, "等你決定"))).toEqual([
      "選區域",
      "要合併嗎",
      "close:old",
      "idle:web",
      "stall:parked",
    ]);
  });

  it("under a filter lists only the filter's", () => {
    const view = cards([
      { kind: "hold", key: "main\th2", until: AHEAD },
      { kind: "close", key: "old", until: AHEAD },
    ]);
    const box = fold(waitPart(pageOf(view), view, {} as Actions, new Map([["web", []]])))!;
    expect(textOf(elements(box).find((e) => e.tagName === "summary")!)).toBe("已延後（1）");
  });

  it("leaves the card out of 待辦's number until it is back", () => {
    const count = (view: View): string[] =>
      elements(tabBar(page("priority"), view, {} as Actions))
        .filter((element) => element.className.startsWith("count"))
        .map(textOf);
    expect(count(cards())).toEqual(["7"]);
    expect(count(putOff())).toEqual(["5"]);
    expect(count(cards([{ kind: "hold", key: "main\th2", until: PAST }]))).toEqual(["7"]);
  });

  it("leaves the card out of 這個篩選之外還有 until it is back", () => {
    const owed = (view: View): string =>
      textOf(owedLine(view, {} as Actions, new Map([["parked", []]])) as unknown as FakeElement);
    expect(owed(cards())).toBe("這個篩選之外還有：等你決定 3、要你動手 1");
    expect(owed(putOff())).toBe("這個篩選之外還有：等你決定 2");
    expect(owed(cards([{ kind: "todo", key: "k1", until: PAST }]))).toBe(
      "這個篩選之外還有：等你決定 3、要你動手 1",
    );
    const setFilter = vi.fn();
    const line = owedLine(cards(), { setFilter } as unknown as Actions, new Map([["web", []]]));
    expect((line as unknown as FakeElement).className).toBe("owed red");
    elements(line)
      .find((element) => element.tagName === "button")
      ?.click();
    expect(setFilter).toHaveBeenCalledWith(expect.objectContaining({ any: [], none: [] }));
    expect(owedLine(cards(), {} as Actions, null)).toBeNull();
    const decisions = ["hold\tmain\th1", "hold\tmain\th2", "close\told", "idle\tweb"];
    const allPutOff = (extra: string[]): View =>
      cards(
        [...decisions, ...extra].map((at) => {
          const [kind, ...key] = at.split("\t");
          return { kind, key: key.join("\t"), until: AHEAD };
        }),
      );
    const classOf = (view: View): string =>
      (owedLine(view, {} as Actions, new Map([["parked", []]])) as unknown as FakeElement)
        .className;
    expect(owed(allPutOff([]))).toBe("這個篩選之外還有：等你決定 0、要你動手 1");
    expect(classOf(allPutOff([]))).toBe("owed red");
    expect(owed(allPutOff(["todo\tk1"]))).toBe("這個篩選之外還有：等你決定 0");
    expect(classOf(allPutOff(["todo\tk1"]))).toBe("owed");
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
      hold("h-later", "晚點答的題", "web", false),
      hold("h-live", "現在的決定", "web", true),
      hold("h-loose", "沒有議題的晚點答", null, false),
    ],
  } as unknown as View;
}

function hold(
  task: string,
  title: string,
  topic: string | null,
  live: boolean,
  hold_until: string | null = null,
): unknown {
  return {
    home: "main",
    task,
    title,
    question: "?",
    options: ["好", "不好"],
    on_answer: "release",
    on_answer_recorded: true,
    live,
    deferred_reason: live ? null : `延到 ${hold_until ?? "之後"}`,
    hold_until,
    note: null,
    bucket: live ? "live" : "dated",
    unreadable: null,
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
    expect(planned).toBe(
      "排定的Parked暫緩，不自動開工延後的決定 2 個，列在「待辦」分頁最下面的「之後再決定」",
    );
  });

  it("holds no decision card, live or put off, with a topic or without", () => {
    const part = activityPart(page("priority"), busy(), {} as Actions, null);
    expect(byClass(part, "card")).toEqual([]);
    const text = elements(part).map(textOf).join("\n");
    for (const title of ["晚點答的題", "現在的決定", "沒有議題的晚點答"])
      expect(text).not.toContain(title);
  });

  it("sends the captain from 排定的 to 待辦 for the decisions put off, counting the filter's only", () => {
    const setTab = vi.fn();
    const part = activityPart(page("priority"), busy(), { setTab } as unknown as Actions, null);
    elements(part)
      .find((element) => textOf(element) === "「待辦」分頁")
      ?.click();
    expect(setTab).toHaveBeenCalledWith("wait");
    const web = sections(
      activityPart(page("priority"), busy(), {} as Actions, new Map([["web", []]])),
    );
    expect(web).toEqual([
      ["最近的結果", expect.any(String) as string],
      ["進行中", expect.any(String) as string],
      ["排定的", "排定的延後的決定 1 個，列在「待辦」分頁最下面的「之後再決定」"],
    ]);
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

  it("lists under 未分類 the open work and questions with no topic, and folds the finished", () => {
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
      hold("h-loose", "沒有議題的晚點答", null, false),
      hold("h-live", "沒有議題的現在", null, true),
      hold("h-later", "晚點答的題", "web", false),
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
    for (const text of ["j-open", "沒有標記", "開著的摘要", "孤兒提問"])
      expect(open).toContain(text);
    for (const text of [
      "沒有議題的晚點答",
      "j-done",
      "結束的摘要",
      "別人的摘要",
      "有議題的摘要",
      "沒有議題的現在",
      "晚點答的題",
      "Web 提問",
    ])
      expect(open).not.toContain(text);
    expect(textOf(folded)).toContain("已結束、沒標議題 1");
    expect(textOf(folded)).toContain("標記的議題不存在");
    expect(textOf(folded)).toContain("結束的摘要");
    expect(byClass(unsorted, "pill").filter((pill) => textOf(pill) === "未分類")).toEqual([]);
  });

  it("files a decision with no topic from its card, and shows one that asks whether to open a topic as such", () => {
    const view = busy();
    const card = (entry: unknown): string =>
      textOf(
        holdCard(
          page("priority"),
          view,
          {} as Actions,
          entry as HoldView,
          true,
        ) as unknown as FakeElement,
      );
    const bare = card(hold("h-bare", "沒有議題的決定", null, true));
    expect(bare).toContain("未分類");
    expect(bare).toContain("歸到…");
    const asked = card({
      ...(hold("h-ask", "要開成議題嗎", null, true) as object),
      topic_ask: "Payroll",
    });
    expect(asked).toContain("問你要不要開議題：Payroll");
    expect(asked).toContain("歸到…");
    expect(asked).not.toContain("未分類");
    expect(card(hold("h-web", "有議題的決定", "web", true))).not.toContain("歸到…");
  });

  describe("the 沒人接 card", () => {
    const member = (changes: object): StallMember => ({
      key: "agent\tmain\tm",
      kind: "agent",
      home: "main",
      id: "m",
      label: "main/m",
      states: ["NT"],
      since: "2026-11-01T00:00:00Z",
      ...changes,
    });
    /** The row of `shown` on its card, and the actions its controls call. */
    function rowOf(shown: StallMember): { row: FakeElement; send: Mock } {
      const view = { ...busy(), schedules: { series: [{ id: "s1", topic: "web" }] } };
      const send = vi.fn();
      const stall = { key: "", topic: null, asked_at: null, members: [shown] };
      const card = stallCard(
        page("priority"),
        view as unknown as View,
        { send } as unknown as Actions,
        stall as unknown as StallView,
      );
      const row = elements(card).find((element) =>
        (attr(element, "data-key") ?? "").startsWith("member:"),
      )!;
      return { row, send };
    }
    const controls = (shown: StallMember): string[] =>
      elements(rowOf(shown).row)
        .filter((element) => ["button", "select"].includes(element.tagName))
        .map(textOf);

    it("files a decision with no topic in a decision's words, and an agent in its own", () => {
      const words = (kind: string): string[] => controls(member({ kind }));
      expect(["hold", "queued", "agent"].map(words)).toEqual([["歸到…"], ["歸到…"], ["歸併到…"]]);
    });

    it.each([
      ["S3", "恢復排程", "schedules/resume"],
      ["S6", "暫停排程", "schedules/pause"],
    ])("offers a schedule in %s its one button", (state, words, path) => {
      const { row, send } = rowOf(member({ kind: "schedule", id: "s1", states: [state] }));
      const button = elements(row).find((element) => element.tagName === "button")!;
      expect(textOf(button)).toBe(words);
      button.listeners.get("click")!({});
      expect(send).toHaveBeenCalledWith(path, { topic: "web" });
    });

    it("offers nothing for a schedule the board has no more, work with a topic, or no home", () => {
      expect(controls(member({ id: "gone", states: ["S3"] }))).toEqual([]);
      expect(controls(member({ id: "gone", states: ["S6"] }))).toEqual([]);
      expect(controls(member({ id: "s1", states: ["Q5"] }))).toEqual([]);
      expect(controls(member({ home: null }))).toEqual([]);
    });
  });

  it("files a deferred decision with no topic from 之後再決定, and shows its topic question", () => {
    const deferred = (task: string, extra: object = {}): object => ({
      ...(hold(task, task, null, false) as object),
      bucket: "deferred",
      deferred_reason: "沒有定日期",
      ...extra,
    });
    const tag = vi.fn();
    const card = (entry: object): FakeElement =>
      holdCard(
        page("priority"),
        busy(),
        { tag } as unknown as Actions,
        entry as HoldView,
        true,
      ) as unknown as FakeElement;
    const bare = card(deferred("h-bare"));
    expect(textOf(bare)).toContain("暫緩：沒有定日期");
    expect(textOf(bare)).toContain("未分類");
    const asked = card(deferred("h-ask", { topic_ask: "Payroll" }));
    expect(textOf(asked)).toContain("暫緩：沒有定日期");
    expect(textOf(asked)).toContain("問你要不要開議題：Payroll");
    for (const [shown, task] of [
      [bare, "h-bare"],
      [asked, "h-ask"],
    ] as const) {
      const menu = elements(shown).find((element) => element.tagName === "select")!;
      expect(textOf(menu)).toContain("歸到…");
      menu.listeners.get("change")!({ target: { value: "web" } });
      expect(tag).toHaveBeenLastCalledWith("main", task, "web");
    }
  });

  it("files queued work with no topic from 未分類, and shows its topic question", () => {
    const view = busy() as unknown as Record<string, unknown>;
    const item = (task: string, extra: object = {}): unknown => ({
      home: "main",
      task,
      kind: "ship",
      title: `${task} 的標題`,
      topic: null,
      waiting: null,
      captain: false,
      held: false,
      blockers: [],
      hold_until: null,
      turn: false,
      unreadable: null,
      ...extra,
    });
    view["queued"] = [item("q-bare"), item("q-ask", { topic_ask: "Payroll" })];
    const part = activityPart(page("priority"), view as unknown as View, {} as Actions, null);
    const unsorted = elements(part)
      .filter((element) => element.tagName === "section")
      .at(-1)!;
    const list = elements(unsorted).find(
      (element) => attr(element, "data-key") === "queued:untagged",
    )!;
    const rows = elements(list).filter((element) =>
      (attr(element, "data-key") ?? "").startsWith("queued:main/"),
    );
    expect(rows.map((row) => attr(row, "data-key"))).toEqual([
      "queued:main/q-bare",
      "queued:main/q-ask",
    ]);
    expect(rows.map((row) => textOf(row).includes("歸到…"))).toEqual([true, true]);
    expect(textOf(rows[1]!)).toContain("問你要不要開議題：Payroll");
    expect(textOf(rows[0]!)).not.toContain("問你要不要開議題");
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
    expect(built.toSorted()).toEqual(TABS.toSorted());
    expect(texts(root)).toEqual(TABS.map((tab) => `${tab} 1`));
    const panesBefore = [...root.childNodes];
    built.length = 0;
    draw(root, "wait", "2", built);
    expect(built).toEqual(["wait"]);
    expect(texts(root)).toEqual(TABS.map((tab) => `${tab} ${tab === "wait" ? 2 : 1}`));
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
    expect(built.toSorted()).toEqual(TABS.toSorted());
    expect(textOf(root)).toBe(TABS.join(""));
  });
});
