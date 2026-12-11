import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { draftInput, topicName, writePill } from "./fields.js";
import { stubDocument, textOf } from "./fake-dom.test-helper.js";
import type { FakeElement } from "./fake-dom.test-helper.js";
import type { Actions, Page, View, WriteView } from "./state.js";

const VIEW = { topics: { billing: { name: "帳務" } } } as unknown as View;

describe("a topic's name", () => {
  it("is its name, its id when the view does not hold it, and 未分類 for no topic", () => {
    expect(topicName(VIEW, "billing")).toBe("帳務");
    expect(topicName(VIEW, "gone")).toBe("gone");
    expect(topicName(VIEW, null)).toBe("未分類");
  });
});

function recorder(): { actions: Actions; drafts: [string, string][] } {
  const drafts: [string, string][] = [];
  const actions = { draft: (key: string, text: string) => drafts.push([key, text]) };
  return { actions: actions as unknown as Actions, drafts };
}

function pageWith(drafts: [string, string][]): Page {
  return { drafts: new Map(drafts) } as unknown as Page;
}

function fire(box: HTMLElement, type: string, event: unknown): void {
  (box as unknown as FakeElement).listeners.get(type)?.(event);
}

describe("a box whose text survives redraws", () => {
  beforeEach(() => stubDocument());
  afterEach(() => vi.unstubAllGlobals());

  it("shows the draft kept under its key, or nothing when there is none", () => {
    const { actions } = recorder();
    const kept = draftInput(pageWith([["k", "寫到一半"]]), actions, "k", "說點什麼");
    expect((kept as unknown as { value: string }).value).toBe("寫到一半");
    expect(kept.getAttribute("data-key")).toBe("k");
    expect(kept.getAttribute("placeholder")).toBe("說點什麼");
    const empty = draftInput(pageWith([["other", "別的"]]), actions, "k", "說點什麼");
    expect((empty as unknown as { value: string }).value).toBe("");
  });

  it("keeps what is typed as the draft, and calls onEnter on Enter only", () => {
    const { actions, drafts } = recorder();
    const entered = vi.fn();
    const box = draftInput(pageWith([]), actions, "k", "", entered);
    fire(box, "input", { target: { value: "好" } });
    expect(drafts).toEqual([["k", "好"]]);
    fire(box, "keydown", { key: "a" });
    expect(entered).not.toHaveBeenCalled();
    fire(box, "keydown", { key: "Enter" });
    expect(entered).toHaveBeenCalledTimes(1);
  });

  it("does nothing on Enter when it has no onEnter", () => {
    const box = draftInput(pageWith([]), recorder().actions, "k", "");
    expect(() => fire(box, "keydown", { key: "Enter" })).not.toThrow();
  });
});

describe("a write's pill", () => {
  beforeEach(() => stubDocument());
  afterEach(() => vi.unstubAllGlobals());

  it("names a known state in the page's words, and shows an unknown one as it is", () => {
    const pill = (state: string): FakeElement =>
      writePill({ state } as WriteView) as unknown as FakeElement;
    expect(textOf(pill("failed"))).toBe("失敗");
    expect(pill("failed").className).toBe("pill");
    expect(textOf(pill("odd"))).toBe("odd");
  });
});
