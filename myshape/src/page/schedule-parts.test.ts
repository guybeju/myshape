// A topic page's schedule section (schedule-parts.ts topicSchedule): the end
// date in its lines, the buttons an ended schedule has and has not, clearing
// the end date, and the record strip's heading that follows keep_runs; and
// its line on who runs it (topicRecurring) when another recurring job does.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { elements, stubDocument, textOf } from "./fake-dom.test-helper.js";
import type { FakeElement } from "./fake-dom.test-helper.js";
import { NO_FILTER } from "./filter.js";
import { liveSizeView } from "./live-size.test-helper.js";
import { schedulesPart, topicRecurring, topicSchedule } from "./schedule-parts.js";
import type { Actions, Page, View } from "./state.js";
import type { ScheduleCard } from "#board/schedule-view.js";

describe("a topic page's schedule", () => {
  beforeEach(() => {
    stubDocument();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const base = liveSizeView();
  const id = base.updates.find((update) => update.topic !== null)?.topic ?? "";

  function card(extra: Partial<ScheduleCard>): ScheduleCard {
    return {
      id,
      topic: id,
      title: "週會",
      rule_text: "每週一 10:00",
      days: ["mon"],
      at: "10:00",
      tz: "Asia/Taipei",
      lead_min: null,
      duration_min: null,
      lead: 15,
      duration: 60,
      rt: "none",
      rt_locked: false,
      locked: true,
      state: "on",
      until: null,
      note: null,
      by: "captain",
      new: false,
      awaiting_enable: false,
      rings: true,
      next: [{ at: 1, local: "11-30（一）10:00" }],
      open: null,
      strip: [],
      ...extra,
    };
  }

  function section(extra: Partial<ScheduleCard>, send = vi.fn(), keep = 10): FakeElement {
    const view: View = structuredClone(base);
    view.schedules.series = [card(extra)];
    view.schedules.settings.keep_runs = keep;
    const page = {
      view,
      drafts: new Map(),
      pending: new Map(),
      open: new Set([`schedule-form:${id}`]),
      filter: NO_FILTER,
    } as unknown as Page;
    const actions = { send, draft: vi.fn(), toggle: vi.fn() } as unknown as Actions;
    return topicSchedule(page, view, actions, id) as unknown as FakeElement;
  }

  const buttons = (root: FakeElement): string[] =>
    elements(root)
      .filter((element) => element.tagName === "button")
      .map((element) => textOf(element));

  it("shows its end date with the coming occurrences, and a way to clear it", () => {
    const send = vi.fn();
    const shown = section({ until: "2026-12-31" }, send, 25);
    expect(textOf(shown)).toContain("接下來：11-30（一）10:00（到 2026-12-31 為止）");
    expect(textOf(shown)).toContain("最近 25 場");
    expect(buttons(shown)).toEqual(expect.arrayContaining(["暫停", "跳過下一場", "清除結束日期"]));
    elements(shown)
      .find((element) => element.tagName === "button" && textOf(element) === "清除結束日期")
      ?.click();
    expect(send).toHaveBeenCalledWith("schedules/edit", { topic: id, until: null });
  });

  it("runs now at one press, with no step to confirm", () => {
    const send = vi.fn();
    elements(section({}, send))
      .find((element) => element.tagName === "button" && textOf(element) === "現在跑一次")
      ?.click();
    expect(send.mock.calls).toEqual([["schedules/run", { topic: id }]]);
  });

  it("marks one run on request in the recent occurrences, which are counted apart", () => {
    const cell = {
      key: "k",
      local: "11-30（一）14:00",
      outcome: "done",
      by: "aggregator",
      advance: false,
      note: null,
      closed_at: null,
      count: null,
      link: null,
      report: false,
      duration_s: null,
      parts: [],
    };
    const plain = textOf(section({ strip: [{ ...cell, asked_by: null }] }));
    expect(plain).not.toContain("要求現在跑的");
    expect(plain).not.toContain("另外算");
    const asked = textOf(section({ strip: [{ ...cell, asked_by: "captain" }] }));
    expect(asked).toContain("11-30（一）14:00你要求現在跑的做完");
    expect(asked).toContain("最近 10 場（現在跑一次的另外算）");
  });

  it("says an ended one rings no more, without pause, resume or skip", () => {
    const shown = section({ state: "ended", until: "2026-11-29", next: [], rings: false });
    expect(textOf(shown)).toContain("已結束（到 2026-11-29 為止）");
    expect(textOf(shown)).toContain("接下來：沒有了（到 2026-11-29 為止）");
    const pressed = buttons(shown);
    for (const gone of ["暫停", "恢復", "跳過下一場", "現在跑一次"])
      expect(pressed).not.toContain(gone);
    expect(pressed).toContain("改時間或結束日期…");
  });

  describe("the note for the next agent", () => {
    const NOTE = "跑 digest.sh\n\t<img src=x onerror=alert(1)> 看 https://example.com/run";

    /** The card of the same schedule on the 排程 tab. */
    function tabCard(extra: Partial<ScheduleCard>): FakeElement {
      const view: View = structuredClone(base);
      view.schedules.series = [card(extra)];
      const page = { view, drafts: new Map(), pending: new Map(), open: new Set() };
      const part = schedulesPart(page as unknown as Page, view, {} as Actions, null);
      const found = elements(part).find((element) => element.getAttribute("data-schedule") === id);
      if (found === undefined) throw new Error("no card");
      return found;
    }
    const noteOf = (root: FakeElement) =>
      elements(root).filter((element) => element.getAttribute("class") === "series-note");
    const pages = { "topic page": section, "排程 tab": tabCard };

    it.each(Object.entries(pages))("is on the %s as it was written, never as HTML", (_, draw) => {
      const shown = draw({ note: NOTE });
      const [note, ...more] = noteOf(shown);
      expect(more).toEqual([]);
      expect(textOf(note!)).toBe(NOTE);
      expect(textOf(shown)).toContain("給接手的 agent 的備註：");
      const inside = elements(note!).filter((element) => element !== note);
      expect(inside.map((element) => element.tagName)).toEqual(["a"]);
      expect(inside[0]?.getAttribute("href")).toBe("https://example.com/run");
    });

    it.each(Object.entries(pages))("comes after the schedule's own time on the %s", (_, draw) => {
      const text = textOf(draw({ note: NOTE }));
      expect(text.indexOf("11-30（一）10:00")).toBeGreaterThanOrEqual(0);
      expect(text.indexOf("digest.sh")).toBeGreaterThan(text.indexOf("11-30（一）10:00"));
    });

    it.each(Object.entries(pages))("adds nothing to the %s without one", (_, draw) => {
      const shown = draw({});
      expect(noteOf(shown)).toEqual([]);
      expect(textOf(shown)).not.toContain("備註");
    });
  });

  it("has no clear button without an end date", () => {
    const shown = section({});
    expect(textOf(shown)).toContain("接下來：11-30（一）10:00");
    expect(textOf(shown)).not.toContain("為止");
    expect(buttons(shown)).not.toContain("清除結束日期");
  });

  it("offers a schedule only to a topic in 暫緩 that has none", () => {
    const without = (topic: { queue?: string; status?: string }, open: string[] = []) => {
      const view: View = structuredClone(base);
      view.schedules.series = [];
      Object.assign(view.topics[id] ?? {}, topic);
      const page = { view, drafts: new Map(), open: new Set(open), filter: NO_FILTER };
      const actions = { send: vi.fn(), draft: vi.fn(), toggle: vi.fn() } as unknown as Actions;
      return topicSchedule(page as unknown as Page, view, actions, id) as unknown as FakeElement;
    };
    expect(textOf(without({ queue: "normal", status: "active" }))).toContain(
      "要加排程，先把議題移到「暫緩」",
    );
    expect(without({ queue: "later", status: "archived" })).toBeNull();
    expect(buttons(without({ queue: "later", status: "active" }))).toEqual(["加排程…"]);
    const form = without({ queue: "later", status: "active" }, [`schedule-form:${id}`]);
    expect(buttons(form)).toContain("建立排程");
    const view: View = structuredClone(base);
    expect(topicSchedule({} as Page, view, {} as Actions, "no-such-topic")).toBeNull();
  });
});

function markedView(recurring: unknown): View {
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
    const line = topicRecurring(markedView(mark), { open } as unknown as Actions, "weekly");
    const all = elements(line);
    expect(all.map((element) => element.getAttribute("data-section"))).toContain("recurring");
    expect(textOf(all[0]!)).toBe("由議題「每日整理」跑（每週一）");
    const link = all.find((element) => element.tagName === "button");
    link?.click();
    expect(open).toHaveBeenCalledWith("daily");
  });

  it("says when the runner is gone, with nothing to open", () => {
    const mark = { kind: "schedule", id: "s-old", cadence_text: null, at: "T" };
    const all = elements(topicRecurring(markedView(mark), {} as Actions, "weekly"));
    expect(textOf(all[0]!)).toBe("由排程 s-old跑 排程已不在");
    expect(all.filter((element) => element.tagName === "button")).toEqual([]);
    expect(
      all.filter((element) => element.getAttribute("class") === "pill warn").map(textOf),
    ).toEqual(["排程已不在"]);
  });

  it("is nothing for a topic no other job runs, or one the board does not have", () => {
    expect(topicRecurring(markedView(null), {} as Actions, "weekly")).toBeNull();
    expect(topicRecurring(markedView(null), {} as Actions, "nope")).toBeNull();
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
      ...markedView(recurring),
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
