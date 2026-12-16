// What an occurrence's close may carry besides its outcome and note
// (schedule close --link, --parts): the checks at the board's edge, and how a
// stored entry reads them back.
import { describe, expect, it } from "vitest";
import {
  LINK_MAX,
  PARTS_BYTES_MAX,
  PARTS_MAX,
  closeResultOf,
  storedLink,
  storedParts,
} from "./schedule-result.js";
import { emptyState } from "./topics.js";
import type { TopicState } from "./topics.js";

function topics(): TopicState {
  const state = emptyState();
  const topic = (name: string) => ({
    name,
    goal: "g",
    status: "confirmed" as const,
    created_at: "T",
  });
  state.doc.topics = { daily: topic("每天"), weekly: topic("每週報告") };
  state.doc.merged = { "old-weekly": "weekly" };
  state.archive.topics = { gone: { ...topic("Gone"), archived_at: "T" } };
  return state;
}

function check(args: Record<string, unknown>): ReturnType<typeof closeResultOf> {
  return closeResultOf(args, topics());
}

function problemOf(args: Record<string, unknown>): string {
  const result = check(args);
  if (!("problem" in result)) throw new Error(`expected a problem: ${JSON.stringify(result)}`);
  return `${result.code}: ${result.problem}`;
}

const parts = (value: unknown): Record<string, unknown> => ({ parts: JSON.stringify(value) });

describe("a close's link", () => {
  it("carries nothing when neither option is given", () => {
    expect(check({})).toEqual({});
  });

  it("keeps a URL or a path, trimmed", () => {
    expect(check({ link: " https://example.test/pr/1 " })).toEqual({
      link: "https://example.test/pr/1",
    });
    expect(check({ link: "reports/2026-12-14.md" })).toEqual({ link: "reports/2026-12-14.md" });
  });

  it("refuses an empty, multi-line, non-text or too long link", () => {
    for (const link of ["", "  ", "a\nb", 7, "x".repeat(LINK_MAX + 1)])
      expect(problemOf({ link })).toBe(`usage: --link 要是一行網址或路徑，最多 ${LINK_MAX} 個字。`);
    expect(check({ link: "x".repeat(LINK_MAX) })).toEqual({ link: "x".repeat(LINK_MAX) });
  });
});

describe("a close's parts", () => {
  it("keeps each outcome, with the optional fields given", () => {
    const given = [
      { name: "整理收件匣", outcome: "done" },
      { name: "週報", outcome: "skipped", note: "今天不是週一" },
      { name: "備份", outcome: "failed", link: "https://example.test/log" },
    ];
    expect(check(parts(given))).toEqual({ parts: given });
  });

  it("goes with a link", () => {
    expect(check({ link: "out.md", ...parts([{ name: "a", outcome: "done" }]) })).toEqual({
      link: "out.md",
      parts: [{ name: "a", outcome: "done" }],
    });
  });

  it("stores a named topic as the topic it is now, merges followed", () => {
    expect(check(parts([{ name: "週報", outcome: "done", topic: "old-weekly" }]))).toEqual({
      parts: [{ name: "週報", outcome: "done", topic: "weekly" }],
    });
  });

  it("refuses an unknown or archived topic, and one outside the id grammar", () => {
    expect(problemOf(parts([{ name: "a", outcome: "done", topic: "nope" }]))).toBe(
      "refused: 第 1 項的 topic：沒有 nope 這個議題。用 list --all 看有哪些。",
    );
    expect(problemOf(parts([{ name: "a", outcome: "done", topic: "gone" }]))).toBe(
      "refused: 第 1 項的 topic：議題 gone 已封存，要先 reopen。",
    );
    for (const topic of ["no spaces", "", 5, "toString", "x".repeat(65)])
      expect(problemOf(parts([{ name: "a", outcome: "done", topic }]))).toBe(
        "usage: 第 1 項的 topic 要是議題 id。",
      );
  });

  it("refuses text that is not JSON, or JSON that is not a list of 1 to the most parts", () => {
    expect(problemOf({ parts: "[{" })).toBe("usage: --parts 不是合格的 JSON。");
    expect(problemOf({ parts: 3 })).toBe("usage: --parts 要是 JSON 文字。");
    const wanted = `usage: --parts 要是 1 到 ${PARTS_MAX} 項的清單。`;
    expect(problemOf(parts({ name: "a", outcome: "done" }))).toBe(wanted);
    expect(problemOf(parts([]))).toBe(wanted);
    const many = Array.from({ length: PARTS_MAX + 1 }, (_, n) => ({
      name: `p${n}`,
      outcome: "done",
    }));
    expect(problemOf(parts(many))).toBe(wanted);
    expect(check(parts(many.slice(0, PARTS_MAX)))).toMatchObject({
      parts: many.slice(0, PARTS_MAX),
    });
  });

  it("refuses text over the size limit before reading it", () => {
    const padded = `[${" ".repeat(PARTS_BYTES_MAX)}]`;
    expect(problemOf({ parts: padded })).toBe(`usage: --parts 最多 ${PARTS_BYTES_MAX} 位元組。`);
    const fits = `[${" ".repeat(PARTS_BYTES_MAX - 31)}{"name":"a","outcome":"done"}]`;
    expect(Buffer.byteLength(fits)).toBe(PARTS_BYTES_MAX);
    expect(check({ parts: fits })).toEqual({ parts: [{ name: "a", outcome: "done" }] });
  });

  it("names the part and the field that is wrong", () => {
    expect(problemOf(parts(["a"]))).toBe(
      "usage: 第 1 項要是 {name, outcome, note?, link?, topic?}。",
    );
    expect(
      problemOf(
        parts([
          { name: "a", outcome: "done" },
          { name: "b", outcome: "ok" },
        ]),
      ),
    ).toBe("usage: 第 2 項的 outcome 要是 done、skipped 或 failed。");
    expect(problemOf(parts([{ outcome: "done" }]))).toBe(
      "usage: 第 1 項的 name 要是一行，最多 80 個字。",
    );
    expect(problemOf(parts([{ name: "x".repeat(81), outcome: "done" }]))).toBe(
      "usage: 第 1 項的 name 要是一行，最多 80 個字。",
    );
    expect(problemOf(parts([{ name: "a", outcome: "done", note: "兩\n行" }]))).toBe(
      "usage: 第 1 項的 note 要是一行，最多 200 個字。",
    );
    expect(problemOf(parts([{ name: "a", outcome: "done", link: "" }]))).toBe(
      `usage: 第 1 項的 link 要是一行網址或路徑，最多 ${LINK_MAX} 個字。`,
    );
    expect(problemOf(parts([{ name: "a", outcome: "done", url: "x" }]))).toBe(
      "usage: 第 1 項有不認得的欄位 url。",
    );
  });

  it("refuses a bad part even when the link is fine, and a bad link before the parts", () => {
    expect(problemOf({ link: "ok", ...parts([{ name: "a" }]) })).toContain("第 1 項的 outcome");
    expect(problemOf({ link: "", ...parts([{ name: "a" }]) })).toContain("--link");
  });
});

describe("a stored entry's result fields", () => {
  it("reads a good link, and none for anything else", () => {
    expect(storedLink("https://example.test")).toEqual({ link: "https://example.test" });
    for (const raw of [undefined, 3, "", "a\nb", "x".repeat(LINK_MAX + 1)])
      expect(storedLink(raw)).toEqual({});
  });

  it("keeps the good parts, without fields it does not know, and drops the rest", () => {
    const good = { name: "a", outcome: "failed", note: "n", link: "l", topic: "anywhere" };
    expect(storedParts([good, { name: "b" }, "c", { ...good, extra: 1 }])).toEqual({
      parts: [good, good],
    });
    expect(storedParts([{ name: "a", outcome: "done", note: 3, topic: "no spaces" }])).toEqual({
      parts: [{ name: "a", outcome: "done" }],
    });
    expect(storedParts([{ name: "b" }])).toEqual({});
    expect(storedParts("x")).toEqual({});
    expect(storedParts(undefined)).toEqual({});
  });
});
