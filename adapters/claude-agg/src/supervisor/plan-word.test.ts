import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { BoardCommand, type CommandResult } from "./commands.js";
import { ENV } from "./harness.test-helper.js";
import {
  failedLog,
  failedWord,
  lostTryWord,
  PlanWords,
  planWordId,
  whyNoPlan,
  whyThrew,
  type PlannedFor,
} from "./plan-word.js";
import { StateStore } from "./state-store.js";

const NOW = Date.parse("2026-11-27T02:00:00Z");
const root = mkdtempSync(join(tmpdir(), "plan-word-"));
afterAll(() => rmSync(root, { recursive: true }));

describe("why a planner gave no plan", () => {
  it("is the supervisor's own refusal, on one line, without its full stop", () => {
    const reason = "session 的模式不對。\n請檢查。";
    expect(whyNoPlan({ kind: "refused", reason })).toEqual({
      word: "session 的模式不對。 請檢查",
      log: `refused: ${reason}`,
    });
    const long = whyNoPlan({ kind: "refused", reason: "字".repeat(300) });
    expect([...long.word].length).toBeLessThanOrEqual(200);
  });

  it("keeps what the SDK said for the log, quoted", () => {
    const error = whyNoPlan({ kind: "error", message: "API\nError" });
    expect(error.log).toBe(String.raw`error: "API\nError"`);
    expect(error.word).not.toContain("API");
    const threw = whyThrew(new Error("no\nfolder"));
    expect(threw.log).toBe(String.raw`"no\nfolder"`);
    expect(threw.word).not.toContain("folder");
  });

  it("names the other ends by their kind", () => {
    expect(whyNoPlan({ kind: "max_turns" }).log).toBe("max_turns");
    expect(whyNoPlan({ kind: "output", output: {} }).log).toBe("output");
  });
});

describe("what a failed planner leaves", () => {
  const again = { tries: 2, nextMs: NOW };
  const over = { tries: 3, nextMs: null };
  const key = "weekly:20261126T0215Z";
  const RIDING =
    "一起帶著的訊息留著，議題可以派工時再規劃；已經試完 3 次的，要你在這個議題再寫一則訊息。";

  it.each<[string, PlannedFor, string, string]>([
    [
      "messages with another try",
      { kind: "messages", attempt: again },
      "你的訊息還沒有規劃成工作（第 2 次，最多 3 次）：原因。訊息留著，大約 1 小時後再試。不想等，就在這個議題再寫一則訊息，會連同留著的一起規劃。",
      "its messages are planned again after 2026-11-27T02:00:00Z",
    ],
    [
      "messages with none",
      { kind: "messages", attempt: over },
      "你的訊息試了 3 次都沒有規劃成工作：原因。訊息留著，但不會自己再試。排除原因後，在這個議題再寫一則訊息（例如「再試一次」），會連同留著的一起規劃。",
      "its messages wait for the user's next one",
    ],
    [
      "a make-up with another try",
      { kind: "makeUp", key, attempt: again, later: true },
      `錯過的這一場（${key}）還沒有補做（第 2 次，最多 3 次）：原因。大約 1 小時後再試，除非下一場先到。${RIDING}`,
      `the make-up of ${key} is planned again after 2026-11-27T02:00:00Z`,
    ],
    [
      "a make-up given up, in 暫緩",
      { kind: "makeUp", key, attempt: over, later: true },
      `錯過的這一場（${key}）不補做了：原因。要做，把議題移出「暫緩」，再寫一則訊息說明要做什麼。${RIDING}`,
      `the make-up of ${key} is given up`,
    ],
    [
      "a make-up given up, elsewhere",
      { kind: "makeUp", key, attempt: over, later: false },
      `錯過的這一場（${key}）不補做了：原因。要做，在這個議題寫一則訊息說明要做什麼。${RIDING}`,
      `the make-up of ${key} is given up`,
    ],
    [
      "an occurrence",
      { kind: "occurrence", key },
      `排程的這一場（${key}）沒有規劃成：原因。在這一場結束前重開 supervisor，會再試一次。${RIDING}`,
      `occurrence ${key} is not planned again this run`,
    ],
    [
      "a topic with no message",
      { kind: "topic" },
      "這個議題沒有規劃成：原因。要再規劃，在這個議題寫一則訊息。",
      "not planned again this run",
    ],
  ])("%s", (_, what, word, log) => {
    expect(failedWord(what, "原因", true)).toBe(word);
    expect(failedWord(what, "原因", false)).toBe(word.replace(RIDING, ""));
    expect(failedLog(what)).toBe(log);
  });

  it("counts the wait from the start of a try the supervisor was killed under", () => {
    const why = "規劃到一半 supervisor 就被中斷了（例如電腦關機）";
    expect(lostTryWord({ kind: "messages", attempt: again }, false)).toBe(
      `你的訊息還沒有規劃成工作（第 2 次，最多 3 次）：${why}。訊息留著，從那一次開始算，滿 1 小時後再試。不想等，就在這個議題再寫一則訊息，會連同留著的一起規劃。`,
    );
    expect(lostTryWord({ kind: "makeUp", key, attempt: again, later: true }, true)).toBe(
      `錯過的這一場（${key}）還沒有補做（第 2 次，最多 3 次）：${why}。從那一次開始算，滿 1 小時後再試，除非下一場先到。${RIDING}`,
    );
  });
});

describe("the topic's word on the board", () => {
  let home: string;
  let store: StateStore;
  let calls: string[][];
  let logs: string[];
  let answer: CommandResult;

  beforeEach(() => {
    home = mkdtempSync(join(root, "home-"));
    mkdirSync(join(home, "data", "myshape"), { recursive: true });
    store = new StateStore(
      join(home, "agg"),
      (text) => text,
      () => NOW,
    );
    store.setUp();
    calls = [];
    logs = [];
    answer = { status: 0, stdout: "", stderr: "" };
  });

  function words(): PlanWords {
    const run = async ({ args, input }: { args: readonly string[]; input?: string }) => {
      calls.push([...args, input ?? ""]);
      return answer;
    };
    return new PlanWords({
      home,
      board: new BoardCommand(run, "/b/myshape.sh", home, ENV),
      store,
      redact: (text) => text.replaceAll("secret", "[redacted]"),
      log: (line) => void logs.push(line),
      nowMs: () => NOW,
      current: (topic) => (topic === "old" ? "build" : topic),
    });
  }

  function onBoard(...tasks: string[]): void {
    const lines = tasks.map((task) => JSON.stringify({ home: "main", task, kind: "failed" }));
    writeFileSync(join(home, "data", "myshape", "summaries.jsonl"), lines.join("\n"));
  }

  it("is filed under the topic once, and redacted", async () => {
    const on = words();
    await on.say("build", "failed", "a secret");
    await on.say("build", "report", "b");
    expect(calls).toEqual([
      ["summary", "build-unplanned", "failed", "-", "a [redacted]"],
      ["summary", "build-unplanned", "report", "-", "b"],
    ]);
    const tag = join(home, "agg", "tags", "build-unplanned");
    expect(readFileSync(tag, "utf8")).toBe("build 2026-11-27T02:00:00Z\n");
    expect(logs).toEqual([]);
  });

  it("comes down with those of the topics merged into it, and no other", async () => {
    store.appendTag("old-unplanned", "old", "2026-11-27T01:00:00Z");
    store.appendTag("build-unplanned", "build", "2026-11-27T01:00:00Z");
    store.appendTag("other-unplanned", "other", "2026-11-27T01:00:00Z");
    store.appendTag("build-1", "build", "2026-11-27T01:00:00Z");
    onBoard("old-unplanned", "build-unplanned", "other-unplanned", "build-1");
    await words().takeDown("build");
    const why = "這一則過時了：這個議題後來有了新的進展。";
    expect(calls.toSorted()).toEqual([
      ["retract", "build-unplanned", "failed", "-", why],
      ["retract", "old-unplanned", "failed", "-", why],
    ]);
  });

  it("logs each write the board refuses, and goes on", async () => {
    store.appendTag(planWordId("build"), "build", "2026-11-27T01:00:00Z");
    onBoard("build-unplanned");
    answer = { status: 1, stdout: "", stderr: "看板拒收" };
    await words().say("build", "failed", "x");
    expect(calls.map(([verb]) => verb)).toEqual(["retract", "summary"]);
    expect(logs).toEqual([
      "topic build: its planning word was not updated: myshape.sh retract exited 1: 看板拒收",
      "topic build: its planning word was not updated: myshape.sh summary exited 1: 看板拒收",
    ]);
  });

  it("logs a board file it cannot read instead of throwing", async () => {
    store.appendTag(planWordId("build"), "build", "2026-11-27T01:00:00Z");
    mkdirSync(join(home, "data", "myshape", "summaries.jsonl"));
    await words().takeDown("build");
    expect(logs).toEqual([
      expect.stringContaining("topic build: its planning word was not updated: EISDIR"),
    ]);
  });
});
