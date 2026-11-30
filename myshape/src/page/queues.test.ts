import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CardOrder } from "#board/hashtags.js";
import { byClass, elements, stubDocument, textOf } from "./fake-dom.test-helper.js";
import type { FakeElement } from "./fake-dom.test-helper.js";
import type { Child } from "./dom.js";
import { queuePart, topicCard } from "./queues.js";
import type { Actions, Page, Segment, View } from "./state.js";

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

function page(order: CardOrder = "priority", segment: Segment = "high"): Page {
  return {
    order,
    segment,
    filter: { view: null },
    pending: new Map(),
    open: new Set(),
  } as unknown as Page;
}

const actions = {} as Actions;

function part(order: CardOrder = "priority", segment: Segment = "high"): Child {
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

  it("lays the three queues out as lanes, 高, 一般 and 暫緩, with 排程 under 暫緩", () => {
    const all = part();
    const [lanes] = byClass(all, "lanes");
    expect(attr(lanes, "data-segment")).toBe("high");
    const lane = byClass(lanes, "lane");
    expect(lane.map((entry) => attr(entry, "data-lane"))).toEqual(["high", "normal", "later"]);
    expect(
      lane.map((entry) => byClass(entry, "queue").map((box) => attr(box, "data-queue"))),
    ).toEqual([["high"], ["normal"], ["later"]]);
    expect(lane.map((entry) => byClass(entry, "schedules").length)).toEqual([0, 0, 1]);
    expect(lane.map((entry) => textOf(entry.childNodes[0]!.childNodes[0]!))).toEqual([
      "高",
      "一般",
      "暫緩（不自動開工）",
    ]);
  });

  it("lists each queue's cards in its lane, the scheduled topic only under 排程, the archived one under 已封存", () => {
    const lane = byClass(part(), "lane");
    const ids = lane.map((entry) =>
      byClass(entry, "topic").map((card) => attr(card, "data-topic")),
    );
    expect(ids).toEqual([["login"], ["billing", "blank"], ["parked"]]);
    expect(textOf(byClass(lane[2], "schedules")[0]!)).toContain("Weekly");
    const archived = elements(part()).find((entry) => attr(entry, "data-key") === "archived");
    expect(textOf(archived!)).toContain("已封存 1");
  });

  it("offers a segment button per lane and 排程 for a narrow screen, each with its count", () => {
    const [segs] = byClass(part("priority", "normal"), "segs");
    const buttons = elements(segs).filter((entry) => entry.tagName === "button");
    expect(buttons.map((button) => [attr(button, "data-segment"), textOf(button)])).toEqual([
      ["high", "高1"],
      ["normal", "一般2"],
      ["later", "暫緩1"],
      ["schedules", "排程1"],
    ]);
    expect(buttons.map((button) => button.className)).toEqual(["", "on", "", ""]);
  });

  it("shows the lane a segment button names", () => {
    const setSegment = vi.fn();
    const all = queuePart(page(), board(), { setSegment } as unknown as Actions, null);
    const [segs] = byClass(all, "segs");
    elements(segs)
      .find((entry) => attr(entry, "data-segment") === "schedules")
      ?.click();
    expect(setSegment).toHaveBeenCalledWith("schedules");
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

describe("a topic card in a lane", () => {
  beforeEach(stubDocument);
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const card = (id: string): Child => topicCard(board(), actions, id, null);

  it("shows the goal under the name as a two-line subtitle with the whole goal as its title", () => {
    const all = card("billing");
    const subtitle = byClass(all, "sub");
    expect(subtitle.map((entry) => [entry.className, textOf(entry), attr(entry, "title")])).toEqual(
      [["goal sub", LONG_GOAL, LONG_GOAL]],
    );
    const children = (all as unknown as FakeElement).childNodes as FakeElement[];
    expect(children.map((child) => child.className)).toEqual([
      "handle",
      "link name",
      "goal sub",
      "meta",
    ]);
  });

  it("shows no subtitle for an empty or blank goal", () => {
    expect(byClass(card("blank"), "sub")).toEqual([]);
    const board2 = board();
    board2.topics["login"] = topic("Login", "") as View["topics"][string];
    expect(byClass(topicCard(board2, actions, "login", null), "sub")).toEqual([]);
  });

  it("marks a close proposal, and shows nothing for a topic the board does not have", () => {
    const view = board();
    view.topics["login"] = topic("Login", "g", { close_reason: "done" }) as View["topics"][string];
    const pills = byClass(topicCard(view, actions, "login", null), "pill", "warn");
    expect(pills.map(textOf)).toEqual(["提議關閉"]);
    expect(byClass(card("login"), "pill")).toEqual([]);
    expect(topicCard(board(), actions, "gone", null)).toBeNull();
  });
});
