import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stubDocument, textOf } from "./fake-dom.test-helper.js";
import type { FakeElement } from "./fake-dom.test-helper.js";
import { NO_FILTER } from "./filter.js";
import { liveSizeView } from "./live-size.test-helper.js";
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
