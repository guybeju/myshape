import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HoldView, TodoView, UpdateView } from "#board/view.js";
import { startRender } from "./dom.js";
import {
  FakeElement,
  byClass,
  elements,
  outline,
  stubDocument,
  textOf,
} from "./fake-dom.test-helper.js";
import { fileMenu, holdCard, ledgerLabel, todoCard, when } from "./parts.js";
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
    created_at: CREATED,
    updated_at: CREATED,
    ...extra,
  };
}

describe("a time as the page shows it", () => {
  it("is the reader's own month, day, hour and minute, each two digits", () => {
    expect(when(new Date(2026, 11, 3, 17, 5).getTime() / 1000)).toBe("12-03 17:05");
    expect(when(new Date(2027, 0, 9, 8, 0, 59).getTime() / 1000)).toBe("01-09 08:00");
  });
});

const CREATED = "2026-12-01T01:30:00Z";
const LATER = "2026-12-03T09:05:00Z";

/** A time the way the page shows it in the reader's own zone. */
function shown(stamp: string): string {
  return when(Date.parse(stamp) / 1000);
}

function todoNode(todo: TodoView): FakeElement {
  const page = { pending: new Map(), open: new Set() } as unknown as Page;
  return todoCard(page, VIEW, {} as Actions, todo, false) as unknown as FakeElement;
}

function card(todo: TodoView): string[] {
  return outline(todoNode(todo));
}

/** The meta line's notes: what the card says about itself above its title. */
function notes(node: FakeElement): string[] {
  const meta = byClass(node, "meta")[0] as FakeElement;
  return meta.childNodes.map((child) => textOf(child));
}

/** What the page's view holds that a card's tools read: the topics' names. */
const VIEW = { topics: {}, writes: [] } as unknown as View;

/** A hands-on card's tools, closed: ☰ and ✎. */
const TOOLS = [
  "  span.card-tools",
  "    span.card-menu-at",
  '      button.tool "☰"',
  '    button.tool "✎"',
];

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
      ...TOOLS,
      "  div.meta",
      `    span.note "建立 ${shown(CREATED)}"`,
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

  it("draws each web address in its title, text, guidance and steps as a link, any other scheme as text", () => {
    const node = todoNode(
      hands({
        title: "看 https://a.example/t",
        what: "照 http://a.example/w。",
        guidance: "javascript:alert(1) 不是連結",
        steps: [{ text: "下載（https://a.example/s）", commands: [] }],
      }),
    );
    const links = elements(node).filter((element) => element.tagName === "a");
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      "https://a.example/t",
      "http://a.example/w",
      "https://a.example/s",
    ]);
    expect(textOf(byClass(node, "guide")[0] as FakeElement)).toBe("javascript:alert(1) 不是連結");
    expect(textOf(node)).toContain("照 http://a.example/w。");
  });

  it("with steps follows each instruction with its own commands, in order, after the card's own", () => {
    const steps = [
      { text: "接上 USB。", commands: [] },
      { text: "寫入金鑰。", commands: ["sudo tee /etc/k", "  ls -l /etc/k  "] },
      { text: "重開機。", commands: ["sudo reboot"] },
    ];
    expect(card(hands({ guidance: "在家做。", commands: ["date"], steps }))).toEqual([
      "div.card todo",
      ...TOOLS,
      "  div.meta",
      `    span.note "建立 ${shown(CREATED)}"`,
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

  /** The step's words while it waits until `expiresAt`, for an answer `body` to a hold with `extra`. */
  function step(
    expiresAt: number,
    body: Record<string, unknown> = { answer: "好" },
    extra: Partial<HoldView> = {},
    data: Record<string, unknown> = {},
  ): string {
    return textOf(drawn(expiresAt, body, extra, data));
  }

  /** The step's element, with `data` from the board's reply to the first step. */
  function drawn(
    expiresAt: number,
    body: Record<string, unknown>,
    extra: Partial<HoldView>,
    data: Record<string, unknown>,
  ): FakeElement {
    const key = "answer:main/t1";
    const pending = {
      path: "holds/answer",
      body,
      confirm: null,
      expiresAt,
      data,
    };
    const page = {
      pending: new Map([[key, pending]]),
      open: new Set(),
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
      option_results: null,
      ...extra,
    } as unknown as HoldView;
    const [confirm] = byClass(holdCard(page, VIEW, {} as Actions, hold, false), "confirm");
    if (confirm === undefined) throw new Error("the card has no confirmation step");
    return confirm;
  }

  it("says how long it holds only once the board's code is here", () => {
    expect(step(Number.POSITIVE_INFINITY)).toContain("你的答覆：「好」");
    expect(step(Number.POSITIVE_INFINITY)).not.toMatch(/Infinity|秒有效/);
    expect(step(Date.now() + 60_000)).toContain("這次確認還有 60 秒有效。");
  });

  const DISPATCH = {
    question: "派這個工作嗎？\n選項：派 | 先不要 | 不做",
    options: ["派", "先不要", "不做"],
    option_results: [
      { option: "派", result: { kind: "release" } },
      { option: "先不要", result: { kind: "later", days: 14 } },
      { option: "不做", result: { kind: "close" } },
    ],
  } as Partial<HoldView>;
  const pick = (label: string) => ({ answer: label, label });

  it("names the option picked and what it does, when the hold records a result for it", () => {
    const picked = (label: string): string => step(Number.POSITIVE_INFINITY, pick(label), DISPATCH);
    expect(picked("派")).toContain("選「派」：送出後解除等待，這一項回到排隊中");
    expect(picked("不做")).toContain("選「不做」：送出後這一項就結束，標成完成。");
    // A typed answer is no option: the step says what the hold records for any answer.
    const typed = step(Number.POSITIVE_INFINITY, { answer: "先等等", label: "文字作答" }, DISPATCH);
    expect(typed).toContain("送出後解除等待，這一項回到排隊中");
    expect(typed).not.toContain("選「");
  });

  it("names the day the board bound for a later, whatever the page's own clock says", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-12-17T00:00:30Z"));
      const until = { until: "2026-12-30" };
      expect(step(Number.POSITIVE_INFINITY, pick("先不要"), DISPATCH, until)).toContain(
        "選「先不要」：送出後這一項不結束，先放著；14 天後（2026-12-30）這個決定再回到你面前。",
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("cannot be sent before it shows the day of a later", () => {
    const send = (label: string, data: Record<string, unknown>): string | null => {
      const element = drawn(Number.POSITIVE_INFINITY, pick(label), DISPATCH, data);
      return byClass(element, "danger")[0]?.getAttribute("disabled") ?? null;
    };
    expect(step(Number.POSITIVE_INFINITY, pick("先不要"), DISPATCH)).toContain(
      "14 天後（日期等看板回覆）這個決定再回到你面前。",
    );
    expect(send("先不要", {})).toBe("");
    expect(send("先不要", { until: "2026-12-30" })).toBeNull();
    expect(send("派", {})).toBeNull();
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
  const menu = (board: View, actions: Actions, task = target): FakeElement =>
    fileMenu(board, actions, task, "歸併到…") as unknown as FakeElement;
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
      const element = menu(view({ a: "Alpha", b: "Beta" }), {} as Actions, {
        home: "main",
        task: how,
      });
      expect(textOf(element)).toBe("歸併到…");
      expect(textOf(open(open(element, how), "focus"))).toBe("歸併到…AlphaBeta");
      expect(
        element.childNodes.map((option) => (option as unknown as { value: string }).value),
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

describe("a hands-on card's meta line", () => {
  beforeEach(() => {
    stubDocument();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps the item id in data-todo only, never as text a person reads", () => {
    const node = todoNode(hands());
    expect(node.getAttribute("data-todo")).toBe("router-keys");
    expect(textOf(node)).not.toContain("router-keys");
  });

  it("shows when the item was put on the board and when it last changed", () => {
    expect(notes(todoNode(hands({ updated_at: LATER })))).toEqual([
      `建立 ${shown(CREATED)}`,
      `最後更新 ${shown(LATER)}`,
    ]);
  });

  it("shows one time when the last change falls in the minute it was put on", () => {
    expect(notes(todoNode(hands({ updated_at: "2026-12-01T01:30:40Z" })))).toEqual([
      `建立 ${shown(CREATED)}`,
    ]);
  });

  it("shows no time it cannot read, and still the one it can", () => {
    expect(notes(todoNode(hands({ created_at: "T", updated_at: "T" })))).toEqual([]);
    expect(notes(todoNode(hands({ created_at: "T", updated_at: LATER })))).toEqual([
      `最後更新 ${shown(LATER)}`,
    ]);
  });
});

function decision(extra: Partial<HoldView> = {}): HoldView {
  return {
    home: "main",
    task: "vuln-mac-batch",
    title: "Mac：批次更新",
    question: "現在更新嗎？",
    options: ["好"],
    on_answer: "release",
    on_answer_recorded: true,
    option_results: null,
    live: true,
    deferred_reason: null,
    hold_until: null,
    note: null,
    bucket: "live",
    unreadable: null,
    blockers: [],
    topic: "vuln",
    stale: false,
    hold_set: CREATED,
    ...extra,
  };
}

function holdNode(hold: HoldView): FakeElement {
  const page = {
    pending: new Map(),
    open: new Set(),
    drafts: new Map(),
    view: null,
  } as unknown as Page;
  return holdCard(page, VIEW, {} as Actions, hold, false) as unknown as FakeElement;
}

describe("a decision card's meta line", () => {
  beforeEach(() => {
    stubDocument();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps the home and task in data-hold only, never the task id as text", () => {
    const node = holdNode(decision());
    expect(node.getAttribute("data-hold")).toBe("main/vuln-mac-batch");
    expect(textOf(node)).not.toContain("vuln-mac-batch");
  });

  it("shows the one time the board has for a decision: when it was set", () => {
    expect(notes(holdNode(decision()))).toEqual(["main", `建立 ${shown(CREATED)}`]);
  });

  it("shows a set date with no time as the date alone", () => {
    expect(notes(holdNode(decision({ hold_set: "2026-11-05" })))).toEqual(["main", "建立 11-05"]);
  });

  it("shows no time when the home reported none or one the page cannot read", () => {
    expect(notes(holdNode(decision({ hold_set: null })))).toEqual(["main"]);
    expect(notes(holdNode(decision({ hold_set: "上週" })))).toEqual(["main"]);
  });
});

describe("answering on a decision card", () => {
  beforeEach(() => {
    stubDocument();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const KEY = "answer:main/vuln-mac-batch";

  function answered(typed: string | null, writes: unknown[] = []) {
    const ask = vi.fn();
    const drafts = new Map(typed === null ? [] : [["answer-text:main/vuln-mac-batch", typed]]);
    const page = {
      pending: new Map(),
      open: new Set(),
      drafts,
      view: { writes },
    } as unknown as Page;
    const actions = { ask } as unknown as Actions;
    const node = holdCard(page, VIEW, actions, decision(), false) as unknown as FakeElement;
    const press = (words: string): void =>
      elements(node)
        .find((element) => element.tagName === "button" && textOf(element) === words)!
        .click();
    return { ask, node, press };
  }

  it("asks to send the option pressed, as both the answer and its label", () => {
    const { ask, press } = answered(null);
    press("好");
    expect(ask).toHaveBeenCalledWith(KEY, "holds/answer", {
      home: "main",
      task: "vuln-mac-batch",
      answer: "好",
      label: "好",
    });
  });

  it("asks to send typed words trimmed, and sends nothing for blank words", () => {
    const typed = answered("  下週再說 ");
    typed.press("送出");
    expect(typed.ask).toHaveBeenCalledWith(KEY, "holds/answer", {
      home: "main",
      task: "vuln-mac-batch",
      answer: "下週再說",
      label: "文字作答",
    });
    const blank = answered("   ");
    blank.press("送出");
    expect(blank.ask).not.toHaveBeenCalled();
  });

  it("lists only the answers sent for this decision under it", () => {
    const write = (id: string, task: string, kind = "answer"): unknown => ({
      id,
      kind,
      home: "main",
      task,
      state: "delivered",
      text: `答覆 ${id}`,
      error: null,
      attempt: 0,
      created_at: 1,
    });
    const { node } = answered(null, [
      write("w1", "vuln-mac-batch"),
      write("w2", "other"),
      write("w3", "vuln-mac-batch", "direct"),
    ]);
    const text = textOf(node);
    expect(text).toContain("答覆 w1");
    expect(text).not.toContain("答覆 w2");
    expect(text).not.toContain("答覆 w3");
  });
});
