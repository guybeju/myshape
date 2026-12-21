// What becomes of the user's message, or a make-up's notice, when its planner
// fails: it is kept and planned again, at most three times, across restarts
// too, and the topic says so. The board program's real deliver lands each
// message; the query is scripted, so a fault that started sessions again and
// again would run out of script, not out of time.

import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import {
  CANARY,
  errorResult,
  Gate,
  init,
  maxTurns,
  plan,
  plannerInit,
  rejected,
  removeScratch,
  result,
  workerOutput,
  type Script,
} from "./harness.test-helper.js";
import { START_MS, World } from "./world.test-helper.js";
import { Supervisor } from "./supervisor.js";

afterAll(removeScratch);

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const KEY = "weekly:20261127T0215Z";
const MISSED = "weekly:20261126T0215Z";
const TEXT = "請加上總計";
const WORK = plan([{ title: "加總計", repo: "app", kind: "ship", prompt: "加上總計" }]);
const CRASHED = "規劃的 session 出錯結束了，細節在 supervisor 的終端機";
const NOT_STARTED = "規劃的 session 沒有開起來，或結果存不下來，細節在 supervisor 的終端機";
const RIDING =
  "一起帶著的訊息留著，議題可以派工時再規劃；已經試完 3 次的，要你在這個議題再寫一則訊息。";
const EMPTY =
  "規劃員看過你的訊息，沒有排出工作。要它做事，在這個議題再寫一則，寫明要做什麼、在哪個 repo。";

const failing = (): Script => ({ messages: [plannerInit("p"), errorResult(["API Error: 500"])] });
const planning = (output: unknown): Script => ({ messages: [plannerInit("p"), result(output)] });
const working = (): Script => ({ messages: [init("w"), result(workerOutput("report"))] });

const again = (tries: number, why: string, wait: string) =>
  `你的訊息還沒有規劃成工作（第 ${tries} 次，最多 3 次）：${why}。訊息留著，大約 ${wait}後再試。不想等，就在這個議題再寫一則訊息，會連同留著的一起規劃。`;
const usedUp = (why: string) =>
  `你的訊息試了 3 次都沒有規劃成工作：${why}。訊息留著，但不會自己再試。排除原因後，在這個議題再寫一則訊息（例如「再試一次」），會連同留著的一起規劃。`;
const word = (text: string, topic = "build", kind = "failed") => ({
  task: `${topic}-unplanned`,
  kind,
  text,
});

function message(world: World, text = TEXT, topic = "build"): void {
  world.deliver({ kind: "message", topic: { id: topic, name: topic }, text });
}

function planners(world: World) {
  return world.query.calls.filter((call) => call.options.cwd === world.plannerDir);
}

/** The words the topics have now: every summary in effect on a word's id. */
function words(world: World) {
  return world.commands.summaries.filter(({ task }) => task.endsWith("-unplanned"));
}

/** Runs passes until nothing new starts, as the timer would. */
async function passes(supervisor: Supervisor, count = 3): Promise<void> {
  for (let i = 0; i < count; i += 1) {
    supervisor.tick();
    await supervisor.idle();
  }
}

async function later(world: World, supervisor: Supervisor, ms: number): Promise<void> {
  world.nowMs += ms;
  await passes(supervisor);
}

/** A world whose topic `build` has a message and whose next `failures` planners fail. */
async function given(failures: number): Promise<{ world: World; supervisor: Supervisor }> {
  const world = new World({ normal: ["build"] });
  for (let i = 0; i < failures; i += 1) world.query.planner.push(failing());
  const supervisor = await world.start();
  message(world);
  await passes(supervisor);
  return { world, supervisor };
}

async function settled(): Promise<void> {
  for (let n = 0; n < 50; n += 1) await new Promise((resolve) => setImmediate(resolve));
}

describe("a message whose planner fails", () => {
  it.each<[string, Script, string]>([
    [
      "a refused start",
      { messages: [init("p", "bypassPermissions")] },
      "session 開始時的權限模式是 bypassPermissions，不是 default，已停下",
    ],
    ["an error result", failing(), CRASHED],
    [
      "an SDK that throws",
      { messages: [plannerInit("p")], error: new Error(`boom ${CANARY}`) },
      CRASHED,
    ],
    ["no start message", { messages: [result(WORK)] }, CRASHED],
    ["no result", { messages: [plannerInit("p")] }, CRASHED],
    [
      "the turn limit",
      { messages: [plannerInit("p"), maxTurns()] },
      "規劃的 session 用完輪數還沒做完",
    ],
    ["an unusable plan", planning({ wrong: true }), "規劃的 session 沒有交回看得懂的結果"],
  ])("is kept after %s, and the topic says why", async (_what, script, why) => {
    const world = new World({ normal: ["build"] });
    world.query.planner.push(script);
    const supervisor = await world.start();
    message(world);
    await passes(supervisor);
    expect(planners(world)).toHaveLength(1);
    expect(planners(world)[0]?.prompts[0]).toContain(TEXT);
    expect(world.inbox()).toEqual({ waiting: ["w-1.json"], handled: [] });
    expect(words(world)).toEqual([word(again(1, why, "10 分鐘"))]);
    expect(readFileSync(join(world.agg, "tags", "build-unplanned"), "utf8")).toBe(
      "build 2026-11-27T02:00:00Z\n",
    );
    expect(world.everyFile().join("\n")).not.toContain(CANARY);
    expect(world.logs.join("\n")).not.toContain(CANARY);
    supervisor.close();
  });

  it("logs the SDK's own words, which the board never shows", async () => {
    const { world, supervisor } = await given(1);
    expect(world.logs).toContain(
      'planner for build gave no usable plan (error: "API Error: 500"); its messages are planned again after 2026-11-27T02:10:00Z',
    );
    expect(JSON.stringify(words(world))).not.toContain("500");
    supervisor.close();
  });

  it("is planned again after 10 minutes, then after an hour, then no more", async () => {
    const { world, supervisor } = await given(9);
    await later(world, supervisor, 10 * MINUTE - 1);
    expect(planners(world)).toHaveLength(1);
    await later(world, supervisor, 1);
    expect(planners(world)).toHaveLength(2);
    expect(planners(world)[1]?.prompts).toEqual(planners(world)[0]?.prompts);
    expect(words(world)).toEqual([word(again(2, CRASHED, "1 小時"))]);
    await later(world, supervisor, HOUR - 1);
    expect(planners(world)).toHaveLength(2);
    await later(world, supervisor, 1);
    expect(planners(world)).toHaveLength(3);
    expect(words(world)).toEqual([word(usedUp(CRASHED))]);
    expect(world.logs.at(-1)).toContain("its messages wait for the user's next one");
    await later(world, supervisor, 100 * HOUR);
    expect(planners(world)).toHaveLength(3);
    expect(world.inbox()).toEqual({ waiting: ["w-1.json"], handled: [] });
    supervisor.close();
  });

  it("starts at most 3 sessions under a lasting fault, however often the supervisor restarts", async () => {
    const world = new World({ normal: ["build"] });
    for (let i = 0; i < 40; i += 1) world.query.planner.push(failing());
    const sessions: number[] = [];
    for (let start = 0; start < 10; start += 1) {
      const supervisor = await world.start();
      if (start === 0) message(world);
      await passes(supervisor);
      sessions.push(planners(world).length);
      await supervisor.stop();
      world.nowMs += start === 0 ? MINUTE : HOUR;
    }
    expect(sessions).toEqual([1, 1, 2, 3, 3, 3, 3, 3, 3, 3]);
    expect(world.inbox().waiting).toEqual(["w-1.json"]);
  });

  it("tries at most 3 times when no session can start, across restarts, and leaves no folder", async () => {
    const world = new World({ normal: ["build"] });
    let tries = 0;
    const folders: string[] = [];
    for (let start = 0; start < 6; start += 1) {
      const supervisor = await world.startWith(9, (options) => {
        tries += 1;
        folders.push(options.env["TMPDIR"] ?? "");
        throw new Error("no session");
      });
      if (start === 0) message(world);
      await passes(supervisor);
      if (start === 0) expect(words(world)).toEqual([word(again(1, NOT_STARTED, "10 分鐘"))]);
      supervisor.close();
      world.nowMs += HOUR;
    }
    expect(tries).toBe(3);
    expect(words(world)).toEqual([word(usedUp(NOT_STARTED))]);
    for (const folder of folders) expect(() => readFileSync(folder)).toThrow("ENOENT");
  });

  it("becomes work at a later try: the message is handled and the word comes down", async () => {
    const { world, supervisor } = await given(1);
    world.query.planner.push(planning(WORK));
    world.query.worker.push(working());
    await later(world, supervisor, 10 * MINUTE);
    expect(Object.keys(world.tasks())).toEqual(["build-1"]);
    expect(world.inbox()).toEqual({ waiting: [], handled: ["w-1.json"] });
    expect(words(world)).toEqual([]);
    const retract = world.commands.calls.find((call) => call.args[0] === "retract");
    expect(retract?.args).toEqual(["retract", "build-unplanned", "failed", "-"]);
    await later(world, supervisor, 100 * HOUR);
    expect(planners(world)).toHaveLength(2);
    supervisor.close();
  });

  it("goes with the user's next message at once, for three new tries", async () => {
    const { world, supervisor } = await given(5);
    await later(world, supervisor, 10 * MINUTE);
    await later(world, supervisor, HOUR);
    message(world, "再試一次");
    await passes(supervisor);
    expect(planners(world)).toHaveLength(4);
    expect(planners(world)[3]?.prompts[0]).toContain(TEXT);
    expect(planners(world)[3]?.prompts[0]).toContain("再試一次");
    expect(words(world)).toEqual([word(again(1, CRASHED, "10 分鐘"))]);
    await later(world, supervisor, 10 * MINUTE);
    expect(planners(world)).toHaveLength(5);
    world.query.planner.push(planning(WORK));
    world.query.worker.push(working());
    await later(world, supervisor, HOUR);
    expect(world.inbox()).toEqual({ waiting: [], handled: ["w-1.json", "w-2.json"] });
    expect(words(world)).toEqual([]);
    supervisor.close();
  });

  it("waits for the running planner when it lands meanwhile, then is planned at once", async () => {
    const world = new World({ normal: ["build"] });
    const gate = new Gate();
    world.query.planner.push({ ...failing(), gate }, planning(WORK));
    world.query.worker.push(working());
    const supervisor = await world.start();
    message(world);
    supervisor.tick();
    await settled();
    message(world, "還有這個");
    supervisor.tick();
    await settled();
    expect(planners(world)).toHaveLength(1);
    gate.open();
    await passes(supervisor);
    expect(planners(world)).toHaveLength(2);
    expect(planners(world)[1]?.prompts[0]).toContain(TEXT);
    expect(planners(world)[1]?.prompts[0]).toContain("還有這個");
    expect(world.inbox().waiting).toEqual([]);
    supervisor.close();
  });

  it("counts a try the supervisor did not live to see the end of", async () => {
    const world = new World({ normal: ["build"] });
    world.query.planner.push({ ...failing(), gate: new Gate() });
    const killed = await world.start();
    message(world);
    killed.tick();
    await settled();
    expect(planners(world)).toHaveLength(1);

    for (let i = 0; i < 9; i += 1) world.query.planner.push(failing());
    const supervisor = await world.start();
    await passes(supervisor);
    expect(planners(world)).toHaveLength(1);
    await later(world, supervisor, 10 * MINUTE);
    expect(words(world)).toEqual([word(again(2, CRASHED, "1 小時"))]);
    await later(world, supervisor, HOUR);
    await later(world, supervisor, 100 * HOUR);
    expect(planners(world)).toHaveLength(3);
    supervisor.close();
  });

  it("is not counted when the supervisor is stopped, and is planned at the next start", async () => {
    const world = new World({ normal: ["build"] });
    world.query.planner.push({ ...failing(), gate: new Gate() });
    const stopped = await world.start();
    message(world);
    stopped.tick();
    await settled();
    await stopped.stop();
    expect(words(world)).toEqual([]);

    world.query.planner.push(failing());
    const supervisor = await world.start();
    await passes(supervisor);
    expect(words(world)).toEqual([word(again(1, CRASHED, "10 分鐘"))]);
    supervisor.close();
  });

  it("is not planned early by a stall.nudge on its topic", async () => {
    const { world, supervisor } = await given(5);
    world.deliver({
      kind: "notice",
      event: "stall.nudge",
      text: "看板提醒：議題「b」（id build）沒有任何開著的工作，滿 3 天成為「沒人處理的議題」。",
    });
    await passes(supervisor);
    expect(planners(world)).toHaveLength(1);
    expect(world.logs).toContain(
      "stall.nudge: topic build: its messages wait for their next try, or for the user's next one; nothing done",
    );
    expect(world.inbox().waiting).toEqual(["w-1.json"]);
    supervisor.close();
  });

  it("follows its topic into the one it was merged into, and the word with it", async () => {
    const { world, supervisor } = await given(1);
    const path = join(world.home, "data", "topics.json");
    const doc = JSON.parse(readFileSync(path, "utf8")) as Record<string, Record<string, unknown>>;
    const goal = { name: "議題 all", goal: "g", created_at: "2026-11-27T00:00:00Z" };
    writeFileSync(
      path,
      JSON.stringify({
        ...doc,
        topics: { all: goal },
        queues: { high: [], normal: ["all"], later: [] },
        merged: { build: "all" },
      }),
    );
    await passes(supervisor);
    expect(planners(world)).toHaveLength(1);
    world.query.planner.push(planning(plan([])));
    await later(world, supervisor, 10 * MINUTE);
    expect(planners(world)[1]?.prompts[0]).toContain(TEXT);
    expect(words(world)).toEqual([word(EMPTY, "all", "report")]);
    supervisor.close();
  });

  it("goes to a worker that takes input on its topic, and the word comes down", async () => {
    const { world, supervisor } = await given(1);
    world.seedQueued([{ id: "build-1", topic: "build" }]);
    supervisor.close();
    const gate = new Gate();
    world.query.worker.push({ ...working(), gate });
    const next = await world.start();
    next.tick();
    await settled();
    next.tick();
    await settled();
    expect(world.inbox()).toEqual({ waiting: [], handled: ["w-1.json"] });
    gate.open();
    await next.idle();
    expect(words(world)).toEqual([]);
    expect(planners(world)).toHaveLength(1);
    next.close();
  });

  it("keeps its topic from being proposed closed", async () => {
    const pr = "https://github.com/o/r/pull/7";
    const world = new World({ normal: ["build"] });
    world.query.planner.push(planning(WORK), failing());
    const ready = workerOutput("ready", { pr_url: pr });
    world.query.worker.push({ messages: [init("w"), result(ready)] });
    const supervisor = await world.start();
    await passes(supervisor);
    message(world);
    await passes(supervisor);
    expect(words(world)).toHaveLength(1);
    world.commands.prStates.set(pr, "MERGED");
    await supervisor.pollPullRequests();
    expect(world.tasks()["build-1"]?.state).toBe("done");
    expect(world.boardWrites().filter((args) => args[0] === "close-propose")).toEqual([]);
    supervisor.close();
  });
});

describe("a plan that was taken", () => {
  it("is never planned twice when its message cannot be moved, and says so once a run", async () => {
    const world = new World({ normal: ["build"] });
    world.query.planner.push(planning(WORK), planning(WORK), planning(WORK));
    for (let i = 0; i < 3; i += 1) world.query.worker.push(working());
    const supervisor = await world.start();
    message(world);
    const handled = join(world.agg, "inbox", "handled");
    chmodSync(handled, 0o500);
    await passes(supervisor);
    supervisor.close();
    const next = await world.start();
    await passes(next);
    expect(planners(world)).toHaveLength(1);
    expect(Object.keys(world.tasks())).toEqual(["build-1"]);
    expect(world.inbox().waiting).toEqual(["w-1.json"]);
    const unmoved = world.logs.filter((line) =>
      line.includes("w-1.json was handled but not moved"),
    );
    expect(unmoved).toHaveLength(2);
    chmodSync(handled, 0o700);
    await passes(next);
    expect(world.inbox()).toEqual({ waiting: [], handled: ["w-1.json"] });
    expect(planners(world)).toHaveLength(1);
    next.close();
  });

  it("leaves nothing on record of a message that was moved", async () => {
    const { world, supervisor } = await given(1);
    world.query.planner.push(planning(WORK));
    world.query.worker.push(working());
    await later(world, supervisor, 10 * MINUTE);
    expect(world.inbox()).toEqual({ waiting: [], handled: ["w-1.json"] });
    const { unplanned } = JSON.parse(readFileSync(join(world.agg, "queued.json"), "utf8"));
    expect(unplanned).toEqual({});
    supervisor.close();
  });

  it("has its message moved before its hashtags are sent", async () => {
    const world = new World({ normal: ["build"] });
    world.query.planner.push(planning(plan([], [{ name: "帳務", change: "new" }])));
    const at: string[][] = [];
    const deps = world.deps();
    const supervisor = await Supervisor.start(world.settings(), {
      ...deps,
      run: (request) => {
        if (request.args[0] === "hashtag") at.push(world.inbox().waiting);
        return deps.run(request);
      },
    });
    message(world);
    await passes(supervisor);
    expect(at).toEqual([[]]);
    supervisor.close();
  });

  it("is undone whole when the queue cannot be written, and its message planned again", async () => {
    const world = new World({ normal: ["build"] });
    const asking = {
      ...WORK,
      question: { title: "哪種", text: "哪種總計？", options: ["A", "B"] },
    };
    const gate = new Gate();
    world.query.planner.push({ ...planning(asking), gate }, planning(asking));
    const supervisor = await world.start();
    message(world);
    supervisor.tick();
    await settled();
    chmodSync(world.agg, 0o500);
    gate.open();
    await supervisor.idle();
    expect(supervisor.snapshot().queued).toEqual([]);
    chmodSync(world.agg, 0o700);
    expect(words(world)).toEqual([word(again(1, NOT_STARTED, "10 分鐘"))]);
    world.query.worker.push(working());
    await later(world, supervisor, 10 * MINUTE);
    expect(Object.keys(world.tasks())).toEqual(["build-1"]);
    expect(world.query.calls.at(-1)?.prompts[0]).toContain("哪種總計？");
    expect(world.inbox().waiting).toEqual([]);
    supervisor.close();
  });

  it("starts no session when the try cannot be written down first", async () => {
    const world = new World({ normal: ["build"] });
    world.query.planner.push(planning(WORK));
    const supervisor = await world.start();
    message(world);
    chmodSync(world.agg, 0o500);
    await passes(supervisor);
    chmodSync(world.agg, 0o700);
    expect(planners(world)).toEqual([]);
    expect(words(world)).toEqual([word(again(1, NOT_STARTED, "10 分鐘"))]);
    world.query.worker.push(working());
    await later(world, supervisor, 10 * MINUTE);
    expect(Object.keys(world.tasks())).toEqual(["build-1"]);
    supervisor.close();
  });

  it.each([
    ["is empty", plan([])],
    [
      "names only repositories that are not listed",
      { ...WORK, tasks: [{ ...WORK.tasks[0], repo: "other" }] },
    ],
  ])(
    "that %s handles the message, and the topic says no work came of it",
    async (_what, output) => {
      const world = new World({ normal: ["build"] });
      for (let i = 0; i < 3; i += 1) world.query.planner.push(planning(output));
      const supervisor = await world.start();
      message(world);
      await passes(supervisor);
      expect(world.inbox()).toEqual({ waiting: [], handled: ["w-1.json"] });
      expect(words(world)).toEqual([word(EMPTY, "build", "report")]);
      await later(world, supervisor, 100 * HOUR);
      expect(planners(world)).toHaveLength(1);
      message(world, "那加這個");
      await passes(supervisor);
      expect(words(world)).toEqual([word(EMPTY, "build", "report")]);
      expect(world.commands.calls.filter((call) => call.args[0] === "retract")).toHaveLength(1);
      supervisor.close();
    },
  );

  it("that is empty says nothing when there was no message", async () => {
    const world = new World({ normal: ["build"] });
    world.query.planner.push(planning(plan([])));
    const supervisor = await world.start();
    await passes(supervisor);
    expect(planners(world)).toHaveLength(1);
    expect(words(world)).toEqual([]);
    supervisor.close();
  });
});

describe("a topic with no message whose planner fails", () => {
  it("says so, and is planned again after a restart as before", async () => {
    const world = new World({ normal: ["build"] });
    world.query.planner.push(failing(), planning(WORK));
    const supervisor = await world.start();
    await passes(supervisor);
    expect(planners(world)).toHaveLength(1);
    expect(words(world)).toEqual([
      word(`這個議題沒有規劃成：${CRASHED}。要再規劃，在這個議題寫一則訊息。`),
    ]);
    supervisor.close();
    world.query.worker.push(working());
    const next = await world.start();
    await passes(next);
    expect(planners(world)).toHaveLength(2);
    expect(words(world)).toEqual([]);
    next.close();
  });
});

describe("a make-up whose planner fails", () => {
  function missedWorld(failures: number, queues = { later: ["weekly"] } as object): World {
    const world = new World(queues);
    world.writeSchedules({ weekly: { topic: "weekly", rt: "soft-rt" } });
    for (let i = 0; i < failures; i += 1) world.query.planner.push(failing());
    return world;
  }
  const retry = (tries: number, wait: string) =>
    `錯過的這一場（${MISSED}）還沒有補做（第 ${tries} 次，最多 3 次）：${CRASHED}。大約 ${wait}後再試，除非下一場先到。`;
  const gaveUp = (how: string) => `錯過的這一場（${MISSED}）不補做了：${CRASHED}。要做，${how}`;

  it("keeps its notice, says so, and is made up at a later try, also after a restart", async () => {
    const world = missedWorld(1);
    const supervisor = await world.start();
    world.notice("schedule.missed", MISSED, "weekly", { rt: "soft-rt" });
    await passes(supervisor);
    expect(planners(world)).toHaveLength(1);
    expect(world.inbox().waiting).toEqual(["w-1.json"]);
    expect(words(world)).toEqual([word(retry(1, "10 分鐘"), "weekly")]);
    supervisor.close();
    world.query.planner.push(planning(WORK));
    world.query.worker.push(working());
    const next = await world.start();
    await passes(next);
    expect(planners(world)).toHaveLength(1);
    await later(world, next, 10 * MINUTE);
    expect(Object.keys(world.tasks())).toEqual(["weekly-at-20261126T0215Z-makeup-1"]);
    expect(world.inbox()).toEqual({ waiting: [], handled: ["w-1.json"] });
    expect(words(world)).toEqual([]);
    next.close();
  });

  it.each([
    ["in 暫緩", { later: ["weekly"] }, "把議題移出「暫緩」，再寫一則訊息說明要做什麼。"],
    ["not in 暫緩", { normal: ["weekly"] }, "在這個議題寫一則訊息說明要做什麼。"],
  ])("is given up after the third, on a topic %s", async (_where, queues, how) => {
    const world = missedWorld(9, queues);
    // The topic has work already, so only the make-up starts planners.
    world.seedQueued([]);
    const supervisor = await world.start();
    world.notice("schedule.missed", MISSED, "weekly", { rt: "soft-rt" });
    await passes(supervisor, 1);
    const makeUps = () =>
      planners(world).filter((call) => call.prompts.join("").includes("20261126T0215Z"));
    expect(makeUps()).toHaveLength(1);
    await later(world, supervisor, 10 * MINUTE);
    await later(world, supervisor, HOUR);
    expect(makeUps()).toHaveLength(3);
    expect(world.inbox()).toEqual({ waiting: [], handled: ["w-1.json"] });
    expect(words(world)).toEqual([word(gaveUp(how), "weekly")]);
    await later(world, supervisor, 100 * HOUR);
    expect(makeUps()).toHaveLength(3);
    supervisor.close();
  });

  it("is given up when the next occurrence comes before the next try", async () => {
    const world = missedWorld(9);
    const supervisor = await world.start();
    const expires = new Date(START_MS + 10 * MINUTE).toISOString();
    world.notice("schedule.missed", MISSED, "weekly", { rt: "soft-rt", expires_at: expires });
    await passes(supervisor);
    expect(world.inbox().waiting).toEqual([]);
    expect(words(world)).toEqual([
      word(gaveUp("把議題移出「暫緩」，再寫一則訊息說明要做什麼。"), "weekly"),
    ]);
    supervisor.close();
  });

  it("starts one session when it found nothing to do and its notice cannot be moved", async () => {
    const world = missedWorld(0);
    for (let i = 0; i < 5; i += 1) world.query.planner.push(planning(plan([])));
    const handled = join(world.agg, "inbox", "handled");
    let left = 4;
    const supervisor = await world.startWith(5, () => {
      if (left === 0) chmodSync(handled, 0o700);
      left -= 1;
    });
    world.notice("schedule.missed", MISSED, "weekly", { rt: "soft-rt" });
    chmodSync(handled, 0o500);
    await passes(supervisor);
    expect(planners(world)).toHaveLength(1);
    chmodSync(handled, 0o700);
    await passes(supervisor);
    expect(world.inbox()).toEqual({ waiting: [], handled: ["w-1.json"] });
    expect(planners(world)).toHaveLength(1);
    supervisor.close();
  });

  it("keeps the message it took along, which counts no try", async () => {
    const world = missedWorld(1);
    const supervisor = await world.start();
    message(world, TEXT, "weekly");
    world.notice("schedule.missed", MISSED, "weekly", { rt: "soft-rt" });
    await passes(supervisor);
    expect(planners(world)[0]?.prompts[0]).toContain(TEXT);
    expect(words(world)).toEqual([word(`${retry(1, "10 分鐘")}${RIDING}`, "weekly")]);
    const { unplanned } = JSON.parse(readFileSync(join(world.agg, "queued.json"), "utf8"));
    expect(unplanned).toEqual({ "w-2.json": { tries: 1, next: "2026-11-27T02:10:00Z" } });
    supervisor.close();
  });
});

describe("an occurrence whose planner fails", () => {
  it("says so, and keeps the message it took along", async () => {
    const world = new World({ later: ["weekly"] });
    world.nowMs = Date.parse("2026-11-27T02:15:00Z");
    world.writeSchedules(
      { weekly: { topic: "weekly" } },
      { [KEY]: { at: "2026-11-27T02:15:00Z" } },
    );
    world.query.planner.push(failing(), failing());
    const supervisor = await world.start();
    message(world, TEXT, "weekly");
    await passes(supervisor);
    expect(planners(world)).toHaveLength(1);
    expect(world.inbox().waiting).toEqual(["w-1.json"]);
    expect(words(world)).toEqual([
      word(
        `排程的這一場（${KEY}）沒有規劃成：${CRASHED}。在這一場結束前重開 supervisor，會再試一次。${RIDING}`,
        "weekly",
      ),
    ]);
    supervisor.close();
  });
});

describe("an occurrence that fails on a topic whose messages are used up", () => {
  it("leaves a word that still says to write a new message", async () => {
    const { world, supervisor } = await given(4);
    await later(world, supervisor, 10 * MINUTE);
    await later(world, supervisor, HOUR);
    expect(words(world)).toEqual([word(usedUp(CRASHED))]);

    const key = "weekly:20261127T0415Z";
    const at = "2026-11-27T04:15:00Z";
    world.writeSchedules({ weekly: { topic: "build" } }, { [key]: { at } });
    await later(world, supervisor, Date.parse(at) - world.nowMs);
    expect(planners(world)).toHaveLength(4);
    expect(words(world)).toEqual([
      word(
        `排程的這一場（${key}）沒有規劃成：${CRASHED}。在這一場結束前重開 supervisor，會再試一次。${RIDING}`,
      ),
    ]);
    await later(world, supervisor, 2 * HOUR);
    expect(planners(world)).toHaveLength(4);
    expect(world.inbox().waiting).toEqual(["w-1.json"]);
    supervisor.close();
  });
});

describe("a quota end whose reset time has passed", () => {
  const PAST = START_MS / 1000 - 3600;
  const spent = (start: object): Script => ({
    messages: [start, rejected(PAST), errorResult(["limit"], 429)],
  });

  it("holds a message's planner back 10 minutes each time, and counts no try", async () => {
    const world = new World({ normal: ["build"] });
    for (let i = 0; i < 9; i += 1) world.query.planner.push(spent(plannerInit("p")));
    const supervisor = await world.start();
    message(world);
    for (let round = 1; round <= 4; round += 1) {
      await passes(supervisor);
      expect(planners(world)).toHaveLength(round);
      world.nowMs += 10 * MINUTE;
    }
    expect(world.inbox().waiting).toEqual(["w-1.json"]);
    expect(words(world)).toEqual([]);
    supervisor.close();
  });

  it("takes back its own try only, not one another topic's planner counted meanwhile", async () => {
    const world = new World({ normal: ["build", "docs"] });
    const gate = new Gate();
    world.query.planner.push({ ...spent(plannerInit("p")), gate }, failing());
    const supervisor = await world.start();
    message(world, TEXT, "build");
    message(world, TEXT, "docs");
    supervisor.tick();
    await settled();
    expect(words(world).map(({ task }) => task)).toEqual(["docs-unplanned"]);
    gate.open();
    await supervisor.idle();
    const stored = JSON.parse(readFileSync(join(world.agg, "queued.json"), "utf8")) as object;
    expect(stored).toMatchObject({ unplanned: { "w-2.json": { tries: 1 } } });
    expect(stored).not.toHaveProperty(["unplanned", "w-1.json"]);
    supervisor.close();
  });

  it("holds a paused worker back 10 minutes too", async () => {
    const world = new World({ normal: ["build"] });
    world.seedQueued([{ id: "build-1", topic: "build" }]);
    for (let i = 0; i < 9; i += 1) world.query.worker.push(spent(init("w")));
    const supervisor = await world.start();
    await passes(supervisor);
    expect(world.query.calls).toHaveLength(1);
    await later(world, supervisor, 10 * MINUTE);
    expect(world.query.calls).toHaveLength(2);
    supervisor.close();
  });
});
