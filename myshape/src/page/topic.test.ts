import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { elements, stubDocument, textOf } from "./fake-dom.test-helper.js";
import type { FakeElement } from "./fake-dom.test-helper.js";
import { NO_FILTER } from "./filter.js";
import { liveSizeView } from "./live-size.test-helper.js";
import type { AgentView } from "#board/view.js";
import type { Actions, Page } from "./state.js";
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
