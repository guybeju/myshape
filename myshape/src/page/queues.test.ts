import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CardOrder } from "#board/hashtags.js";
import { byClass, elements, stubDocument, textOf } from "./fake-dom.test-helper.js";
import type { FakeElement } from "./fake-dom.test-helper.js";
import type { Child } from "./dom.js";
import { queuePart, topicCard } from "./queues.js";
import type { Queue } from "#board/topics.js";
import type { Actions, Page, View } from "./state.js";

const LONG_GOAL =
  "把帳務重構成每個月結一次、每一筆都有來源，舊資料搬過去之後還能對得上，對不上的列出來給人看";

function topic(name: string, goal: string, extra: Record<string, unknown> = {}): unknown {
  return {
    name,
    goal,
    status: "confirmed",
    close_reason: null,
    created_at: "2026-11-01T00:00:00Z",
    ...extra,
  };
}

/** A board with a topic in each queue, one with no goal, one scheduled and one archived. */
function board(): View {
  return {
    topics: {
      login: topic("Login", "new login"),
      billing: topic("Billing", LONG_GOAL),
      blank: topic("Blank", "  "),
      parked: topic("Parked", "later"),
      weekly: topic("Weekly", "週會"),
      old: topic("Old", "done long ago", { status: "archived" }),
    },
    queues: { high: ["login"], normal: ["billing", "blank"], later: ["parked", "weekly"] },
    agents: [],
    holds: [],
    todos: [],
    queued: [],
    writes: [],
    metrics: [],
    hashtags: { views: [], topics: {}, hashtags: [] },
    schedules: {
      series: [
        {
          id: "s1",
          topic: "weekly",
          new: false,
          open: null,
          rt: "none",
          next: [],
          rule_text: "每週一 09:00",
          rings: true,
          strip: [],
        },
      ],
      now: [],
      settings: { all_paused: false },
    },
  } as unknown as View;
}

function page(order: CardOrder = "priority", segment: Queue = "high"): Page {
  return {
    order,
    segment,
    filter: { view: null },
    pending: new Map(),
    open: new Set(),
  } as unknown as Page;
}

const actions = {} as Actions;

function part(order: CardOrder = "priority", segment: Queue = "high"): Child {
  vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-01T00:00:00Z"));
  return queuePart(page(order, segment), board(), actions, null);
}

const attr = (element: FakeElement | undefined, name: string): string | null =>
  element?.getAttribute(name) ?? null;

describe("the 佇列 tab", () => {
  beforeEach(stubDocument);
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("lays the three queues out as lanes, 高, 一般 and 暫緩, and nothing else", () => {
    const all = part();
    const [lanes] = byClass(all, "lanes");
    expect(attr(lanes, "data-segment")).toBe("high");
    const lane = byClass(lanes, "lane");
    expect(lane.map((entry) => attr(entry, "data-lane"))).toEqual(["high", "normal", "later"]);
    expect(
      lane.map((entry) => byClass(entry, "queue").map((box) => attr(box, "data-queue"))),
    ).toEqual([["high"], ["normal"], ["later"]]);
    expect(lane.map((entry) => textOf(entry.childNodes[0]!.childNodes[0]!))).toEqual([
      "高",
      "一般",
      "暫緩（不自動開工）",
    ]);
  });

  it("lists each queue's cards in its lane, neither the scheduled topic nor the archived one", () => {
    const lane = byClass(part(), "lane");
    const ids = lane.map((entry) =>
      byClass(entry, "topic").map((card) => attr(card, "data-topic")),
    );
    expect(ids).toEqual([["login"], ["billing", "blank"], ["parked"]]);
    const text = elements(part())
      .filter((element) => element.className === "lanes")
      .map(textOf)
      .join("");
    expect(text).toContain("Parked");
    expect(text).not.toContain("Weekly");
    expect(elements(part()).map(textOf).join("")).not.toContain("Old");
  });

  it("holds no 用量, 現在, 排程 or 已封存, whatever the board has", () => {
    const view = board();
    view.metrics = [
      { home: "main", problem: null, groups: [], dropped: 0, first_drop: null },
    ] as unknown as View["metrics"];
    view.schedules.now = [
      { key: "o1", topic: "weekly", closes_by: Date.parse("2026-12-02T00:00:00Z") },
    ] as unknown as View["schedules"]["now"];
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-01T00:00:00Z"));
    const all = elements(queuePart(page(), view, actions, null));
    const named = (key: string, value: string): FakeElement[] =>
      all.filter((element) => attr(element, key) === value);
    expect(byClass(all, "usage")).toEqual([]);
    expect(named("data-strip", "now")).toEqual([]);
    expect(named("data-column", "schedules")).toEqual([]);
    expect(named("data-key", "archived")).toEqual([]);
    expect(all.filter((element) => element.tagName === "h2").map(textOf)).toEqual(["優先順序"]);
  });

  it("says in 暫緩 how many scheduled topics it keeps off the lane, and opens the 排程 tab", () => {
    const setTab = vi.fn();
    const view = board();
    const lanes = byClass(queuePart(page(), view, { setTab } as unknown as Actions, null), "lane");
    expect(lanes.map((lane) => byClass(lane, "sched-note").map(textOf))).toEqual([
      [],
      [],
      ["另有 1 個有排程的議題，列在「排程」分頁"],
    ]);
    elements(byClass(lanes[2], "sched-note"))
      .find((element) => element.tagName === "button")
      ?.click();
    expect(setTab).toHaveBeenCalledWith("schedules");
    view.schedules.series = [];
    expect(byClass(queuePart(page(), view, actions, null), "sched-note")).toEqual([]);
  });

  it("keeps a topic another recurring job runs off 暫緩's lane and counts it in the note", () => {
    const view = board();
    const mark = { kind: "topic", id: "login", cadence_text: null, at: "2026-12-01T00:00:00Z" };
    (view.topics["parked"] as unknown as Record<string, unknown>)["recurring"] = mark;
    const lanes = byClass(queuePart(page(), view, actions, null), "lane");
    expect(byClass(lanes[2], "topic").map((card) => attr(card, "data-topic"))).toEqual([]);
    expect(byClass(lanes[2], "sched-note").map(textOf)).toEqual([
      "另有 2 個有排程或由別的週期工作跑的議題，列在「排程」分頁",
    ]);
    view.schedules.series = [];
    expect(byClass(queuePart(page(), view, actions, null), "sched-note").map(textOf)).toEqual([
      "另有 1 個有排程或由別的週期工作跑的議題，列在「排程」分頁",
    ]);
  });

  it("offers a segment button per lane for a narrow screen, each with its count", () => {
    const [segs] = byClass(part("priority", "normal"), "segs");
    const buttons = elements(segs).filter((entry) => entry.tagName === "button");
    expect(buttons.map((button) => [attr(button, "data-segment"), textOf(button)])).toEqual([
      ["high", "高1"],
      ["normal", "一般2"],
      ["later", "暫緩1"],
    ]);
    expect(buttons.map((button) => button.className)).toEqual(["", "on", ""]);
  });

  it("shows the lane a segment button names", () => {
    const setSegment = vi.fn();
    const all = queuePart(page(), board(), { setSegment } as unknown as Actions, null);
    const [segs] = byClass(all, "segs");
    elements(segs)
      .find((entry) => attr(entry, "data-segment") === "later")
      ?.click();
    expect(setSegment).toHaveBeenCalledWith("later");
  });

  it("has no order buttons, which belong to the 待辦 tab", () => {
    expect(byClass(part(), "order")).toEqual([]);
    expect(byClass(part("newest"), "order")).toEqual([]);
  });

  it("says when the lanes are listed by creation time and where to change it, and nothing by priority", () => {
    expect(byClass(part(), "order-note")).toEqual([]);
    expect(byClass(part("oldest"), "order-note").map(textOf)).toEqual([
      "排列：舊的在上（只改顯示的順序，在「待辦」分頁換回照優先順序）",
    ]);
    expect(byClass(part("newest"), "order-note").map(textOf)).toEqual([
      "排列：新的在上（只改顯示的順序，在「待辦」分頁換回照優先順序）",
    ]);
    const boxes = byClass(part("newest"), "queue");
    expect(boxes.map((box) => attr(box, "data-by-time"))).toEqual(["true", "true", "true"]);
  });
});

describe("the 佇列 tab under a filter", () => {
  beforeEach(stubDocument);
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const filtered = (shown: Map<string, string[]> | null): Child => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-01T00:00:00Z"));
    const view = board();
    const series = (id: string, on: string): unknown => ({
      ...(view.schedules.series[0] as object),
      id,
      topic: on,
    });
    view.schedules.series = [
      view.schedules.series[0]!,
      series("s2", "old"),
      series("s3", "gone"),
    ] as View["schedules"]["series"];
    return queuePart(page(), view, actions, shown);
  };

  it("lists only the topics shown and says in each lane how a drop lands among the rest", () => {
    const all = filtered(
      new Map([
        ["billing", ["目標"]],
        ["weekly", []],
      ]),
    );
    const boxes = byClass(all, "queue");
    expect(boxes.map((box) => attr(box, "data-filtered"))).toEqual(["true", "true", "true"]);
    expect(
      boxes.map((box) => byClass(box, "topic").map((card) => attr(card, "data-topic"))),
    ).toEqual([[], ["billing"], []]);
    expect(boxes.map((box) => textOf(byClass(box, "empty")[0]!))).toEqual([
      "篩選中：這裡沒有看得到的議題，放下會排在沒列出的 1 個之後",
      "篩選中：只在看得到的 1 個議題之間排順序，沒列出的 1 個位置不變",
      "篩選中：這裡沒有看得到的議題，放下會排在沒列出的 2 個之後",
    ]);
    expect(byClass(all, "matched").map(textOf)).toEqual(["符合：目標"]);
    const counts = byClass(all, "segs")[0]!.childNodes.map(textOf);
    expect(counts).toEqual(["高0", "一般1", "暫緩0"]);
    expect(byClass(all, "sched-note").map(textOf)).toEqual([
      "另有 1 個有排程的議題，列在「排程」分頁",
    ]);
  });

  it("without a filter, says nothing of one and counts every schedule but an archived topic's", () => {
    const all = filtered(null);
    expect(byClass(all, "queue").map((box) => attr(box, "data-filtered"))).toEqual([
      "false",
      "false",
      "false",
    ]);
    expect(byClass(all, "empty").map(textOf)).toEqual(["拖到這裡", "拖到這裡", "拖到這裡"]);
    expect(byClass(all, "sched-note").map(textOf)).toEqual([
      "另有 2 個有排程的議題，列在「排程」分頁",
    ]);
  });

  it("shows no matched line for a topic the keyword did not match in, or that the filter does not name", () => {
    expect(
      byClass(
        topicCard(page(), board(), actions, "billing", new Map([["billing", []]])),
        "matched",
      ),
    ).toEqual([]);
    expect(byClass(topicCard(page(), board(), actions, "billing", new Map()), "matched")).toEqual(
      [],
    );
  });

  it("skips a queued id the board has no topic for, in any order", () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-01T00:00:00Z"));
    const view = board();
    view.queues.normal = ["ghost", "billing", "blank"];
    const lanes = byClass(queuePart(page("newest"), view, actions, null), "lane");
    expect(byClass(lanes[1], "topic").map((card) => attr(card, "data-topic"))).toEqual([
      "billing",
      "blank",
    ]);
  });
});

describe("a topic card in a lane", () => {
  beforeEach(stubDocument);
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const card = (id: string): Child => topicCard(page(), board(), actions, id, null);

  it("shows the goal under the name as a two-line subtitle with the whole goal as its title", () => {
    const all = card("billing");
    const subtitle = byClass(all, "sub");
    expect(subtitle.map((entry) => [entry.className, textOf(entry), attr(entry, "title")])).toEqual(
      [["goal sub", LONG_GOAL, LONG_GOAL]],
    );
    const children = (all as unknown as FakeElement).childNodes as FakeElement[];
    expect(children.map((child) => child.className)).toEqual([
      "handle",
      "card-tools",
      "link name",
      "goal sub",
      "meta",
    ]);
  });

  it("shows no subtitle for an empty or blank goal", () => {
    expect(byClass(card("blank"), "sub")).toEqual([]);
    const board2 = board();
    board2.topics["login"] = topic("Login", "") as View["topics"][string];
    expect(byClass(topicCard(page(), board2, actions, "login", null), "sub")).toEqual([]);
  });

  it("counts the topic's agents by light, its queued work, what waits on the captain and what did not arrive", () => {
    const view = board();
    Object.assign(view, {
      agents: [
        { topic: "login", light: "working" },
        { topic: "login", light: "working" },
        { topic: "login", light: "decide" },
        { topic: "billing", light: "stuck" },
      ],
      queued: [{ topic: "login" }, { topic: "billing" }, { topic: "billing" }],
      todos: [
        { topic: "login", state: "open" },
        { topic: "login", state: "claimed" },
        { topic: "billing", state: "open" },
      ],
      holds: [
        { topic: "login", live: true },
        { topic: "login", live: false },
        { topic: "billing", live: true },
        { topic: "billing", live: true },
      ],
      writes: [
        { topic: "login", state: "failed" },
        { topic: "login", state: "delivered" },
        { topic: "billing", state: "unknown" },
        { topic: "billing", state: "undelivered" },
      ],
    });
    const [meta] = byClass(topicCard(page(), view, actions, "login", null), "meta");
    const parts = (meta!.childNodes as FakeElement[]).map((entry) => [
      entry.className,
      textOf(entry),
    ]);
    expect(parts).toEqual([
      ["", "3 個 agent"],
      ["", "1"],
      ["", "2"],
      ["", "排隊 1"],
      ["pill red", "要你動手 1"],
      ["pill red", "待你決定 1"],
      ["pill red", "沒送到 1"],
    ]);
    const dots = byClass(meta, "dot").map((dot) => dot.className);
    expect(dots).toEqual(["dot l-decide", "dot l-working"]);
  });

  it("marks a close proposal, and shows nothing for a topic the board does not have", () => {
    const view = board();
    view.topics["login"] = topic("Login", "g", { close_reason: "done" }) as View["topics"][string];
    const pills = byClass(topicCard(page(), view, actions, "login", null), "pill", "warn");
    expect(pills.map(textOf)).toEqual(["提議關閉"]);
    const [meta] = byClass(card("login"), "meta");
    expect(meta!.childNodes.map(textOf)).toEqual(["0 個 agent"]);
    expect(topicCard(page(), board(), actions, "gone", null)).toBeNull();
  });
});
