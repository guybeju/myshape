// What a topic says after the supervisor was killed (a crash, a power cut)
// while a planner ran. The try counts, so the next start puts the topic's
// word right, once, and gives a make-up up whose last try it was. A kill is
// played by leaving a supervisor alone at a gate that never opens; the script
// has more failing planners than any case may start.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import {
  errorResult,
  Gate,
  plannerInit,
  removeScratch,
  type Script,
} from "./harness.test-helper.js";
import { readBoard } from "./board-files.js";
import { parseInboxFile } from "./inbox.js";
import { lostTries } from "./lost-tries.js";
import type { Supervisor } from "./supervisor.js";
import { Unplanned } from "./unplanned.js";
import { START_MS, World } from "./world.test-helper.js";

afterAll(removeScratch);

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** The clock before each of the three tries. */
const WAITS = [0, 10 * MINUTE, HOUR];
const MISSED = "weekly:20261126T0215Z";
const CUT = "規劃到一半 supervisor 就被中斷了（例如電腦關機）";
const CRASHED = "規劃的 session 出錯結束了，細節在 supervisor 的終端機";
const RIDING =
  "一起帶著的訊息留著，議題可以派工時再規劃；已經試完 3 次的，要你在這個議題再寫一則訊息。";

const failing = (): Script => ({ messages: [plannerInit("p"), errorResult(["API Error: 500"])] });
const since = (nth: number) => `從那一次開始算，滿 ${nth === 1 ? "10 分鐘" : "1 小時"}後再試`;
const again = (nth: number) =>
  `你的訊息還沒有規劃成工作（第 ${nth} 次，最多 3 次）：${CUT}。訊息留著，${since(nth)}。不想等，就在這個議題再寫一則訊息，會連同留著的一起規劃。`;
const usedUp = (why: string) =>
  `你的訊息試了 3 次都沒有規劃成工作：${why}。訊息留著，但不會自己再試。排除原因後，在這個議題再寫一則訊息（例如「再試一次」），會連同留著的一起規劃。`;
const makeUpAgain = (nth: number) =>
  `錯過的這一場（${MISSED}）還沒有補做（第 ${nth} 次，最多 3 次）：${CUT}。${since(nth)}，除非下一場先到。`;
const givenUp = (how = "把議題移出「暫緩」，再寫一則訊息說明要做什麼。") =>
  `錯過的這一場（${MISSED}）不補做了：${CUT}。要做，${how}`;

/** The texts of the words the topics have now. */
function words(world: World): string[] {
  return world.commands.summaries
    .filter(({ task }) => task.endsWith("-unplanned"))
    .map(({ text }) => text);
}

function wordWrites(world: World): number {
  return world.commands.calls.filter(({ args }) => /^(summary|retract)$/.test(args[0] ?? ""))
    .length;
}

function planners(world: World): number {
  return world.query.calls.filter((call) => call.options.cwd === world.plannerDir).length;
}

function message(world: World, text = "請加上總計", topic = "build"): void {
  const record = { kind: "message", topic: { id: topic, name: topic }, text };
  expect(world.deliver(record)).toEqual({ outcome: "delivered" });
}

function missed(world: World, extra: { expires_at?: string } = {}): void {
  const notice = world.notice("schedule.missed", MISSED, "weekly", { rt: "soft-rt", ...extra });
  expect(notice).toEqual({ outcome: "delivered" });
}

function stored(world: World): { queued: unknown[]; unplanned: Record<string, object> } {
  return JSON.parse(readFileSync(join(world.agg, "queued.json"), "utf8"));
}

async function settled(): Promise<void> {
  for (let n = 0; n < 50; n += 1) await new Promise((resolve) => setImmediate(resolve));
}

async function passes(supervisor: Supervisor, count = 3): Promise<void> {
  for (let i = 0; i < count; i += 1) {
    supervisor.tick();
    await supervisor.idle();
  }
}

/** Starts a supervisor whose next planner never ends, runs a pass, and leaves it there: killed. */
async function killedUnderPlanner(world: World): Promise<void> {
  const before = planners(world);
  world.query.planner.unshift({ messages: [plannerInit("p")], gate: new Gate() });
  const supervisor = await world.start();
  supervisor.tick();
  await settled();
  expect(planners(world), "the planner the kill cuts off").toBe(before + 1);
}

/** Tries that end in an error or by a kill, each at its time, from the first on. */
async function tries(world: World, how: readonly ("kill" | "fail")[]): Promise<void> {
  for (const [index, end] of how.entries()) {
    world.nowMs += WAITS[index] ?? 0;
    if (end === "kill") await killedUnderPlanner(world);
    else {
      const supervisor = await world.start();
      await passes(supervisor, 1);
      supervisor.close();
    }
  }
}

/** A world set up by a first start, so the board can deliver, with failing planners to spare. */
async function setUp(queues: object): Promise<World> {
  const world = new World(queues);
  for (let i = 0; i < 9; i += 1) world.query.planner.push(failing());
  (await world.start()).close();
  return world;
}

async function buildWorld(): Promise<World> {
  const world = await setUp({ normal: ["build"] });
  message(world);
  return world;
}

async function weeklyWorld(queues: object = { later: ["weekly"] }): Promise<World> {
  const world = await setUp(queues);
  world.writeSchedules({ weekly: { topic: "weekly", rt: "soft-rt" } });
  return world;
}

/** Restarts twice at the same time: the word is put right by the first, and left by the second. */
async function restartedTwice(world: World): Promise<Supervisor> {
  const first = await world.start();
  first.close();
  const writes = wordWrites(world);
  const next = await world.start();
  expect(wordWrites(world), "the second start writes no word").toBe(writes);
  return next;
}

describe("a message whose planner the supervisor was killed under", () => {
  it.each([
    ["the first", ["kill"], again(1)],
    ["the second, after one that failed", ["fail", "kill"], again(2)],
    ["the second, after another kill", ["kill", "kill"], again(2)],
    ["the third, after two that failed", ["fail", "fail", "kill"], usedUp(CUT)],
    ["all three", ["kill", "kill", "kill"], usedUp(CUT)],
  ] as const)("has its topic say so at the next start: %s", async (_what, how, text) => {
    const world = await buildWorld();
    await tries(world, how);
    const supervisor = await restartedTwice(world);
    expect(words(world)).toEqual([text]);
    expect(planners(world)).toBe(how.length);
    expect(world.inbox().waiting).toEqual(["w-1.json"]);
    expect(world.logs).toContainEqual(
      expect.stringContaining("the last supervisor ended under the planner for build; "),
    );
    world.nowMs += 100 * HOUR;
    await passes(supervisor);
    world.nowMs += 100 * HOUR;
    await passes(supervisor);
    world.nowMs += 100 * HOUR;
    await passes(supervisor);
    expect(planners(world), "three sessions in all, as before").toBe(3);
    expect(words(world)).toEqual([usedUp(how.length === 3 ? CUT : CRASHED)]);
    supervisor.close();
  });

  it("is told of no wait and no end when a new one has landed meanwhile", async () => {
    const world = await buildWorld();
    await tries(world, ["fail", "fail", "kill"]);
    message(world, "再試一次");
    const supervisor = await world.start();
    expect(words(world)).toEqual([]);
    expect(stored(world).unplanned["w-1.json"], "told").not.toHaveProperty("running");
    await passes(supervisor, 1);
    expect(planners(world)).toBe(4);
    expect(world.query.calls.at(-1)?.prompts[0]).toContain("請加上總計");
    expect(words(world)[0]).toContain(`（第 1 次，最多 3 次）：${CRASHED}`);
    supervisor.close();
  });

  it("goes with a new one written after the word was put right", async () => {
    const world = await buildWorld();
    await tries(world, ["kill", "kill", "kill"]);
    const supervisor = await world.start();
    await passes(supervisor);
    message(world, "再試一次");
    await passes(supervisor);
    expect(planners(world)).toBe(4);
    expect(words(world)[0]).toContain(`（第 1 次，最多 3 次）：${CRASHED}`);
    supervisor.close();
  });

  it("follows its topic into the one it was merged into", async () => {
    const world = await buildWorld();
    await tries(world, ["fail", "kill"]);
    const path = join(world.home, "data", "topics.json");
    const doc = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    const all = { name: "議題 all", goal: "g", created_at: "2026-11-27T00:00:00Z" };
    const queues = { high: [], normal: ["all"], later: [] };
    writeFileSync(
      path,
      JSON.stringify({ ...doc, topics: { all }, queues, merged: { build: "all" } }),
    );
    const supervisor = await world.start();
    expect(world.commands.summaries).toEqual([
      { task: "all-unplanned", kind: "failed", text: again(2) },
    ]);
    supervisor.close();
  });

  it("is told at a later start when the board's files cannot be read at this one", async () => {
    const world = await buildWorld();
    await tries(world, ["kill"]);
    const path = join(world.home, "data", "topics.json");
    const text = readFileSync(path, "utf8");
    writeFileSync(path, "{");
    const first = await world.start();
    first.close();
    expect(words(world)).toEqual([]);
    expect(world.logs).toContainEqual(
      expect.stringContaining("the topics are not told of planners cut off by a kill: "),
    );
    writeFileSync(path, text);
    const supervisor = await world.start();
    expect(words(world)).toEqual([again(1)]);
    supervisor.close();
  });

  it("leaves a word alone that is still true, and says nothing of a stop or a quota end", async () => {
    const world = await buildWorld();
    await tries(world, ["fail"]);
    const told = words(world);
    const writes = wordWrites(world);
    const stopped = await world.start();
    world.query.planner.unshift({ messages: [plannerInit("p")], gate: new Gate() });
    world.nowMs += 10 * MINUTE;
    stopped.tick();
    await settled();
    await stopped.stop();
    const supervisor = await world.start();
    expect(words(world)).toEqual(told);
    expect(wordWrites(world)).toBe(writes);
    supervisor.close();
  });

  it("stays as it was when an older supervisor left no note of a running planner", async () => {
    const world = await buildWorld();
    await tries(world, ["fail", "fail"]);
    const told = words(world);
    const { queued } = stored(world);
    const unplanned = { "w-1.json": { tries: 3, next: null } };
    writeFileSync(join(world.agg, "queued.json"), JSON.stringify({ v: 1, queued, unplanned }));
    const supervisor = await world.start();
    await passes(supervisor);
    expect(words(world)).toEqual(told);
    expect(planners(world)).toBe(2);
    message(world, "再試一次");
    await passes(supervisor);
    expect(planners(world)).toBe(3);
    supervisor.close();
  });
});

describe("what is no lost try", () => {
  it("is anything in the inbox no planner ran for, or whose plan is taken", async () => {
    const world = await weeklyWorld();
    missed(world);
    message(world, "a", "weekly");
    message(world, "b", "weekly");
    world.notice("schedule.upcoming", MISSED, "weekly");
    world.deliver({ kind: "notice", event: "stall.nudge", text: "看板提醒" });
    const items = world.inbox().waiting.map((file) => {
      const item = parseInboxFile(file, readFileSync(join(world.agg, "inbox", file), "utf8"));
      if (item === undefined) throw new Error(`${file} is no action`);
      return item;
    });
    expect(items).toHaveLength(5);
    const record = new Unplanned(new Map(), new Set());
    const lost = () => lostTries(items, record, readBoard(world.home), START_MS);
    expect(lost()).toEqual([]);
    record.planned(["w-1.json", "w-2.json"]);
    expect(lost()).toEqual([]);
    record.failed(["w-1.json", "w-2.json", "w-3.json"], 1, START_MS, null);
    expect(lost()).toEqual([]);
    record.begin(["w-4.json"], START_MS);
    expect(lost(), "a notice of an occurrence to come is no make-up").toEqual([]);
    record.begin(["w-1.json"], START_MS);
    expect(lost().map(({ files, riding }) => ({ files, riding }))).toEqual([
      { files: ["w-1.json"], riding: true },
    ]);
    record.begin(["w-2.json"], START_MS);
    expect(lost().map(({ files }) => files)).toEqual([["w-2.json", "w-3.json"], ["w-1.json"]]);
  });
});

describe("a make-up whose planner the supervisor was killed under", () => {
  it.each([
    ["the first", ["kill"], makeUpAgain(1), []],
    ["the second", ["fail", "kill"], makeUpAgain(2), []],
    ["the third", ["fail", "fail", "kill"], givenUp(), ["w-1.json"]],
    ["all three", ["kill", "kill", "kill"], givenUp(), ["w-1.json"]],
  ] as const)("has its topic say so at the next start: %s", async (_what, how, text, handled) => {
    const world = await weeklyWorld();
    missed(world);
    await tries(world, how);
    const supervisor = await restartedTwice(world);
    expect(words(world)).toEqual([text]);
    await passes(supervisor, 1);
    expect(planners(world)).toBe(how.length);
    expect(world.inbox().handled).toEqual(handled);
    for (let i = 0; i < 3; i += 1) {
      world.nowMs += 100 * HOUR;
      await passes(supervisor);
    }
    expect(planners(world), "three sessions in all, as before").toBe(3);
    expect(world.inbox()).toEqual({ waiting: [], handled: ["w-1.json"] });
    supervisor.close();
  });

  it("is given up when its schedule's next occurrence comes before its next try", async () => {
    const world = await weeklyWorld();
    missed(world, { expires_at: new Date(START_MS + 10 * MINUTE).toISOString() });
    await tries(world, ["kill"]);
    const supervisor = await world.start();
    await passes(supervisor);
    expect(words(world)).toEqual([givenUp()]);
    expect(world.inbox()).toEqual({ waiting: [], handled: ["w-1.json"] });
    expect(planners(world)).toBe(1);
    supervisor.close();
  });

  it("is given up when the next occurrence came while no supervisor ran", async () => {
    const world = await weeklyWorld();
    missed(world, { expires_at: new Date(START_MS + HOUR).toISOString() });
    await tries(world, ["kill"]);
    world.nowMs = START_MS + HOUR;
    const supervisor = await world.start();
    await passes(supervisor);
    expect(words(world)).toEqual([givenUp()]);
    expect(world.inbox()).toEqual({ waiting: [], handled: ["w-1.json"] });
    expect(planners(world)).toBe(1);
    supervisor.close();
  });

  it("speaks for the messages it took along, and names the way for a topic not in 暫緩", async () => {
    const world = await weeklyWorld({ normal: ["weekly"] });
    missed(world);
    message(world, "順便", "weekly");
    await tries(world, ["kill", "kill", "kill"]);
    const supervisor = await world.start();
    expect(words(world)).toEqual([`${givenUp("在這個議題寫一則訊息說明要做什麼。")}${RIDING}`]);
    supervisor.close();
  });

  it("is given up too when an older supervisor was killed under the last try", async () => {
    const world = await weeklyWorld();
    missed(world);
    await tries(world, ["fail", "fail"]);
    const unplanned = { "w-1.json": { tries: 3, next: null } };
    writeFileSync(join(world.agg, "queued.json"), JSON.stringify({ v: 1, queued: [], unplanned }));
    const supervisor = await world.start();
    await passes(supervisor);
    expect(words(world)).toEqual([givenUp()]);
    expect(world.inbox()).toEqual({ waiting: [], handled: ["w-1.json"] });
    expect(planners(world)).toBe(2);
    supervisor.close();
  });
});
