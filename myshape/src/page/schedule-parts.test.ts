import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { elements, stubDocument, textOf } from "./fake-dom.test-helper.js";
import { schedulesPart, topicRecurring } from "./schedule-parts.js";
import type { Actions, Page, View } from "./state.js";

function view(recurring: unknown): View {
  return {
    topics: {
      weekly: { name: "週報", status: "confirmed", recurring },
      daily: { name: "每日整理", status: "confirmed", recurring: null },
    },
    schedules: { series: [] },
  } as unknown as View;
}

describe("a topic page's line on who runs it", () => {
  beforeEach(stubDocument);
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("names the runner as a link to its topic, with the cadence", () => {
    const open = vi.fn();
    const mark = { kind: "topic", id: "daily", cadence_text: "每週一", at: "T" };
    const line = topicRecurring(view(mark), { open } as unknown as Actions, "weekly");
    const all = elements(line);
    expect(all.map((element) => element.getAttribute("data-section"))).toContain("recurring");
    expect(textOf(all[0]!)).toBe("由議題「每日整理」跑（每週一）");
    const link = all.find((element) => element.tagName === "button");
    link?.click();
    expect(open).toHaveBeenCalledWith("daily");
  });

  it("says when the runner is gone, with nothing to open", () => {
    const mark = { kind: "schedule", id: "s-old", cadence_text: null, at: "T" };
    const all = elements(topicRecurring(view(mark), {} as Actions, "weekly"));
    expect(textOf(all[0]!)).toBe("由排程 s-old跑 排程已不在");
    expect(all.filter((element) => element.tagName === "button")).toEqual([]);
    expect(
      all.filter((element) => element.getAttribute("class") === "pill warn").map(textOf),
    ).toEqual(["排程已不在"]);
  });

  it("is nothing for a topic no other job runs, or one the board does not have", () => {
    expect(topicRecurring(view(null), {} as Actions, "weekly")).toBeNull();
    expect(topicRecurring(view(null), {} as Actions, "nope")).toBeNull();
  });
});

describe("the 排程 tab's list of topics another recurring job runs", () => {
  beforeEach(stubDocument);
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function tab(recurring: unknown, shown: Map<string, string[]> | null = null) {
    const board = {
      ...view(recurring),
      queues: { high: ["daily"], normal: [], later: ["weekly"] },
      schedules: { series: [], now: [], recent: [], settings: { all_paused: false } },
    } as unknown as View;
    const page = { schedulePanel: null } as unknown as Page;
    return elements(schedulesPart(page, board, { open: vi.fn() } as unknown as Actions, shown));
  }

  it("has a card per marked topic, with its link and who runs it", () => {
    const mark = { kind: "topic", id: "daily", cadence_text: null, at: "T" };
    const all = tab(mark);
    const column = all.find((element) => element.getAttribute("data-column") === "recurring");
    expect(column).toBeDefined();
    const cards = elements(column).filter(
      (element) => element.getAttribute("data-recurring") !== null,
    );
    expect(cards.map((card) => card.getAttribute("data-recurring"))).toEqual(["weekly"]);
    expect(textOf(cards[0]!)).toBe("週報由議題「每日整理」跑");
  });

  it("is not there when no shown topic carries a mark", () => {
    const none = tab(null).filter((element) => element.getAttribute("data-column") === "recurring");
    expect(none).toEqual([]);
    const mark = { kind: "topic", id: "daily", cadence_text: null, at: "T" };
    const hidden = tab(mark, new Map([["daily", []]])).filter(
      (element) => element.getAttribute("data-column") === "recurring",
    );
    expect(hidden).toEqual([]);
  });
});
