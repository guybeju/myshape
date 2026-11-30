import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TodoView, UpdateView } from "#board/view.js";
import { outline, stubDocument } from "./fake-dom.test-helper.js";
import type { FakeNode } from "./fake-dom.test-helper.js";
import { ledgerLabel, todoCard } from "./parts.js";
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
