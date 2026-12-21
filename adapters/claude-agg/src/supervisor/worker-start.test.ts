// What becomes of a worker whose session cannot start: its task ends as
// failed, the topic says why and what to do, no folder made for the session
// stays unlogged, and nothing tries it again by itself. The query is
// scripted and each fault has a cap, so a supervisor that started sessions
// again and again would run out of script, not out of time.

import { chmodSync, existsSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import {
  CANARY,
  Gate,
  init,
  jam,
  plan,
  plannerInit,
  removeScratch,
  result,
  workerOutput,
} from "./harness.test-helper.js";
import { IDENTITY_ROOT } from "./git-identity.js";
import type { QueryOptions } from "./sdk.js";
import { Supervisor, type Deps } from "./supervisor.js";
import { World } from "./world.test-helper.js";

afterAll(removeScratch);

/** The most sessions a double lets fail. */
const CAP = 4;
const TOPIC_NUDGE =
  "看板提醒：議題「b」（id build）沒有任何開著的工作，滿 3 天成為「沒人處理的議題」。";
const DETAILS = "細節在 supervisor 的終端機";
const TO_DO =
  "這一次什麼都沒有做，也不會自己再試。排除原因後，在這個議題寫一則訊息，寫明要做什麼，就會重新規劃；議題在「暫緩」時，先把它移出來。";

const notStarted = (why: string) => `worker 沒有開起來：${why}`;
const word = (why: string, task = "build-1") => ({
  task,
  kind: "failed",
  text: `${notStarted(why)}。${TO_DO}`,
});

function coded(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

/** A world with `build-1` queued on the topic `build`. */
function queuedWorld(): World {
  const world = new World({ normal: ["build"] });
  world.seedQueued([{ id: "build-1", topic: "build" }]);
  return world;
}

/** Starts a supervisor with some of its dependencies replaced. */
function startAs(world: World, deps: Partial<Deps>): Promise<Supervisor> {
  return Supervisor.start(world.settings(), { ...world.deps(), ...deps });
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

function planners(world: World) {
  return world.query.calls.filter((call) => call.options.cwd === world.plannerDir);
}

/** The session folders that are there: temporary ones, and git identity ones. */
function folders(world: World): string[] {
  const identities = join(world.root, IDENTITY_ROOT);
  return [
    ...readdirSync(world.root).filter((name) => name.startsWith("cagg-")),
    ...(existsSync(identities) ? readdirSync(identities) : []),
  ];
}

/** `build-1` paused with a recorded session, as a supervisor killed under its worker leaves it. */
async function pausedWorld(): Promise<World> {
  const world = queuedWorld();
  world.query.worker.push({ messages: [init("w1")], gate: new Gate() });
  const killed = await world.start();
  killed.tick();
  await settled();
  expect(world.tasks()["build-1"]).toMatchObject({ state: "working", session_id: "w1" });
  return world;
}

/** Has the user write to `build-1`, which resumes its session. */
function direct(world: World): void {
  world.deliver({ kind: "direct", home: "main", task: "build-1", text: "接著做" });
}

describe("a worker whose session cannot start", () => {
  it.each([
    ["the disk is full", coded("ENOSPC", `ENOSPC: no space, ${CANARY}`), "磁碟滿了"],
    ["the user's share of the disk is full", coded("EDQUOT", "EDQUOT: quota"), "磁碟滿了"],
    ["a folder may not be written", coded("EACCES", "EACCES: denied"), "沒有權限寫入要用的資料夾"],
    ["anything else", new Error("spawn failed"), "開 worker 的 session 時出錯"],
  ])("ends its task as failed when %s, and the topic says so", async (_what, error, why) => {
    const world = queuedWorld();
    let tries = 0;
    const supervisor = await world.startWith(CAP, () => {
      tries += 1;
      throw error;
    });
    await passes(supervisor);
    expect(tries).toBe(1);
    expect(world.tasks()["build-1"]).toMatchObject({
      state: "failed",
      detail: notStarted(`${why}，${DETAILS}`),
      unstarted: false,
    });
    expect(world.commands.summaries).toEqual([word(`${why}，${DETAILS}`)]);
    expect(world.events("build-1").at(-2)).toBe(
      `status failed ${notStarted(`${why}，${DETAILS}`)}`,
    );
    expect(world.commands.allWorktrees()).toEqual([]);
    expect(world.logs.filter((line) => line.startsWith("task build-1: "))).toEqual([
      expect.stringContaining("task build-1: its session did not start: "),
    ]);
    expect(world.logs.join("\n")).toContain(error.message.split(":")[0]);
    expect(world.everyFile().join("\n")).not.toContain(CANARY);
    supervisor.close();

    const next = await world.start();
    await passes(next);
    expect(world.query.calls, "a restart does not try it again").toEqual([]);
    expect(world.tasks()["build-1"]?.state).toBe("failed");
    next.close();
  });

  it("ends as failed when no temporary folder can be made", async () => {
    const world = queuedWorld();
    let tries = 0;
    const supervisor = await startAs(world, {
      get tmpRoot() {
        tries += 1;
        return tries <= CAP ? join(world.root, "missing") : world.root;
      },
    });
    await passes(supervisor);
    expect(tries).toBe(1);
    expect(world.query.calls).toEqual([]);
    expect(world.tasks()["build-1"]?.state).toBe("failed");
    expect(world.commands.summaries).toEqual([word(`開 worker 的 session 時出錯，${DETAILS}`)]);
    supervisor.close();
  });

  it("ends as failed when git cannot be run to make its worktree", async () => {
    const world = queuedWorld();
    const { run } = world.deps();
    const supervisor = await startAs(world, {
      run: (request) => {
        if (request.args.includes("add")) throw coded("ENOENT", "spawn git ENOENT");
        return run(request);
      },
    });
    await passes(supervisor);
    expect(world.query.calls).toEqual([]);
    expect(world.tasks()["build-1"]?.state).not.toBe("working");
    expect(world.commands.summaries).toEqual([word(`開 worker 的 session 時出錯，${DETAILS}`)]);
    supervisor.close();
  });

  it("ends as failed, filed under its topic, when its claim could not be written", async () => {
    const world = queuedWorld();
    const { log } = world.deps();
    const supervisor = await startAs(world, {
      log: (line) => {
        if (line.includes("did not start")) chmodSync(world.agg, 0o700);
        log(line);
      },
    });
    chmodSync(world.agg, 0o500);
    supervisor.tick();
    await supervisor.idle();
    chmodSync(world.agg, 0o700);
    expect(world.query.calls).toEqual([]);
    expect(world.tasks()["build-1"]).toMatchObject({
      state: "failed",
      detail: notStarted(`沒有權限寫入要用的資料夾，${DETAILS}`),
    });
    expect(world.tasks()["build-1"]).not.toHaveProperty("worktree");
    expect(existsSync(join(world.agg, "tags", "build-1"))).toBe(true);
    expect(supervisor.snapshot().queued).toEqual([]);
    expect(world.commands.summaries).toEqual([word(`沒有權限寫入要用的資料夾，${DETAILS}`)]);
    supervisor.close();
  });

  it("ends as failed when it was to go on with a session it had", async () => {
    const world = await pausedWorld();
    let tries = 0;
    const supervisor = await world.startWith(CAP, () => {
      tries += 1;
      throw coded("ENOSPC", "ENOSPC: no space");
    });
    direct(world);
    await passes(supervisor);
    expect(tries).toBe(1);
    expect(world.tasks()["build-1"]?.state).toBe("failed");
    expect(world.commands.summaries).toEqual([word(`磁碟滿了，${DETAILS}`)]);
    supervisor.close();
  });

  it("keeps the worktree when an earlier session left commits in it, and the topic still says why", async () => {
    const world = await pausedWorld();
    world.commands.unpushed.set("agg/build-1", 2);
    const supervisor = await world.startWith(CAP, () => {
      throw coded("ENOSPC", "ENOSPC: no space");
    });
    direct(world);
    await passes(supervisor);
    expect(world.tasks()["build-1"]).toMatchObject({
      state: "blocked",
      detail: "worktree 還有沒推的提交",
      worktree: join(world.root, "build-1"),
    });
    expect(world.commands.summaries).toEqual([word(`磁碟滿了，${DETAILS}`)]);
    supervisor.close();
  });

  it("is left for the next start when the supervisor was stopping", async () => {
    const world = queuedWorld();
    const stops: Promise<void>[] = [];
    const supervisor: Supervisor = await world.startWith(CAP, () => {
      stops.push(supervisor.stop());
      throw new Error("aborted");
    });
    supervisor.tick();
    await supervisor.idle();
    await Promise.all(stops);
    expect(stops).toHaveLength(1);
    expect(world.commands.summaries).toEqual([]);
    expect(world.logs.filter((line) => line.includes("build-1"))).toEqual([
      'task build-1: its session did not start: "aborted"',
    ]);
    expect(world.tasks()["build-1"]?.state).toBe("working");
    expect(folders(world)).toEqual([]);
    const next = await world.start();
    expect(world.tasks()["build-1"]?.state).toBe("paused");
    next.close();
  });

  it("is planned anew once the user writes to the topic", async () => {
    const world = queuedWorld();
    const supervisor = await world.startWith(1, () => {
      throw new Error("no session");
    });
    await passes(supervisor);
    world.query.planner.push({
      messages: [
        plannerInit("p"),
        result(plan([{ title: "再做", repo: "app", kind: "ship", prompt: "做" }])),
      ],
    });
    world.query.worker.push({ messages: [init("w"), result(workerOutput("report"))] });
    world.deliver({ kind: "message", topic: { id: "build", name: "build" }, text: "再試一次" });
    await passes(supervisor);
    expect(planners(world)[0]?.prompts[0]).toContain("worker 沒有開起來");
    expect(world.tasks()["build-2"]?.state).toBe("done");
    supervisor.close();
  });

  it("starts no planner through the board's nudge on its topic", async () => {
    const world = queuedWorld();
    const supervisor = await world.startWith(1, () => {
      throw new Error("no session");
    });
    await passes(supervisor);
    world.deliver({ kind: "notice", event: "stall.nudge", text: TOPIC_NUDGE });
    await passes(supervisor);
    expect(planners(world)).toEqual([]);
    expect(world.inbox().waiting).toEqual([]);
    expect(world.logs).toContain(
      "stall.nudge: topic build: a worker of it could not start, and waits for the user's message; nothing done",
    );
    supervisor.close();
  });
});

describe("a task that failed in another way", () => {
  it("does not hold back the board's nudge on its topic", async () => {
    const world = queuedWorld();
    world.commands.failAdd = true;
    let claimed: unknown;
    world.commands.onWorktreeAdd = () => (claimed = world.tasks()["build-1"]);
    const supervisor = await world.start();
    await passes(supervisor);
    expect(claimed, "as it is while the worktree is made").toMatchObject({
      state: "working",
      unstarted: true,
      worktree: join(world.root, "build-1"),
    });
    expect(world.tasks()["build-1"]?.state).toBe("failed");
    expect(world.events("build-1")).not.toContain("task.cleaned_up");
    world.query.planner.push({ messages: [plannerInit("p"), result(plan([]))] });
    world.deliver({ kind: "notice", event: "stall.nudge", text: TOPIC_NUDGE });
    await passes(supervisor);
    expect(planners(world)).toHaveLength(1);
    supervisor.close();
  });
});

describe("the folders of a worker whose session cannot start", () => {
  const throwing = (before: (options: QueryOptions) => void) => (options: QueryOptions) => {
    before(options);
    throw new Error("no session");
  };

  it("are both removed", async () => {
    const world = queuedWorld();
    let there: string[] = [];
    const supervisor = await world.startWith(
      CAP,
      throwing(() => (there = folders(world))),
    );
    await passes(supervisor);
    expect(there).toHaveLength(2);
    expect(folders(world)).toEqual([]);
    expect(existsSync(join(world.root, IDENTITY_ROOT)), "their parent stays").toBe(true);
    supervisor.close();
  });

  it.each([
    ["temporary", (env: QueryOptions["env"]) => env["TMPDIR"] ?? ""],
    ["git identity", (env: QueryOptions["env"]) => dirname(env["GIT_CONFIG_GLOBAL"] ?? "")],
  ])("are logged when the %s one cannot be removed, and the other goes", async (_, stuckOf) => {
    const world = queuedWorld();
    let stuck = "";
    const supervisor = await world.startWith(
      CAP,
      throwing(({ env }) => {
        stuck = stuckOf(env);
        jam(stuck);
      }),
    );
    await passes(supervisor);
    expect(folders(world)).toEqual([stuck.split("/").at(-1)]);
    expect(world.logs.filter((line) => line.startsWith("could not remove"))).toEqual([
      `could not remove the session folder ${stuck} (EACCES); it stays`,
    ]);
    expect(world.tasks()["build-1"]?.state).toBe("failed");
    supervisor.close();
  });

  it("leave none when the identity folder cannot be made after the temporary one", async () => {
    const world = queuedWorld();
    const supervisor = await world.start();
    writeFileSync(join(world.root, IDENTITY_ROOT), "a file where the folder goes");
    supervisor.tick();
    await supervisor.idle();
    expect(readdirSync(world.root).filter((name) => name.startsWith("cagg-"))).toEqual([]);
    expect(world.tasks()["build-1"]?.state).toBe("failed");
    supervisor.close();
  });
});
