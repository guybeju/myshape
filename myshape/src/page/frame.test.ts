import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_SETTINGS,
  END_NOTICE_MODES,
  MISSED_MODES,
  RANGES,
  RT_VALUES,
} from "#board/schedules.js";
import { WINDOWS_PATH } from "#board/binding.js";
import { FakeElement, byClass, elements, stubDocument, textOf } from "./fake-dom.test-helper.js";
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
    machines: {
      problem: null,
      note: "",
      stale_after_s: 120,
      score_stale_after_s: 691_200,
      dropped: [],
      machines: [],
    },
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
          until: null,
          note: null,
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
      parts_by_topic: {},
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

beforeEach(() => {
  stubDocument();
  vi.spyOn(Date, "now").mockReturnValue(NOW);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the home page's frame", () => {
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

  it("has the header's 篩選 on the home page only", () => {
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

describe("a program waiting for the captain's confirmation", () => {
  const PROGRAM = { path: "/opt/agg/plain", sha256: "ab".repeat(32), roles: ["feed", "deliver"] };
  const KEY = `program:${PROGRAM.path}`;

  /**
   * A page on `tab` at `hash` with nothing connected and one program to
   * confirm, opened by `hostname`; `asked` when its first step was pressed.
   */
  function waiting(
    tab: Tab,
    {
      hash = "",
      hostname = "127.0.0.1",
      asked = false,
    }: { hash?: string; hostname?: string; asked?: boolean } = {},
  ): Page {
    vi.stubGlobal("location", { hash, hostname });
    const at = page(tab);
    at.view!.aggregator = {
      connected: false,
      unavailable: "deliver 的程式要先在頁面上確認才會執行",
      confirm: [PROGRAM],
      binding: { name: "plain" },
    } as unknown as View["aggregator"];
    if (asked) at.pending.set(KEY, { confirm: "c", expires_at: 0 } as never);
    return at;
  }

  /** The frame's own elements, header to main, without what is inside them. */
  const top = (all: Child): FakeElement[] =>
    Array.isArray(all) ? all.flatMap(top) : all instanceof FakeElement ? [all] : [];

  const OFFER = `要接上 plain，看板得在讀取與送出時執行 ${PROGRAM.path}。這支程式不是看板程式目錄 bin/ 裡、和 commit 相同的檔，要你確認一次才會執行。`;

  it("is offered right below the not-connected note, as a note, on every tab and on a topic page", () => {
    const shapes = (all: Child): string[] =>
      top(all).map((element) => `${element.tagName}.${element.className}`);
    const expected = ["header.", "p.note not-connected", "p.note program-confirm", "main."];
    for (const tab of TABS) {
      const all = frame(waiting(tab), actions);
      expect(shapes(all)).toEqual(expected);
      expect(textOf(byClass(all, "program-confirm")[0]!)).toBe(`${OFFER}確認…`);
      expect(byClass(all, "banner")).toEqual([]);
      for (const pane of TABS) expect(byClass(paneOf(all, pane), "program-confirm")).toEqual([]);
    }
    expect(shapes(frame(waiting("wait", { hash: "#/topic/web" }), actions))).toEqual(expected);
  });

  it("asks the board for the first step, then shows the second in the same place", () => {
    const ask = vi.fn();
    const first = frame(waiting("queue"), { ask } as unknown as Actions);
    elements(first)
      .find((element) => element.tagName === "button" && textOf(element) === "確認…")
      ?.click();
    expect(ask).toHaveBeenCalledWith(KEY, "programs/confirm", { role: "feed" });
    const confirm = vi.fn();
    const second = top(frame(waiting("queue", { asked: true }), { confirm } as unknown as Actions));
    expect(second.map((element) => element.className)).toEqual([
      "",
      "note not-connected",
      "confirm",
      "",
    ]);
    expect(textOf(second[2]!)).toBe(
      `確定讓看板在每次讀取與送出時執行 ${PROGRAM.path} 嗎？確認的是它現在的內容（SHA-256 ${PROGRAM.sha256}）與 config/myshape-aggregator.json 現在的內容；之後兩者有一個改了，看板就不執行，再問你一次。確定執行取消`,
    );
    elements(second[2])
      .find((element) => element.tagName === "button" && textOf(element) === "確定執行")
      ?.click();
    expect(confirm).toHaveBeenCalledWith(KEY);
  });

  it("by the remote name says where to confirm instead of offering 確認…", () => {
    const all = frame(waiting("more", { hostname: "board.example" }), actions);
    const [offer] = byClass(all, "program-confirm");
    expect(textOf(offer!)).toBe(`${OFFER}只能在 PC 上確認：在 PC 的瀏覽器打開看板再按「確認…」。`);
    expect(
      elements(all).filter(
        (element) => element.tagName === "button" && textOf(element).startsWith("確認"),
      ),
    ).toEqual([]);
  });

  it("on Windows says every program is confirmed, not the bin/ reason", () => {
    for (const path of ["C:/agg/feed.mjs", "D:\\agg\\feed.exe"]) {
      const at = waiting("queue");
      (at.view!.aggregator as unknown as { confirm: unknown[] }).confirm = [{ ...PROGRAM, path }];
      const reason = textOf(byClass(frame(at, actions), "program-confirm")[0]!);
      expect(reason).toContain(
        `執行 ${path}。Windows 上看板執行的每一支程式都要你確認一次才會執行。`,
      );
      expect(reason).not.toContain("bin/");
    }
  });

  it("gives the Windows reason exactly for the paths the board's WINDOWS_PATH takes", () => {
    const samples = [
      "C:/agg/feed.mjs",
      "d:\\agg\\feed.exe",
      "/opt/agg/feed",
      "\\\\host\\share\\feed.exe",
      "\\agg\\feed.exe",
      "C:feed.mjs",
      "C:/agg/notes.txt:x.exe",
    ];
    for (const path of samples) {
      const at = waiting("queue");
      (at.view!.aggregator as unknown as { confirm: unknown[] }).confirm = [{ ...PROGRAM, path }];
      const reason = textOf(byClass(frame(at, actions), "program-confirm")[0]!);
      expect(reason.includes("Windows 上看板執行的每一支程式"), path).toBe(WINDOWS_PATH.test(path));
    }
  });

  it("is not there, nor the note, while connected with nothing to confirm", () => {
    const all = draw("wait");
    expect(byClass(all, "program-confirm")).toEqual([]);
    expect(byClass(all, "not-connected")).toEqual([]);
  });
});

describe("the 排程 tab's line and list", () => {
  beforeEach(() => {
    vi.stubGlobal("location", { hash: "", hostname: "127.0.0.1" });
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

  /** The 排程 pane's schedule cards when `waiting` of the schedules on `topics` wait for 啟用. */
  function scheduleCards(topics: string[], waiting: string[], with_: Actions = actions) {
    const pane = schedulesPane((view) => {
      const [first] = view.schedules.series;
      view.schedules.series = topics.map((topic) => ({
        ...first!,
        id: topic,
        topic,
        rings: !waiting.includes(topic),
        awaiting_enable: waiting.includes(topic),
      }));
    }, with_);
    return elements(pane).filter((element) => element.getAttribute("data-schedule") !== null);
  }

  it("has the topic page's 啟用 on a card waiting for it, and sends the same", () => {
    const send = vi.fn();
    const [waiting, other] = scheduleCards(["weekly", "parked"], ["weekly"], {
      send,
    } as unknown as Actions);
    expect(textOf(waiting!)).toContain("等你按啟用");
    expect(buttons(waiting!).map(textOf)).toEqual(["☰", "✎", "Weekly", "啟用（並把它標成看過）"]);
    buttons(waiting!)
      .find((button) => textOf(button) === "啟用（並把它標成看過）")
      ?.click();
    expect(send).toHaveBeenCalledWith("schedules/seen", {});
    expect(buttons(other!).map(textOf)).toEqual(["☰", "✎", "Parked"]);
    expect(byClass(other!, "btns")).toEqual([]);
  });

  it("says 啟用 enables every waiting schedule, an archived topic's too, which has no card", () => {
    const both = scheduleCards(["weekly", "parked"], ["weekly", "parked"]);
    for (const card of both)
      expect(buttons(card).map(textOf).slice(3)).toEqual([
        "啟用（aggregator 建的 2 筆新排程會一起啟用，並標成看過）",
      ]);
    const archived = scheduleCards(["weekly", "old"], ["weekly", "old"]);
    expect(archived.map((card) => card.getAttribute("data-schedule"))).toEqual(["weekly"]);
    expect(buttons(archived[0]!).map(textOf).slice(3)).toEqual([
      "啟用（aggregator 建的 2 筆新排程會一起啟用，並標成看過）",
    ]);
  });

  it("under a filter counts on its tab every schedule waiting for 啟用, and names the hidden ones", () => {
    const at = page("schedules");
    const [first] = at.view!.schedules.series;
    at.view!.schedules.series = ["weekly", "parked"].map((topic) => ({
      ...first!,
      id: topic,
      topic,
      rings: false,
      awaiting_enable: true,
    }));
    const drawn = (text: string): [string, string[], string] => {
      at.filter = { ...at.filter, text };
      const all = frame(at, actions);
      const tab = elements(all).find(
        (element) =>
          element.tagName === "button" && element.getAttribute("data-tab") === "schedules",
      )!;
      const cards = elements(paneOf(all, "schedules")).filter(
        (element) => element.getAttribute("data-schedule") !== null,
      );
      const owed = byClass(all, "owed")[0];
      return [
        textOf(tab),
        cards.map((card) => card.getAttribute("data-schedule")!),
        owed === undefined ? "" : textOf(owed),
      ];
    };
    expect(drawn("")).toEqual(["排程2", ["weekly", "parked"], ""]);
    expect(drawn("Weekly")).toEqual([
      "排程2",
      ["weekly"],
      "這個篩選之外還有：等你決定 0、等你按啟用 1",
    ]);
    expect(drawn("Docs")).toEqual(["排程2", [], "這個篩選之外還有：等你決定 0、等你按啟用 2"]);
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
            end_notice_modes: END_NOTICE_MODES,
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

  it("offers the end notice and the history length in 排程設定", () => {
    const send = vi.fn();
    const pane = schedulesPane(
      (view, at) => {
        view.schedules.settings = { ...DEFAULT_SETTINGS };
        view.schedules.defaults = { ...DEFAULT_SETTINGS };
        Object.assign(view.schedules, {
          ranges: RANGES,
          missed_modes: MISSED_MODES,
          end_notice_modes: END_NOTICE_MODES,
          rt_values: RT_VALUES,
        });
        at.schedulePanel = "settings";
      },
      { send } as unknown as Actions,
    );
    const text = textOf(pane);
    expect(text).toContain("沒人接或接了沒結束、時間到結束的場次");
    expect(text).toContain("每筆排程留幾場紀錄");
    expect(text).toContain("10 場");
    const choice = elements(pane).find(
      (element) => element.tagName === "select" && textOf(element) === "送一則通知只記錄",
    );
    choice?.listeners.get("change")?.({ target: { value: "record" } });
    expect(send).toHaveBeenLastCalledWith("schedules/settings", { end_notice: "record" });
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
