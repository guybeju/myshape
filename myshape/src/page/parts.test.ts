import { describe, expect, it } from "vitest";
import type { UpdateView } from "#board/view.js";
import { ledgerLabel } from "./parts.js";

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
