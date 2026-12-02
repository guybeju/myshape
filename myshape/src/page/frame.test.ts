import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS, MISSED_MODES, RANGES, RT_VALUES } from "#board/schedules.js";
import { byClass, elements, stubDocument, textOf } from "./fake-dom.test-helper.js";
import type { FakeElement } from "./fake-dom.test-helper.js";
import { frame } from "./frame.js";
import { TABS } from "./filter.js";
import type { Tab } from "./filter.js";
import type { Child } from "./dom.js";
import type { Actions, Page, View } from "./state.js";

const NOW = Date.parse("2026-12-01T12:00:00Z");

/**
 * A board with a topic in each queue, a scheduled one with an occurrence
 * open, an archived one, and one home's metrics.
 */
function board(): View {
  const topic = (name: string, status = "confirmed"): unknown => ({
    name,
    goal: `${name} 的目標`,
    status,
    close_reason: null,
    created_at: "2026-11-01T00:00:00Z",
  });
  return {
    topics: {
      web: topic("Web"),
      docs: topic("Docs"),
      parked: topic("Parked"),
      weekly: topic("Weekly"),
      old: topic("Old", "archived"),
    },
    queues: { high: ["web"], normal: ["docs"], later: ["parked", "weekly"] },
    agents: [],
    holds: [],
    todos: [],
    closed_todos: [],
    closed_decisions: [],
    updates: [],
    turns: [],
    idle: [],
    stalls: [],
    queued: [],
    questions: [],
    summaries: [],
    writes: [],
    snoozes: [],
    homes: [],
    aggregator: { connected: true, confirm: [], binding: null },
    hashtags: {
      views: [],
      topics: {},
      hashtags: [],
      recent: [],
      settings: {},
      locked: [],
      over: [],
    },
    lifecycle: { settings: [] },
    metrics: [
      {
        home: "main",
        problem: null,
        dropped: 0,
        first_drop: null,
        groups: [
          {
            id: "claude",
            label: "Claude",
            state: "ok",
            note: "",
            next_reset: null,
            items: [
              {
                id: "five",
                group: "claude",
                label: "5 小時",
                value: 37,
                unit: "%",
                resets_at: null,
                measured_at: new Date(NOW).toISOString(),
                severity: "normal",
                stale_after_s: 900,
                age_s: 0,
                stale: null,
                reset_passed: false,
              },
            ],
          },
        ],
      },
    ],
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
      now: [
        {
          key: "o1",
          series: "s1",
          topic: "weekly",
          title: "Weekly",
          at: NOW,
          local: "12-01（二）20:00",
          state: "upcoming",
          rt: "none",
          taken_local: null,
          note: null,
          closes_by: NOW + 3_600_000,
          closes_local: "12-01（二）21:00",
        },
      ],
      recent: [],
      settings: { all_paused: false },
    },
  } as unknown as View;
}

function page(tab: Tab, view: View | null = board()): Page {
  return {
    view,
    tab,
    segment: "high",
    order: "priority",
    filter: { any: [], none: [], untagged: false, text: "", view: null },
    pending: new Map(),
    drafts: new Map(),
    editing: new Set(),
    open: new Set(),
    panel: null,
    notice: null,
    down: false,
    tokenBad: false,
    tagPanel: null,
    schedulePanel: null,
  } as unknown as Page;
}

const actions = {} as Actions;

function draw(tab: Tab, hash = "", with_: Actions = actions): Child {
  vi.stubGlobal("location", { hash, hostname: "127.0.0.1" });
  return frame(page(tab), with_);
}

const paneOf = (all: Child, tab: Tab): FakeElement =>
  elements(all).find((element) => element.getAttribute("data-pane") === tab)!;

const named = (root: FakeElement, key: string, value: string): FakeElement[] =>
  elements(root).filter((element) => element.getAttribute(key) === value);

describe("the home page's frame", () => {
  beforeEach(() => {
    stubDocument();
    vi.spyOn(Date, "now").mockReturnValue(NOW);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("draws 用量 once, in the header, whatever tab is chosen", () => {
    for (const tab of TABS) {
      const all = draw(tab);
      const spots = byClass(all, "usage-spot");
      expect(spots.length).toBe(1);
      expect(spots[0]?.tagName).toBe("details");
      const header = elements(all).find((element) => element.tagName === "header")!;
      expect(byClass(header, "usage-spot")).toEqual(spots);
      expect(byClass(all, "usage").length).toBe(1);
      expect(textOf(spots[0]!.childNodes[0]!)).toBe("用量5 小時 37%");
    }
  });

  it("leaves 用量 off a topic page and off a page with no board yet", () => {
    expect(byClass(draw("wait", "#/topic/web"), "usage-spot")).toEqual([]);
    vi.stubGlobal("location", { hash: "", hostname: "127.0.0.1" });
    expect(byClass(frame(page("wait", null), actions), "usage-spot")).toEqual([]);
  });

  it("puts 現在, every schedule card and the schedule line in the 排程 tab, and nowhere else", () => {
    const all = draw("schedules");
    const schedules = paneOf(all, "schedules");
    expect(named(schedules, "data-bar", "schedules").length).toBe(1);
    expect(textOf(named(schedules, "data-strip", "now")[0]!)).toContain("Weekly");
    expect(textOf(named(schedules, "data-column", "schedules")[0]!)).toContain("Weekly");
    for (const tab of TABS.filter((entry) => entry !== "schedules")) {
      const pane = paneOf(all, tab);
      expect(named(pane, "data-bar", "schedules")).toEqual([]);
      expect(named(pane, "data-strip", "now")).toEqual([]);
      expect(named(pane, "data-column", "schedules")).toEqual([]);
    }
  });

  it("puts the hashtag line, the deadline settings and 已封存 in 更多, without 用量 or the schedule line", () => {
    const topic = vi.fn();
    const all = draw("more", "", { topic } as unknown as Actions);
    const more = paneOf(all, "more");
    expect(named(more, "data-bar", "hashtags").length).toBe(1);
    expect(byClass(more, "usage")).toEqual([]);
    expect(named(more, "data-bar", "schedules")).toEqual([]);
    const [archived] = named(more, "data-key", "archived");
    expect(textOf(archived!.childNodes[0]!)).toBe("已封存 1");
    expect(textOf(archived!)).toContain("Old");
    elements(archived)
      .find((element) => element.tagName === "button" && textOf(element) === "重開（放「一般」）")
      ?.click();
    expect(topic).toHaveBeenCalledWith("reopen", { id: "old" });
    expect(named(paneOf(all, "queue"), "data-key", "archived")).toEqual([]);
  });
});

describe("the 排程 tab's line and list", () => {
  beforeEach(() => {
    stubDocument();
    vi.spyOn(Date, "now").mockReturnValue(NOW);
    vi.stubGlobal("location", { hash: "", hostname: "127.0.0.1" });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** The 排程 pane of a board `change` adjusts, drawn with `actions`. */
  function schedulesPane(change: (view: View, at: Page) => void, with_: Actions = actions) {
    const at = page("schedules");
    change(at.view!, at);
    return paneOf(frame(at, with_), "schedules");
  }

  const buttons = (pane: FakeElement): FakeElement[] =>
    elements(pane).filter((element) => element.tagName === "button");

  it("says 沒有排程 only when no schedule is listed", () => {
    const none = schedulesPane((view) => {
      view.schedules.series = [];
    });
    expect(textOf(named(none, "data-column", "schedules")[0]!)).toContain("沒有排程。");
    const one = schedulesPane(() => undefined);
    expect(textOf(named(one, "data-column", "schedules")[0]!)).not.toContain("沒有排程。");
  });

  it("offers the agent's recent changes only when there are some, and opens or closes them", () => {
    const setSchedulePanel = vi.fn();
    const recent = (count: number) => (view: View) => {
      view.schedules.recent = Array.from({ length: count }, () => ({})) as never;
    };
    const texts = (pane: FakeElement): string[] => buttons(pane).map(textOf);
    expect(texts(schedulesPane(recent(0)))).not.toContain("aggregator 最近改了 0 筆排程");
    const pane = schedulesPane(recent(2), { setSchedulePanel } as unknown as Actions);
    buttons(pane)
      .find((button) => textOf(button) === "aggregator 最近改了 2 筆排程")
      ?.click();
    expect(setSchedulePanel).toHaveBeenLastCalledWith("recent");
    expect(textOf(pane)).not.toContain("最近的排程改動");
  });

  it("opens and closes 排程設定", () => {
    const setSchedulePanel = vi.fn();
    const click = (panel: Page["schedulePanel"]): void => {
      const pane = schedulesPane(
        (view, at) => {
          view.schedules.settings = { ...DEFAULT_SETTINGS };
          view.schedules.defaults = { ...DEFAULT_SETTINGS };
          Object.assign(view.schedules, {
            ranges: RANGES,
            missed_modes: MISSED_MODES,
            rt_values: RT_VALUES,
          });
          at.schedulePanel = panel;
        },
        { setSchedulePanel } as unknown as Actions,
      );
      buttons(pane)
        .find((button) => textOf(button) === "排程設定")
        ?.click();
    };
    click(null);
    expect(setSchedulePanel).toHaveBeenLastCalledWith("settings");
    click("settings");
    expect(setSchedulePanel).toHaveBeenLastCalledWith(null);
  });

  it("pauses everything, or says it is paused and resumes", () => {
    const send = vi.fn();
    const pressed = (paused: boolean): string => {
      const pane = schedulesPane(
        (view) => {
          view.schedules.settings.all_paused = paused;
        },
        { send } as unknown as Actions,
      );
      const button = buttons(pane).find((entry) =>
        ["全部暫停", "全部恢復"].includes(textOf(entry)),
      );
      button?.click();
      return `${textOf(button!)}|${textOf(pane).includes("所有排程暫停中")}`;
    };
    expect(pressed(false)).toBe("全部暫停|false");
    expect(send).toHaveBeenLastCalledWith("schedules/pause-all", { paused: true });
    expect(pressed(true)).toBe("全部恢復|true");
    expect(send).toHaveBeenLastCalledWith("schedules/pause-all", { paused: false });
  });
});

describe("the header's 篩選", () => {
  beforeEach(() => {
    stubDocument();
    vi.spyOn(Date, "now").mockReturnValue(NOW);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("is on the home page only", () => {
    const filters = (hash: string): number =>
      elements(draw("wait", hash)).filter(
        (element) => element.getAttribute("data-open") === "filter-panel",
      ).length;
    expect(filters("")).toBe(1);
    expect(filters("#/topic/web")).toBe(0);
    vi.stubGlobal("location", { hash: "", hostname: "127.0.0.1" });
    const loading = elements(frame(page("wait", null), actions));
    expect(
      loading.filter((element) => element.getAttribute("data-open") === "filter-panel"),
    ).toEqual([]);
  });
});

describe("a program waiting for confirmation", () => {
  beforeEach(() => {
    stubDocument();
    vi.spyOn(Date, "now").mockReturnValue(NOW);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const reasonFor = (program: string): string => {
    const view = board();
    const sha256 = "a".repeat(64);
    view.aggregator = {
      ...view.aggregator,
      confirm: [{ path: program, sha256, roles: ["feed", "deliver"] }],
    };
    vi.stubGlobal("location", { hash: "", hostname: "127.0.0.1" });
    return textOf(byClass(frame(page("more", view), actions), "program-confirm")[0]!);
  };

  it("says why: not the commit's bin/ file, or on Windows that every program is confirmed", () => {
    expect(reasonFor("/opt/agg/feed")).toContain(
      "這支程式不是看板程式目錄 bin/ 裡、和 commit 相同的檔，要你確認一次才會執行。",
    );
    for (const program of ["C:/agg/feed.mjs", "D:\\agg\\feed.exe"]) {
      const reason = reasonFor(program);
      expect(reason).toContain("Windows 上看板執行的每一支程式都要你確認一次才會執行。");
      expect(reason).not.toContain("bin/");
    }
  });
});
