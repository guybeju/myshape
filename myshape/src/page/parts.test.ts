import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HoldView, TodoView, UpdateView } from "#board/view.js";
import { elements, outline, stubDocument, textOf } from "./fake-dom.test-helper.js";
import type { FakeElement } from "./fake-dom.test-helper.js";
import { holdCard, ledgerLabel, todoCard, when } from "./parts.js";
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
  const page = { pending: new Map() } as unknown as Page;
  return todoCard(page, {} as View, {} as Actions, todo, false) as unknown as FakeElement;
}

function card(todo: TodoView): string[] {
  return outline(todoNode(todo));
}

/** The meta line's notes: what the card says about itself above its title. */
function notes(node: FakeElement): string[] {
  const meta = node.childNodes[0] as FakeElement;
  return meta.childNodes.map((child) => textOf(child));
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

  it("with steps follows each instruction with its own commands, in order, after the card's own", () => {
    const steps = [
      { text: "接上 USB。", commands: [] },
      { text: "寫入金鑰。", commands: ["sudo tee /etc/k", "  ls -l /etc/k  "] },
      { text: "重開機。", commands: ["sudo reboot"] },
    ];
    expect(card(hands({ guidance: "在家做。", commands: ["date"], steps }))).toEqual([
      "div.card todo",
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
    live: true,
    deferred_reason: null,
    hold_until: null,
    note: null,
    bucket: "live",
    blockers: [],
    topic: "vuln",
    stale: false,
    hold_set: CREATED,
    ...extra,
  };
}

function holdNode(hold: HoldView): FakeElement {
  const page = { pending: new Map(), drafts: new Map(), view: null } as unknown as Page;
  return holdCard(page, {} as View, {} as Actions, hold, false) as unknown as FakeElement;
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
    const page = { pending: new Map(), drafts, view: { writes } } as unknown as Page;
    const actions = { ask } as unknown as Actions;
    const node = holdCard(page, {} as View, actions, decision(), false) as unknown as FakeElement;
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
