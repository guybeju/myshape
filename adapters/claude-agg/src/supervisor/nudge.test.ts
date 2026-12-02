import { describe, expect, it } from "vitest";

import type { HoldEntry, TaskEntry } from "#agg/state-files.js";

import { generator } from "./fixtures.test-helper.js";
import {
  Nudges,
  NUDGE_WHY,
  nudgeCards,
  PLAIN_NAME,
  summaryGap,
  taskBlock,
  type Card,
} from "./nudge.js";

const HEAD = "看板提醒：這些卡沒有人接手，期限到了就交給使用者決定：";

/** The contract's example sentence, with a 要你動手 item and a schedule added. */
const EXAMPLE =
  `${HEAD}議題「帳務重構」（id billing）的 main/foo（停著、沒有日期也沒有等的項目，滿 3 天交給使用者）；` +
  "沒有議題的 main/bar_2.x（停著；說明沒變，滿 3 天交給使用者）；" +
  "議題「X」（id x）沒有任何開著的工作，滿 3 天成為「沒人處理的議題」交給使用者；" +
  "議題「X」（id x）的 要你動手 vpn-1（等你動手，滿 3 天交給使用者）；" +
  "議題「週會」（id weekly）的 排程 weekly-sync（連續第 3 場沒有人接就交給使用者）。";

describe("nudgeCards", () => {
  it("reads every card key the contract fixes, in kind order", () => {
    expect(nudgeCards(EXAMPLE)).toEqual([
      { kind: "task", id: "foo" },
      { kind: "task", id: "bar_2.x" },
      { kind: "topic", id: "x" },
      { kind: "todo", id: "vpn-1" },
      { kind: "schedule", id: "weekly-sync" },
    ]);
  });

  it("names each card once", () => {
    const twice = `${HEAD}沒有議題的 main/foo（停著）；沒有議題的 main/foo（停著）。`;
    expect(nudgeCards(twice)).toEqual([{ kind: "task", id: "foo" }]);
  });

  it.each([
    ["another home", `${HEAD}沒有議題的 other/foo（停著）。`],
    ["an id that starts with a dot", `${HEAD}沒有議題的 main/.foo（停著）。`],
    ["an id that starts with a dash", `${HEAD}沒有議題的 main/-foo（停著）。`],
    ["a path", `${HEAD}沒有議題的 main/../foo（停著）。`],
    ["a command", `${HEAD}沒有議題的 main/$(rm -rf x)（停著）。`],
    ["a space in the id", `${HEAD}議題「X」（id a b）沒有任何開著的工作。`],
    ["an id with no closing bracket", `${HEAD}沒有議題的 main/foo 停著。`],
    ["a full-width id", `${HEAD}沒有議題的 main/ｆｏｏ（停著）。`],
    ["an id too long", `${HEAD}沒有議題的 main/${"a".repeat(129)}（停著）。`],
    ["no card at all", "看板提醒：沒有。"],
  ])("ignores %s", (_, text) => {
    expect(nudgeCards(text)).toEqual([]);
  });
});

const GAP_READY =
  "看板沒有收到一則摘要：home「main」的 task「app-1」PR 已就緒（PR https://example.test/pr/1），15 分鐘後看板還沒有收到它的 ready 摘要。這不是要使用者決定的事，不用開待決事項，也不用動任何卡：請照規則裡寫摘要的那一條，為這個 task 寫一則一到三句的 ready 摘要。同一個缺口只通知一次。";

describe("summaryGap", () => {
  it("reads the task and the kind of a ready or landed gap", () => {
    expect(summaryGap(GAP_READY)).toEqual({ task: "app-1", kind: "ready" });
    const landed = GAP_READY.replace("PR 已就緒", "已合併").replaceAll("ready", "landed");
    expect(summaryGap(landed)).toEqual({ task: "app-1", kind: "landed" });
    const noUrl = GAP_READY.replace("PR https://example.test/pr/1", "帳本裡沒有可用的 PR 網址");
    expect(summaryGap(noUrl)).toEqual({ task: "app-1", kind: "ready" });
  });

  it.each([
    ["another home", GAP_READY.replace("home「main」", "home「other」")],
    ["a task that is not a plain name", GAP_READY.replace("app-1", "../app")],
    ["a kind that does not match the event", GAP_READY.replace("ready 摘要", "landed 摘要")],
    ["an unknown kind", GAP_READY.replaceAll("ready", "report")],
    ["text before the sentence", `x${GAP_READY}`],
    ["another sentence", "請寫摘要"],
  ])("takes nothing from %s", (_, text) => {
    expect(summaryGap(text)).toBeNull();
  });
});

function entry(state: TaskEntry["state"], without?: "session_id" | "worktree"): TaskEntry {
  const task: TaskEntry = { kind: "ship", state, session_id: "s1", worktree: "/w/t" };
  if (without !== undefined) delete task[without];
  return task;
}

const OPEN_HOLD: HoldEntry = {
  state: "open",
  title: "Q",
  question: "q",
  on_answer: "release",
  hold_set: "2026-11-27T00:00:00Z",
};

describe("taskBlock", () => {
  it("resumes only a paused task with a recorded session, no open hold, not running", () => {
    expect(taskBlock(entry("paused"), undefined, false)).toBeUndefined();
    expect(taskBlock(entry("paused"), { ...OPEN_HOLD, state: "closed" }, false)).toBeUndefined();
  });

  it.each([
    ["an unknown task", undefined, undefined, false, NUDGE_WHY.unknown],
    ["a working task", entry("working"), undefined, false, NUDGE_WHY.state("working")],
    ["a blocked task", entry("blocked"), undefined, false, NUDGE_WHY.state("blocked")],
    ["a failed task", entry("failed"), undefined, false, NUDGE_WHY.state("failed")],
    ["a done task", entry("done"), undefined, false, NUDGE_WHY.state("done")],
    ["an open hold", entry("paused"), OPEN_HOLD, false, NUDGE_WHY.hold],
    ["no session", entry("paused", "session_id"), undefined, false, NUDGE_WHY.noSession],
    ["no worktree", entry("paused", "worktree"), undefined, false, NUDGE_WHY.noSession],
    ["a running session", entry("paused"), undefined, true, NUDGE_WHY.running],
  ])("does not resume %s", (_, task, hold, running, why) => {
    expect(taskBlock(task, hold, running)).toBe(why);
  });
});

describe("Nudges", () => {
  const file = (name: string, cards: Card[]) => ({ file: name, cards });
  const acts = { task: () => undefined, topic: () => undefined };

  it("acts on each card until it is settled, then retires the file", () => {
    const nudges = new Nudges();
    const files = [
      file("n1", [
        { kind: "task", id: "a" },
        { kind: "topic", id: "x" },
      ]),
    ];
    const first = nudges.pass(files, acts);
    expect([...first.resume]).toEqual(["a"]);
    expect([...first.plan]).toEqual(["x"]);
    expect(first.retire).toEqual([]);
    expect(nudges.settle({ kind: "task", id: "a" })).toEqual([]);
    const second = nudges.pass(files, acts);
    expect([...second.resume]).toEqual([]);
    expect([...second.plan]).toEqual(["x"]);
    expect(nudges.settle({ kind: "topic", id: "x" })).toEqual(["n1"]);
  });

  it("never acts again on a settled file whose move failed: it only comes back to be moved", () => {
    const nudges = new Nudges();
    const files = [file("n1", [{ kind: "topic", id: "x" }])];
    expect([...nudges.pass(files, acts).plan]).toEqual(["x"]);
    expect(nudges.settle({ kind: "topic", id: "x" })).toEqual(["n1"]);
    for (let n = 0; n < 3; n += 1) {
      const pass = nudges.pass(files, acts);
      expect([...pass.plan]).toEqual([]);
      expect(pass.logs).toEqual([]);
      expect(pass.retire).toEqual(["n1"]);
    }
    nudges.forget("n1");
    expect(nudges.settle({ kind: "topic", id: "x" })).toEqual([]);
  });

  it("logs a card it does not act on once, and retires a file with nothing to do", () => {
    const nudges = new Nudges();
    const files = [
      file("n1", [
        { kind: "todo", id: "vpn" },
        { kind: "schedule", id: "weekly" },
        { kind: "task", id: "b" },
      ]),
    ];
    const judge = { task: () => NUDGE_WHY.unknown, topic: () => undefined };
    const pass = nudges.pass(files, judge);
    expect(pass.logs).toEqual([
      "stall.nudge: 要你動手 vpn: it waits on the user; nothing done",
      "stall.nudge: 排程 weekly: it waits on the schedule; nothing done",
      `stall.nudge: main/b: ${NUDGE_WHY.unknown}; nothing done`,
    ]);
    expect(pass.retire).toEqual(["n1"]);
  });

  it("logs a card that stops qualifying while it waits, and does not log it again", () => {
    const nudges = new Nudges();
    const files = [file("n1", [{ kind: "task", id: "a" }])];
    expect([...nudges.pass(files, acts).resume]).toEqual(["a"]);
    const gone = { task: () => NUDGE_WHY.state("done"), topic: () => undefined };
    const pass = nudges.pass(files, gone);
    expect(pass.logs).toEqual([`stall.nudge: main/a: ${NUDGE_WHY.state("done")}; nothing done`]);
    expect(pass.retire).toEqual(["n1"]);
  });

  it("settles a card in every file that names it", () => {
    const nudges = new Nudges();
    const card: Card = { kind: "task", id: "a" };
    const files = [file("n1", [card]), file("n2", [card])];
    nudges.pass(files, acts);
    expect(nudges.settle(card)).toEqual(["n1", "n2"]);
  });
});

/** Pieces of an id: plain ones and hostile ones. */
const ID_PIECES = [
  "foo",
  "a1",
  "Z",
  "9",
  "_",
  ".",
  "-",
  "..",
  "/",
  " ",
  "$(",
  "`",
  "\n",
  "\u202e",
  "ｆｏｏ",
  "x".repeat(130),
];

/** The contract's card forms, an id put in each, and noise between them. */
const FORMS = [
  (id: string) => `議題「X」（id t）的 main/${id}（停著）`,
  (id: string) => `沒有議題的 main/${id}（停著）`,
  (id: string) => `沒有議題的 other/${id}（停著）`,
  (id: string) => `議題「${id}」（id ${id}）沒有任何開著的工作`,
  (id: string) => `議題「X」（id t）的 要你動手 ${id}（等你動手）`,
  (id: string) => `議題「X」（id t）的 排程 ${id}（連續第 3 場）`,
  (id: string) =>
    `看板沒有收到一則摘要：home「main」的 task「${id}」已合併（PR x），15 分鐘後看板還沒有收到它的 landed 摘要。`,
  (id: string) => `；${id}（`,
];

function pick<T>(random: () => number, list: readonly T[]): T {
  const value = list[Math.floor(random() * list.length)];
  if (value === undefined) throw new Error("empty list");
  return value;
}

function randomText(random: () => number): string {
  const parts: string[] = [random() < 0.5 ? HEAD : ""];
  const segments = Math.floor(random() * 6);
  for (let n = 0; n < segments; n += 1) {
    const length = 1 + Math.floor(random() * 3);
    const id = Array.from({ length }, () => pick(random, ID_PIECES)).join("");
    parts.push(pick(random, FORMS)(id), random() < 0.8 ? "；" : pick(random, ID_PIECES));
  }
  return parts.join("");
}

describe("any notice text", () => {
  it("never yields an action for an id that is not a plain name", () => {
    for (let seed = 1; seed <= 2000; seed += 1) {
      const text = randomText(generator(seed));
      const cards = nudgeCards(text);
      for (const card of cards) {
        expect(PLAIN_NAME.test(card.id), `seed ${seed}: ${JSON.stringify(card)}`).toBe(true);
        expect(card.id.length).toBeLessThanOrEqual(128);
      }
      const pass = new Nudges().pass([{ file: "n", cards }], {
        task: () => undefined,
        topic: () => undefined,
      });
      for (const id of [...pass.resume, ...pass.plan]) {
        expect(PLAIN_NAME.test(id), `seed ${seed}: ${id}`).toBe(true);
      }
      const gap = summaryGap(text);
      if (gap !== null) expect(PLAIN_NAME.test(gap.task)).toBe(true);
    }
  });

  it("finds cards in some of the generated texts, so the property is not empty", () => {
    let found = 0;
    for (let seed = 1; seed <= 2000; seed += 1) {
      if (nudgeCards(randomText(generator(seed))).length > 0) found += 1;
    }
    expect(found).toBeGreaterThan(200);
  });
});
