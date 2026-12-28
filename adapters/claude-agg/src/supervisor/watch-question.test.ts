// A push that a watch stops, from the worker's push_branch call to the user's
// answer and the next push: the question on the task, what each answer does,
// what a worker's own question does not, a restart in between, and the queue
// entry that keeps a watch's topic. Scripted sessions, the fake commands with
// the push repository's git played on top, and the board program's real feed
// and deliver.

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import type { HoldEntry, QueuedEntry, WatchesFile } from "#agg/state-files.js";
import { runProgram } from "#agg/test-home.js";

import type { RunCommand } from "./commands.js";
import { FORGE_TEXT } from "./forge.js";
import {
  errorResult,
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
import { Supervisor } from "./supervisor.js";
import { DO_NOT_PUSH, LOOKED, WATCH_TEXT, WATCHES_FILE } from "./watches.js";
import {
  HEAD,
  OTHER_HEAD,
  trigger,
  watch,
  watchesFile,
  writeWatches,
} from "./watches.test-helper.js";
import { World } from "./world.test-helper.js";

afterAll(removeScratch);

const TASK = "build-1";
const PR = "https://github.com/owner/app/pull/7";
const PUSH = { mcp: { server: "forge", tool: "push_branch", args: {} } };
const TIP = "e".repeat(40);
const BASE = "c".repeat(40);

/** The worker's branch as the push repository's git sees it, and what was pushed. */
class Branch {
  head = HEAD;
  files = ["src/forge.ts"];
  github = false;
  bases = [BASE];
  readonly pushed: string[] = [];

  constructor(private readonly rest: RunCommand) {}

  readonly run: RunCommand = async (request) => {
    const sub = request.args.slice(2).join(" ");
    if (request.file !== "git" || sub.includes("--remotes")) return this.rest(request);
    if (sub.startsWith("push ")) this.pushed.push(request.args.at(-1) ?? "");
    const played = this.answers().find(([start]) => sub.startsWith(start));
    return played === undefined
      ? this.rest(request)
      : { status: played[2] ?? 0, stdout: played[1], stderr: "" };
  };

  private answers(): [string, string, number?][] {
    return [
      ["remote get-url", "https://github.com/owner/app.git\n"],
      ["ls-remote", `${TIP}\trefs/heads/main\n`],
      ["fetch", ""],
      ["cat-file", ""],
      ["rev-parse", `${this.head}\n`],
      ["merge-base", `${this.bases.join("\n")}\n`],
      ["rev-list", "1\n"],
      ["diff --quiet", "", this.github ? 1 : 0],
      ["diff --no-renames", this.files.map((name) => `${name}\0`).join("")],
      ["push", ""],
    ];
  }
}

interface Scene {
  world: World;
  branch: Branch;
  start: () => Promise<Supervisor>;
}

/** A topic `build` whose one task runs these worker sessions, with `watches` in place. */
function scene(watches: WatchesFile | string, ...sessions: (object[] | Script)[]): Scene {
  const world = new World({ normal: ["build"] });
  const task = { title: "建起來", repo: "app", kind: "ship", prompt: "照目標做" };
  world.query.planner.push({ messages: [plannerInit("p1"), result(plan([task]), 0.01)] });
  for (const session of sessions)
    world.query.worker.push(Array.isArray(session) ? { messages: session } : session);
  world.seedQueued([]);
  writeWatches(world.agg, watches);
  const branch = new Branch(world.commands.run);
  const start = () => Supervisor.start(world.settings(), { ...world.deps(), run: branch.run });
  return { world, branch, start };
}

const pushes = (output: object) => [init("w1"), PUSH, result(output)];
const DONE = pushes(workerOutput("ready", { pr_url: PR }));

async function pass(supervisor: Supervisor): Promise<void> {
  supervisor.tick();
  await supervisor.idle();
}

async function run({ start }: Scene): Promise<Supervisor> {
  const supervisor = await start();
  await pass(supervisor);
  return supervisor;
}

function holdOf(world: World): HoldEntry | undefined {
  return world.holds()[TASK] as HoldEntry | undefined;
}

function watchesNow(world: World): WatchesFile {
  return JSON.parse(readFileSync(join(world.agg, WATCHES_FILE), "utf8")) as WatchesFile;
}

function feed(world: World) {
  const out = runProgram(world.home, ["feed", "main", "0", "-"]);
  expect(out.status, out.stderr).toBe(0);
  return JSON.parse(out.stdout) as { holds: object[]; queued: QueuedEntry[] };
}

const WATCHED = watchesFile(watch());
const MARK = {
  head: HEAD,
  hits: [{ id: "forge-look", k: [1], files: ['"src/forge.ts"'], more: 0 }],
};

describe("a push that a watch stops", () => {
  it("opens the question on the task, which waits and keeps its worktree", async () => {
    const at = scene(WATCHED, DONE);
    const supervisor = await run(at);
    const { world, branch } = at;
    expect(branch.pushed).toEqual([]);
    const hold = holdOf(world);
    expect(hold).toMatchObject({ state: "open", on_answer: "release", watch: MARK });
    expect(hold?.question).toContain(HEAD);
    expect(hold?.question).toContain(join(world.root, ".claude-agg-push", "app.git"));
    expect(world.tasks()[TASK]).toMatchObject({ state: "blocked", pr_url: null });
    expect(world.tasks()[TASK]?.detail).toContain("等使用者決定：把關「推送前的檢查」");
    expect(world.tasks()[TASK]?.worktree).toBe(join(world.root, TASK));
    expect(world.commands.summaries).toEqual([]);
    expect(world.events(TASK).join()).not.toMatch(/failed|pr_ready/);
    supervisor.close();
  });

  it("shows the board the question and its two choices, and nothing of the record", async () => {
    const at = scene(WATCHED, DONE);
    const supervisor = await run(at);
    const [shown] = feed(at.world).holds as { question: string }[];
    expect(shown?.question.endsWith("\n選項：看過了，推送 | 不要推送")).toBe(true);
    expect(shown).not.toHaveProperty("watch");
    supervisor.close();
  });

  it("still reaches the board when every limit of a watch and of a question is met", async () => {
    const long = "字".repeat(200);
    const watches = Array.from({ length: 100 }, (_, n) =>
      watch({
        id: `w${n}`.padEnd(60, "x"),
        title: long,
        // oxlint-disable-next-line unicorn/no-thenable -- the record's field name, a string.
        then: long,
        triggers: [trigger({ k: n + 1, paths: [`${n}/`.padStart(200, "字"), "src/"] })],
      }),
    );
    const at = scene({ v: 1, next_k: 101, watches }, DONE);
    at.branch.files = Array.from({ length: 100 }, (_, n) => `src/${"字".repeat(300)}${n}`);
    at.branch.bases = Array.from({ length: 200 }, (_, n) => n.toString(16).padStart(40, "0"));
    const supervisor = await run(at);
    expect(holdOf(at.world)?.watch?.hits).toHaveLength(100);
    expect(Buffer.byteLength(holdOf(at.world)?.question ?? "")).toBeLessThan(40_000);
    const shown = feed(at.world);
    expect(shown.holds).toHaveLength(1);
    expect(shown.queued).toHaveLength(100);
    expect(Buffer.byteLength(JSON.stringify(shown))).toBeLessThan(200_000);
    supervisor.close();
  });

  const OWN = { title: "x", text: "y", options: ["a", "b"] };
  it.each<[string, object[] | Script]>([
    ["says it failed", pushes(workerOutput("failed"))],
    ["reports", pushes(workerOutput("report"))],
    ["asks a question of its own", pushes(workerOutput("report", { question: OWN }))],
    ["hands back nothing that can be read", pushes({})],
    ["runs out of turns", [init("w1"), PUSH, maxTurns()]],
    ["crashes", { messages: [init("w1"), PUSH], error: new Error("gone") }],
  ])("asks also when the worker %s", async (_what, session) => {
    const at = scene(WATCHED, session);
    const supervisor = await run(at);
    expect(holdOf(at.world)?.watch).toEqual(MARK);
    expect(at.world.tasks()[TASK]?.state).toBe("blocked");
    expect(at.world.tasks()[TASK]?.worktree).toBeDefined();
    expect(at.world.commands.summaries).toEqual([]);
    supervisor.close();
  });

  it("asks when the quota ends the session, and only the answer goes on with it", async () => {
    const at = scene(WATCHED, [init("w1"), PUSH, rejected(), errorResult(["limit"], 429)], DONE);
    const supervisor = await run(at);
    expect(holdOf(at.world)?.watch).toEqual(MARK);
    expect(at.world.tasks()[TASK]?.state).toBe("paused");
    at.world.nowMs += 24 * 3_600_000;
    await pass(supervisor);
    expect(at.branch.pushed).toEqual([]);
    at.world.answer(TASK, LOOKED);
    await pass(supervisor);
    expect(at.branch.pushed).toEqual([`${HEAD}:refs/heads/agg/${TASK}`]);
    supervisor.close();
  });

  it("asks nothing when the worker took the change out again and pushed that", async () => {
    const at = scene(WATCHED, DONE);
    at.branch.files = [];
    const supervisor = await run(at);
    expect(holdOf(at.world)).toBeUndefined();
    expect(at.branch.pushed).toHaveLength(1);
    supervisor.close();
  });

  it("fails the task, as before, when the watches cannot be used", async () => {
    const at = scene("{", DONE);
    const supervisor = await run(at);
    const path = join(at.world.agg, WATCHES_FILE);
    const refusal = FORGE_TEXT.refused(WATCH_TEXT.unreadable(path, "it is not valid JSON"));
    expect(at.world.commands.summaries).toEqual([{ task: TASK, kind: "failed", text: refusal }]);
    expect(at.world.tasks()[TASK]?.state).toBe("failed");
    expect(holdOf(at.world)).toBeUndefined();
    expect(at.world.logs.join("\n")).toContain(`${path} cannot be used`);
    supervisor.close();
  });
});

describe("the answer to a watch's question", () => {
  it("看過了，推送 lets that commit through, and the task goes on", async () => {
    const at = scene(WATCHED, DONE, DONE);
    const supervisor = await run(at);
    expect(at.world.answer(TASK, "看過了，推送")).toEqual({ outcome: "delivered" });
    await pass(supervisor);
    expect(watchesNow(at.world).watches[0]?.clears).toEqual([
      { head: HEAD, k: [1], at: "2026-11-27T02:00:00Z" },
    ]);
    expect(at.branch.pushed).toEqual([`${HEAD}:refs/heads/agg/${TASK}`]);
    expect(holdOf(at.world)?.state).toBe("closed");
    expect(at.world.tasks()[TASK]).toMatchObject({ state: "done", pr_url: PR });
    expect(at.world.query.calls.at(-1)?.options.resume).toBe("w1");
    supervisor.close();
  });

  it("不要推送 refuses that commit from then on, without asking again", async () => {
    const at = scene(WATCHED, DONE, DONE);
    const supervisor = await run(at);
    at.world.answer(TASK, "不要推送");
    await pass(supervisor);
    expect(watchesNow(at.world).watches[0]).toMatchObject({
      clears: [],
      refusals: [{ head: HEAD, k: [1] }],
    });
    expect(at.branch.pushed).toEqual([]);
    expect(holdOf(at.world)?.state).toBe("closed");
    expect(at.world.commands.summaries).toEqual([
      { task: TASK, kind: "failed", text: FORGE_TEXT.refused(WATCH_TEXT.refusedBefore(HEAD)) },
    ]);
    supervisor.close();
  });

  it("asks again when the worker comes back with a new commit", async () => {
    const at = scene(WATCHED, DONE, DONE);
    const supervisor = await run(at);
    const first = holdOf(at.world)?.question ?? "";
    at.world.answer(TASK, LOOKED);
    at.branch.head = OTHER_HEAD;
    await pass(supervisor);
    expect(at.branch.pushed).toEqual([]);
    expect(holdOf(at.world)).toMatchObject({ state: "open", watch: { head: OTHER_HEAD } });

    // The answer to the first commit, given late: the board's program does not take it, and one
    // that is there all the same answers nothing.
    const record = {
      kind: "answer",
      home: "main",
      task: TASK,
      answer: LOOKED,
      label: LOOKED,
      mode: "release",
      question_sha256: createHash("sha256").update(first).digest("hex"),
      topic: null,
    };
    expect(at.world.deliver(record)).toEqual({ outcome: "handled_elsewhere" });
    const landed = JSON.stringify({
      v: 1,
      received_ms: 1,
      record: { v: 1, id: "w-late", attempt: 0, ...record },
    });
    writeFileSync(join(at.world.agg, "answers", `${TASK}.json`), landed);
    writeFileSync(join(at.world.agg, "inbox", "w-late.json"), landed);
    await pass(supervisor);
    expect(holdOf(at.world)?.state).toBe("open");
    expect(watchesNow(at.world).watches[0]?.clears.map(({ head }) => head)).toEqual([HEAD]);
    supervisor.close();
  });

  it("asks the same again after an answer in other words", async () => {
    const at = scene(WATCHED, DONE, DONE);
    const supervisor = await run(at);
    const { question } = holdOf(at.world) ?? {};
    at.world.answer(TASK, "先等一下");
    await pass(supervisor);
    expect(watchesNow(at.world)).toEqual(WATCHED);
    expect(at.branch.pushed).toEqual([]);
    expect(holdOf(at.world)).toMatchObject({ state: "open", question, watch: MARK });
    supervisor.close();
  });

  it("lets nothing through when a worker's own question looks the same", async () => {
    const real = scene(WATCHED, DONE);
    const first = await run(real);
    const hold = holdOf(real.world);
    first.close();
    const text = hold?.question.split("\n").slice(0, -1).join("\n") ?? "";
    const question = { title: hold?.title, text, options: [LOOKED, DO_NOT_PUSH], watch: MARK };
    const copied = [init("w1"), result(workerOutput("report", { question }))];
    const at = scene(WATCHED, copied, DONE);
    const supervisor = await run(at);
    expect(holdOf(at.world)).toMatchObject({ state: "open", question: hold?.question });
    expect(holdOf(at.world)).not.toHaveProperty("watch");
    at.world.answer(TASK, LOOKED);
    await pass(supervisor);
    expect(watchesNow(at.world)).toEqual(WATCHED);
    expect(at.branch.pushed).toEqual([]);
    expect(holdOf(at.world)).toMatchObject({ state: "open", watch: MARK });
    supervisor.close();
  });

  it("lets no change under .github/ through", async () => {
    const at = scene(WATCHED, DONE, DONE);
    const supervisor = await run(at);
    at.world.answer(TASK, LOOKED);
    at.branch.github = true;
    await pass(supervisor);
    expect(watchesNow(at.world).watches[0]?.clears).toHaveLength(1);
    expect(at.branch.pushed).toEqual([]);
    expect(at.world.commands.summaries.at(-1)?.text).toBe(FORGE_TEXT.refused(FORGE_TEXT.github));
    supervisor.close();
  });

  it("goes on without a record when the watches cannot be used by then", async () => {
    const at = scene(WATCHED, DONE, DONE);
    const supervisor = await run(at);
    at.world.answer(TASK, LOOKED);
    writeWatches(at.world.agg, "{");
    await pass(supervisor);
    expect(at.world.logs.join("\n")).toContain("was not recorded, so its push asks again");
    expect(at.branch.pushed).toEqual([]);
    expect(at.world.tasks()[TASK]?.state).toBe("failed");
    supervisor.close();
  });
});

describe("a restart", () => {
  it("keeps the open question, and what was let through stays so", async () => {
    const at = scene(WATCHED, DONE, DONE, DONE);
    (await run(at)).close();
    const asked = holdOf(at.world);
    const second = await run(at);
    expect(holdOf(at.world)).toEqual(asked);
    expect(at.world.tasks()[TASK]?.state).toBe("blocked");
    at.world.answer(TASK, LOOKED);
    await pass(second);
    expect(at.branch.pushed).toHaveLength(1);
    second.close();
    const { clears } = watchesNow(at.world).watches[0] ?? {};
    (await run(at)).close();
    expect(clears).toHaveLength(1);
    expect(watchesNow(at.world).watches[0]?.clears).toEqual(clears);
  });
});

describe("the queue entry of a watch", () => {
  const entry = (world: World) => world.queued().filter(({ kind }) => kind === "watch");
  const landed = [init("w1"), result(workerOutput("landed"))];

  it("is on the board under its topic until its date, and is never started", async () => {
    const at = scene(WATCHED, landed);
    const supervisor = await run(at);
    await pass(supervisor);
    await pass(supervisor);
    expect(entry(at.world)).toHaveLength(1);
    expect(feed(at.world).queued).toEqual([
      expect.objectContaining({
        id: "forge-look.watch",
        kind: "watch",
        topic_hint: "build",
        hold: expect.stringContaining("把關中"),
        hold_until: "2027-01-31",
        turn: false,
      }),
    ]);
    expect(at.world.query.calls).toHaveLength(2);
    expect(Object.keys(at.world.tasks())).toEqual([TASK]);
    expect(supervisor.snapshot().queued).toEqual([]);
    expect(at.world.query.calls[0]?.prompts[0]).not.toContain("forge-look");
    supervisor.close();
  });

  it("starts nothing when the board says nobody takes care of it", async () => {
    const at = scene(WATCHED, landed);
    const supervisor = await run(at);
    at.world.deliver({
      kind: "notice",
      event: "stall.nudge",
      text: "看板提醒：這些卡沒有人接手，期限到了就交給使用者決定：議題「X」（id build）的 main/forge-look.watch（停著，滿 3 天交給使用者）。",
    });
    expect(at.world.inbox().waiting).toHaveLength(1);
    await pass(supervisor);
    await pass(supervisor);
    expect(at.world.inbox().waiting).toEqual([]);
    expect(at.world.logs.join("\n")).toContain("stall.nudge: main/forge-look.watch");
    expect(at.world.query.calls).toHaveLength(2);
    expect(entry(at.world)).toHaveLength(1);
    supervisor.close();
  });

  it("keeps its topic from being proposed closed, also through a merge, and no other", async () => {
    const proposals = async (topic: string, merged?: boolean) => {
      const at = scene(watchesFile(watch({ topic })), landed);
      const path = join(at.world.home, "data", "topics.json");
      const doc = JSON.parse(readFileSync(path, "utf8")) as { merged: Record<string, string> };
      if (merged === true) doc.merged = { [topic]: "build" };
      writeFileSync(path, JSON.stringify(doc));
      const supervisor = await run(at);
      supervisor.close();
      return at.world.boardWrites().filter(([command]) => command === "close-propose").length;
    };
    expect(await proposals("build")).toBe(0);
    expect(await proposals("old", true)).toBe(0);
    expect(await proposals("other")).toBe(1);
  });

  it("follows the watches at a start, and stays while they cannot be used", async () => {
    const at = scene(WATCHED, landed);
    (await run(at)).close();
    const before = entry(at.world);
    writeWatches(at.world.agg, "{");
    (await run(at)).close();
    expect(entry(at.world)).toEqual(before);
    writeWatches(
      at.world.agg,
      watchesFile(watch({ triggers: [trigger()], hold_until: "2027-03-01" })),
    );
    (await run(at)).close();
    expect(entry(at.world).map((each) => each.hold_until)).toEqual(["2027-03-01"]);
    writeWatches(at.world.agg, watchesFile());
    (await run(at)).close();
    expect(entry(at.world)).toEqual([]);
  });
});
