import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { elements, stubDocument, textOf } from "./fake-dom.test-helper.js";
import { topicRecurring } from "./schedule-parts.js";
import type { Actions, View } from "./state.js";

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
