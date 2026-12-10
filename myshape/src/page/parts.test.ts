import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HoldView, TodoView, UpdateView } from "#board/view.js";
import { startRender } from "./dom.js";
import { FakeElement, byClass, outline, stubDocument, textOf } from "./fake-dom.test-helper.js";
import type { FakeNode } from "./fake-dom.test-helper.js";
import { fileMenu, holdCard, ledgerLabel, todoCard } from "./parts.js";
import type { Actions, Page, View } from "./state.js";

function line(event: string, extra: Partial<UpdateView> = {}): UpdateView {
  return {
    ts: 1,
    source: "ledger",
    home: "main",
    task: "t",
    event,
    text: "",
    pr: null,
    topic: "x",
    ...extra,
  };
}

describe("a ledger line's label", () => {
  it("says the summary has not come on a line the board marked, and nothing else otherwise", () => {
    expect(ledgerLabel(line("task.merged", { no_summary: true }))).toBe("已合併（還沒有摘要）");
    expect(ledgerLabel(line("task.pr_ready", { no_summary: true }))).toBe("PR 就緒（還沒有摘要）");
    expect(ledgerLabel(line("task.merged"))).toBe("已合併");
    expect(ledgerLabel(line("task.odd"))).toBe("task.odd");
    expect(ledgerLabel(line("task.status"))).toBe("");
    expect(ledgerLabel(line("task.merged", { source: "board", no_summary: true }))).toBe("");
  });
});

function hands(extra: Partial<TodoView> = {}): TodoView {
  return {
    task: "router-keys",
    title: "裝路由器金鑰",
    topic: "home",
    what: "把金鑰寫進路由器",
    guidance: "",
    commands: [],
    state: "open",
    reason: null,
    created_at: "T",
    ...extra,
  };
}

function card(todo: TodoView): string[] {
  const page = { pending: new Map() } as unknown as Page;
  const actions = {} as Actions;
  return outline(todoCard(page, {} as View, actions, todo, false) as unknown as FakeNode);
}

const BUTTONS = ["  div.btns", '    button "做完了"', '    button "不做了"'];

describe("a hands-on card", () => {
  beforeEach(() => {
    stubDocument();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("without steps shows the action, the guidance and then every command, as before", () => {
    expect(card(hands({ guidance: "先關 VPN。", commands: ["sudo a", "sudo b\n  --x"] }))).toEqual([
      "div.card todo",
      "  div.meta",
      '    span.note "router-keys"',
      '  b "裝路由器金鑰"',
      '  div "把金鑰寫進路由器"',
      '  div.guide "先關 VPN。"',
      "  div.cmd-row",
      '    pre.cmd "sudo a"',
      '    button "複製指令"',
      "  div.cmd-row",
      '    pre.cmd "sudo b\\n  --x"',
      '    button "複製指令"',
      ...BUTTONS,
    ]);
  });

  it("with steps follows each instruction with its own commands, in order, after the card's own", () => {
    const steps = [
      { text: "接上 USB。", commands: [] },
      { text: "寫入金鑰。", commands: ["sudo tee /etc/k", "  ls -l /etc/k  "] },
      { text: "重開機。", commands: ["sudo reboot"] },
    ];
    expect(card(hands({ guidance: "在家做。", commands: ["date"], steps }))).toEqual([
      "div.card todo",
      "  div.meta",
      '    span.note "router-keys"',
      '  b "裝路由器金鑰"',
      '  div "把金鑰寫進路由器"',
      '  div.guide "在家做。"',
      "  div.cmd-row",
      '    pre.cmd "date"',
      '    button "複製指令"',
      "  ol.steps",
      "    li",
      '      div "接上 USB。"',
      "    li",
      '      div "寫入金鑰。"',
      "      div.cmd-row",
      '        pre.cmd "sudo tee /etc/k"',
      '        button "複製指令"',
      "      div.cmd-row",
      '        pre.cmd "  ls -l /etc/k  "',
      '        button "複製指令"',
      "    li",
      '      div "重開機。"',
      "      div.cmd-row",
      '        pre.cmd "sudo reboot"',
      '        button "複製指令"',
      ...BUTTONS,
    ]);
  });
});

describe("a decision's confirmation step", () => {
  beforeEach(() => {
    stubDocument();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** The step's words while it waits until `expiresAt`. */
  function step(expiresAt: number): string {
    const key = "answer:main/t1";
    const pending = {
      path: "holds/answer",
      body: { answer: "好" },
      confirm: null,
      expiresAt,
      data: {},
    };
    const page = {
      pending: new Map([[key, pending]]),
      drafts: new Map(),
      view: null,
    } as unknown as Page;
    const hold = {
      home: "main",
      task: "t1",
      title: "合併嗎",
      question: "要合併嗎？",
      options: ["好"],
      live: true,
      on_answer: "release",
      on_answer_recorded: true,
    } as unknown as HoldView;
    const drawn = holdCard(page, {} as View, {} as Actions, hold, false);
    return byClass(drawn, "confirm").map(textOf).join("");
  }

  it("says how long it holds only once the board's code is here", () => {
    expect(step(Number.POSITIVE_INFINITY)).toContain("你的答覆：「好」");
    expect(step(Number.POSITIVE_INFINITY)).not.toMatch(/Infinity|秒有效/);
    expect(step(Date.now() + 60_000)).toContain("這次確認還有 60 秒有效。");
  });
});

describe("the menu that files a task under a topic", () => {
  beforeEach(() => {
    stubDocument();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const view = (names: Record<string, string>): View =>
    ({
      topics: Object.fromEntries(
        Object.entries(names).map(([id, name]) => [id, { name, goal: "", status: "confirmed" }]),
      ),
      queues: { high: Object.keys(names), normal: [], later: [] },
    }) as unknown as View;
  const target = { home: "main", task: "t1" };
  const menu = (shown: View, actions: Actions, task = target): FakeElement =>
    fileMenu(shown, actions, task, "歸併到…") as unknown as FakeElement;
  const choose = (element: FakeElement, value: string): void => {
    element.listeners.get("change")?.({ target: { value } });
  };
  const open = (element: FakeElement, how = "focus"): FakeElement => {
    element.listeners.get(how)?.({ target: element });
    return element;
  };

  it("holds only its prompt until it is opened, by pointer, mouse, keyboard or focus, then every topic once", () => {
    for (const how of ["focus", "pointerdown", "mousedown", "keydown"]) {
      startRender();
      const shown = menu(view({ a: "Alpha", b: "Beta" }), {} as Actions, {
        home: "main",
        task: how,
      });
      expect(textOf(shown)).toBe("歸併到…");
      expect(textOf(open(open(shown, how), "focus"))).toBe("歸併到…AlphaBeta");
      expect(
        shown.childNodes.map((option) => (option as unknown as { value: string }).value),
      ).toEqual(["", "a", "b"]);
    }
  });

  it("is the same element on the next render while the topics are the same, back on its prompt", () => {
    const actions = { tag: vi.fn() } as unknown as Actions;
    startRender();
    const first = menu(view({ a: "Alpha", b: "Beta" }), actions);
    (first as unknown as { value: string }).value = "b";
    startRender();
    const second = menu(view({ a: "Alpha", b: "Beta" }), actions);
    expect(second).toBe(first);
    expect((second as unknown as { value: string }).value).toBe("");
    expect(textOf(open(second))).toBe("歸併到…AlphaBeta");
  });

  it("is built again, with the new names, once a topic is renamed, added or moved", () => {
    const actions = { tag: vi.fn() } as unknown as Actions;
    startRender();
    const first = menu(view({ a: "Alpha", b: "Beta" }), actions);
    startRender();
    const renamed = menu(view({ a: "Alpha", b: "Bravo" }), actions);
    expect(renamed).not.toBe(first);
    expect(textOf(open(renamed))).toBe("歸併到…AlphaBravo");
    startRender();
    expect(textOf(open(menu(view({ b: "Bravo", a: "Alpha", c: "Gamma" }), actions)))).toBe(
      "歸併到…BravoAlphaGamma",
    );
  });

  it("files the task through the actions of the latest render, and ignores the prompt", () => {
    const old = { tag: vi.fn() } as unknown as Actions;
    const latest = { tag: vi.fn() } as unknown as Actions;
    startRender();
    menu(view({ a: "Alpha" }), old);
    startRender();
    const kept = menu(view({ a: "Alpha" }), latest);
    choose(kept, "");
    choose(kept, "a");
    expect(old.tag).not.toHaveBeenCalled();
    expect(latest.tag).toHaveBeenCalledExactlyOnceWith("main", "t1", "a");
  });

  it("gives a task shown twice in one render two menus, and each task its own", () => {
    const actions = { tag: vi.fn() } as unknown as Actions;
    startRender();
    const once = menu(view({ a: "Alpha" }), actions);
    const twice = menu(view({ a: "Alpha" }), actions);
    const other = menu(view({ a: "Alpha" }), actions, { home: "main", task: "t2" });
    expect(twice).not.toBe(once);
    expect(other).not.toBe(once);
    choose(other, "a");
    expect(actions.tag).toHaveBeenCalledExactlyOnceWith("main", "t2", "a");
  });

  it("is built again after a render that did not show it", () => {
    const actions = { tag: vi.fn() } as unknown as Actions;
    startRender();
    const first = menu(view({ a: "Alpha" }), actions);
    startRender();
    startRender();
    expect(menu(view({ a: "Alpha" }), actions)).not.toBe(first);
  });
});
