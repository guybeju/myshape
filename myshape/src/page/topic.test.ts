import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { byClass, elements, stubDocument, textOf } from "./fake-dom.test-helper.js";
import type { FakeElement } from "./fake-dom.test-helper.js";
import { NO_FILTER } from "./filter.js";
import { liveSizeView } from "./live-size.test-helper.js";
import type { AgentView } from "#board/view.js";
import type { Actions, Page, View } from "./state.js";
import { topicPage } from "./topic.js";

describe("a topic page's updates", () => {
  beforeEach(() => {
    stubDocument();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const view = liveSizeView();
  const id = view.updates.find((update) => update.topic !== null)?.topic ?? "";
  const pageFor = (updatesOf: string | null): Page => ({
    view,
    down: false,
    tokenBad: false,
    drafts: new Map(),
    pending: new Map(),
    editing: new Set(),
    panel: null,
    notice: null,
    filter: NO_FILTER,
    tab: "wait",
    segment: "high",
    order: "priority",
    tagPanel: null,
    schedulePanel: null,
    open: new Set(),
    reports: new Map(),
    updatesOf,
    sending: 0,
  });
  const text = (updatesOf: string | null): string =>
    [topicPage(pageFor(updatesOf), view, {} as Actions, id)]
      .flat()
      .map((node) => textOf(node as unknown as FakeElement))
      .join("");

  it("say they are on their way while the page holds another topic's, and show none of them", () => {
    expect(id).not.toBe("");
    for (const other of [null, "", "another-topic"]) {
      expect(text(other)).toContain("更新載入中…");
      expect(text(other)).not.toContain("還沒有更新");
    }
  });

  it("are listed once the board's reply holds this topic's", () => {
    const shown = text(id);
    expect(shown).not.toContain("更新載入中…");
    const update = view.updates.find((entry) => entry.topic === id);
    expect(shown).toContain(update?.text ?? "missing");
  });
});

describe("a topic page's workers", () => {
  beforeEach(() => {
    stubDocument();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const base = liveSizeView();
  const id = base.updates.find((update) => update.topic !== null)?.topic ?? "";
  const worker = (extra: Partial<AgentView>): AgentView => ({
    home: "main",
    task: "t-main",
    kind: "worker",
    light: "working",
    state: "working",
    detail: "見 https://example.com/pr/7。",
    topic: id,
    unsorted_reason: null,
    updated_at: null,
    stale: false,
    unstarted: false,
    finished: false,
    ...extra,
  });
  const agents = [
    worker({}),
    worker({ home: "second", task: "t-second", updated_at: Date.UTC(2026, 11, 10), stale: true }),
  ];
  const view = { ...base, agents };
  const page = { view, drafts: new Map(), pending: new Map(), editing: new Set(), open: new Set() };
  const cards = (): FakeElement[] => {
    return elements(topicPage(page as unknown as Page, view, {} as Actions, id)).filter(
      (element) =>
        element.className === "card" &&
        agents.some((agent) => textOf(element).includes(agent.task)),
    );
  };

  it("show each worker's status with its addresses as links, and how a message reaches it", () => {
    const [main, second] = cards();
    expect(textOf(main as FakeElement)).toContain("working 見 https://example.com/pr/7。");
    expect(textOf(main as FakeElement)).toContain("直送");
    expect(textOf(main as FakeElement)).not.toContain("資料過期");
    expect(textOf(main as FakeElement)).not.toContain("最後更新");
    const link = elements(main).find((element) => element.tagName === "a");
    expect(link?.getAttribute("href")).toBe("https://example.com/pr/7");
    expect(textOf(second as FakeElement)).toContain("經 second 轉達");
    expect(textOf(second as FakeElement)).toContain("資料過期");
    expect(textOf(second as FakeElement)).toContain("最後更新");
    expect(textOf(second as FakeElement)).toContain("「已送達」只代表訊息到了轉達的 second");
  });
});

describe("the page of a topic another schedule reports on", () => {
  beforeEach(() => {
    stubDocument();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("shows who runs it, when it is marked, and the parts reported on it", () => {
    const view = liveSizeView();
    const [id = "", runner = ""] = Object.keys(view.topics);
    const topic = view.topics[id];
    if (topic === undefined) throw new Error("the fixture has no topic");
    topic.recurring = {
      kind: "topic",
      id: runner,
      cadence_text: "每週一",
      at: "T",
    };
    const part = {
      n: 1,
      name: "週報",
      outcome: "done" as const,
      note: null,
      link: null,
      report: false,
      topic: id,
    };
    view.schedules.parts_by_topic = {
      [id]: [
        {
          series: "daily",
          title: "每天的整理",
          topic: runner,
          key: "daily:20261130T0200Z",
          local: "11-30（一）10:00",
          outcome: "done",
          part,
        },
      ],
    };
    const page = {
      view,
      drafts: new Map(),
      pending: new Map(),
      editing: new Set(),
      open: new Set(),
      filter: NO_FILTER,
      updatesOf: id,
    } as unknown as Page;
    const shown = [topicPage(page, view, {} as Actions, id)]
      .flat()
      .map((node) => textOf(node as unknown as FakeElement))
      .join("");
    expect(shown).toContain(`由議題「${view.topics[runner]?.name ?? ""}」跑（每週一）`);
    expect(shown).toContain("別的排程回報的子項目每天的整理 11-30（一）10:00：做完 週報");
  });
});

describe("getting about on a topic's page", () => {
  beforeEach(() => {
    stubDocument();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const view = liveSizeView();
  const [id = ""] = Object.keys(view.topics);
  const pageOf = (of: View, actions: Partial<Actions>, topic: string): FakeElement[] => {
    const page = {
      view: of,
      drafts: new Map(),
      pending: new Map(),
      editing: new Set(),
      open: new Set(),
      filter: NO_FILTER,
      updatesOf: topic,
    } as unknown as Page;
    return [topicPage(page, of, actions as Actions, topic)].flat() as unknown as FakeElement[];
  };
  const buttons = (actions: Partial<Actions>, topic: string): FakeElement[] =>
    pageOf(view, actions, topic)
      .flatMap((node) => elements(node))
      .filter((element) => element.tagName === "button");
  const press = (all: FakeElement[], words: string): void => {
    const button = all.find((element) => textOf(element).includes(words));
    if (button === undefined) throw new Error(`no button says ${words}`);
    button.click();
  };

  it("goes back to the home page, also from a topic the board does not have", () => {
    const open = vi.fn();
    press(buttons({ open }, id), "← 回首頁");
    expect(open.mock.calls).toEqual([[null]]);
    const unknown = buttons({ open }, "no-such-topic");
    expect(unknown.map(textOf)).toEqual(["回首頁"]);
    press(unknown, "回首頁");
    expect(open.mock.calls).toEqual([[null], [null]]);
  });

  it("sends the message box's text about this topic", () => {
    const message = vi.fn();
    press(buttons({ message }, id), "送給 ");
    expect(message.mock.calls).toEqual([[id, `message:${id}`]]);
  });

  it("lists under the message box this topic's messages and notices, and nothing else", () => {
    const [, other = ""] = Object.keys(view.topics);
    const write = (kind: string, topic: string, text: string) => ({
      id: text,
      kind,
      topic,
      text,
      state: "delivered",
      error: null,
      attempt: 1,
      created_at: 1,
    });
    const writes = [
      write("message", id, "這裡的訊息"),
      write("notice", id, "這裡的通知"),
      write("answer", id, "這裡的答覆"),
      write("message", other, "別處的訊息"),
    ];
    const shown = pageOf({ ...view, writes } as unknown as View, {}, id)
      .flatMap((node) => byClass(node, "wr"))
      .map(textOf);
    expect(shown).toHaveLength(2);
    expect(shown.join("")).toContain("這裡的訊息");
    expect(shown.join("")).toContain("這裡的通知");
  });
});
