/**
 * Tests for `bin/agg-state.mjs`, the writer of `$MYSHAPE_HOME/agg/` when no
 * supervisor runs, and `bin/agg-watch-inbox.mjs`, which prints the inbox's
 * records. Each test runs the script as a child process against a scratch
 * home. The "with agg-board.mjs" group hands what agg-state wrote to the
 * program the board runs (feed and deliver), so the formats are checked
 * against that program, not only against the spec.
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { boardEnv, PACKAGE_DIR, PROGRAM, type Run } from "./test-home.js";

const AGG_STATE = join(PACKAGE_DIR, "bin", "agg-state.mjs");
const WATCH = join(PACKAGE_DIR, "bin", "agg-watch-inbox.mjs");
/** Each test spawns node a few times, which is slow on a loaded Windows machine. */
const SPAWNS = { timeout: 30_000 };

let home = "";
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "agg-state-"));
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

/** This process's environment with MYSHAPE_HOME set to `myshapeHome`, or left out for null. */
function envWith(myshapeHome: string | null): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env["MYSHAPE_HOME"];
  if (myshapeHome !== null) env["MYSHAPE_HOME"] = myshapeHome;
  return env;
}

function spawnRun(program: string, args: string[], env: NodeJS.ProcessEnv, input = ""): Run {
  const result = spawnSync(process.execPath, [program, ...args], {
    env,
    input,
    encoding: "utf8",
    windowsHide: true,
  });
  if (result.error !== undefined) throw result.error;
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function run(args: string[], myshapeHome: string | null = home): Run {
  return spawnRun(AGG_STATE, args, envWith(myshapeHome));
}

function ok(args: string[]): string {
  const result = run(args);
  expect(result.stderr, `agg-state ${args.join(" ")}`).toBe("");
  expect(result.status).toBe(0);
  return result.stdout;
}

const agg = (...parts: string[]): string => join(home, "agg", ...parts);
const readJson = (name: string): Record<string, unknown> =>
  JSON.parse(readFileSync(agg(name), "utf8")) as Record<string, unknown>;
const tasksOf = (): Record<string, Record<string, unknown>> =>
  readJson("tasks.json")["tasks"] as Record<string, Record<string, unknown>>;
const holdsOf = (): Record<string, Record<string, unknown>> =>
  readJson("holds.json")["holds"] as Record<string, Record<string, unknown>>;
const lines = (file: string): string[] =>
  readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line !== "");
const ISO_SECONDS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

describe("agg-state.mjs: the home", SPAWNS, () => {
  it("refuses to run without an absolute MYSHAPE_HOME, and writes nothing", () => {
    for (const myshapeHome of [null, "relative/home"]) {
      const result = run(["init"], myshapeHome);
      expect(result.status).toBe(2);
      expect(result.stderr).toMatch(/MYSHAPE_HOME/);
    }
    expect(existsSync(agg())).toBe(false);
  });

  it("refuses an unknown command", () => {
    expect(run(["frobnicate"]).status).toBe(2);
  });
});

describe("agg-state.mjs init", SPAWNS, () => {
  it("makes every directory and the three empty state files", () => {
    ok(["init"]);
    for (const dir of ["inbox", "inbox/handled", "answers", "answers/handled", "tags"]) {
      expect(statSync(agg(dir)).isDirectory(), dir).toBe(true);
    }
    expect(readJson("tasks.json")).toEqual({ v: 1, tasks: {} });
    expect(readJson("holds.json")).toEqual({ v: 1, holds: {} });
    expect(readJson("queued.json")).toEqual({ v: 1, queued: [] });
  });

  it("leaves existing state alone when run again", () => {
    ok(["init"]);
    ok(["task", "t1", "kind=ship", "state=working"]);
    ok(["init"]);
    expect(tasksOf()["t1"]?.["state"]).toBe("working");
  });
});

describe("agg-state.mjs task", SPAWNS, () => {
  beforeEach(() => {
    ok(["init"]);
  });

  it("makes a task with the board's defaults and the fields given", () => {
    ok(["task", "t1", "kind=ship", "state=working", "title=Windows support PR"]);
    expect(tasksOf()["t1"]).toEqual({
      detail: "",
      unstarted: false,
      kind: "ship",
      state: "working",
      title: "Windows support PR",
    });
  });

  it("merges later fields into the task and keeps the rest", () => {
    ok(["task", "t1", "kind=ship", "state=working", "detail=first"]);
    ok(["task", "t1", "detail=second", "pr_url=https://example.invalid/pull/1"]);
    const task = tasksOf()["t1"];
    expect(task?.["kind"]).toBe("ship");
    expect(task?.["detail"]).toBe("second");
    expect(task?.["pr_url"]).toBe("https://example.invalid/pull/1");
  });

  it("reads a value as JSON when it is JSON, else as text, and keeps '=' inside a value", () => {
    ok(["task", "t1", "unstarted=true", "cost_usd_estimate=0.42", "pr_url=null", "detail=a=b"]);
    const task = tasksOf()["t1"];
    expect(task?.["unstarted"]).toBe(true);
    expect(task?.["cost_usd_estimate"]).toBe(0.42);
    expect(task?.["pr_url"]).toBeNull();
    expect(task?.["detail"]).toBe("a=b");
  });

  it("keeps Chinese text as written", () => {
    ok(["task", "t1", "detail=PR #68 已開，等 CI 與 review"]);
    expect(tasksOf()["t1"]?.["detail"]).toBe("PR #68 已開，等 CI 與 review");
  });

  it("refuses a task id outside the board's grammar and writes nothing", () => {
    for (const id of [".hidden", "a/b", "has space", "x".repeat(129), ""]) {
      expect(run(["task", id, "state=working"]).status, `id ${JSON.stringify(id)}`).not.toBe(0);
    }
    ok(["task", "x".repeat(128), "state=working"]);
    expect(Object.keys(tasksOf())).toEqual(["x".repeat(128)]);
  });

  it("refuses a field without '='", () => {
    expect(run(["task", "t1", "working"]).status).not.toBe(0);
    expect(readJson("tasks.json")).toEqual({ v: 1, tasks: {} });
  });

  it("leaves no temporary file behind", () => {
    ok(["task", "t1", "state=working"]);
    expect(readdirSync(agg()).filter((name) => name.startsWith("."))).toEqual([]);
  });

  it("drop-task takes one task out and leaves the others", () => {
    ok(["task", "t1", "state=working"]);
    ok(["task", "t2", "state=paused"]);
    ok(["drop-task", "t1"]);
    expect(Object.keys(tasksOf())).toEqual(["t2"]);
  });
});

describe("agg-state.mjs tag", SPAWNS, () => {
  beforeEach(() => {
    ok(["init"]);
  });

  it("appends one '<topic> <UTC time to the second>' line per call", () => {
    ok(["tag", "t1", "topic-a"]);
    ok(["tag", "t1", "topic-b"]);
    const tagLines = lines(agg("tags", "t1"));
    expect(tagLines.map((line) => line.split(" ")[0])).toEqual(["topic-a", "topic-b"]);
    for (const line of tagLines) expect(line.split(" ")[1]).toMatch(ISO_SECONDS);
    expect(readFileSync(agg("tags", "t1"), "utf8").endsWith("\n")).toBe(true);
  });

  it("refuses a topic id outside the grammar, or longer than 64 characters", () => {
    expect(run(["tag", "t1", "bad topic"]).status).not.toBe(0);
    expect(run(["tag", "t1", "x".repeat(65)]).status).not.toBe(0);
    expect(existsSync(agg("tags", "t1"))).toBe(false);
  });
});

describe("agg-state.mjs ledger", SPAWNS, () => {
  beforeEach(() => {
    ok(["init"]);
  });

  it("appends one JSON line per event with v, ts, event, task and the fields", () => {
    const before = Math.floor(Date.now() / 1000);
    ok(["ledger", "task.dispatched", "t1"]);
    ok(["ledger", "task.pr_ready", "t1", "pr=68"]);
    ok(["ledger", "task.status", "t1", "state=working", "text=在跑測試"]);
    const records = lines(agg("ledger.jsonl")).map(
      (line) => JSON.parse(line) as Record<string, unknown>,
    );
    expect(records.map(({ ts: _ts, ...rest }) => rest)).toEqual([
      { v: 1, event: "task.dispatched", task: "t1" },
      { v: 1, event: "task.pr_ready", task: "t1", pr: 68 },
      { v: 1, event: "task.status", task: "t1", state: "working", text: "在跑測試" },
    ]);
    for (const record of records) {
      expect(Number.isInteger(record["ts"])).toBe(true);
      expect(record["ts"]).toBeGreaterThanOrEqual(before);
    }
  });
});

describe("agg-state.mjs hold", SPAWNS, () => {
  beforeEach(() => {
    ok(["init"]);
  });

  it("opens a hold with the board's defaults and prints its question's SHA-256", () => {
    const question = "要用哪個快取？\n選項：A | B";
    const out = ok(["hold", "t1", "快取", question]);
    const hold = holdsOf()["t1"];
    expect(hold).toMatchObject({
      state: "open",
      title: "快取",
      question,
      on_answer: "release",
      origin: "",
      hold_bucket: "live",
      hold_until: null,
      unresolved_blocker_ids: [],
    });
    expect(hold?.["hold_set"]).toMatch(ISO_SECONDS);
    expect(out.trim()).toBe(`question_sha256 ${sha256(question)}`);
  });

  it("takes close as the answer mode", () => {
    ok(["hold", "t1", "title", "question", "close"]);
    expect(holdsOf()["t1"]?.["on_answer"]).toBe("close");
  });

  it("refuses options that are not alone on the last line, and a bad answer mode", () => {
    expect(run(["hold", "t1", "title", "Which one?選項：A | B"]).status).not.toBe(0);
    expect(run(["hold", "t1", "title", "選項：A | B\nmore text"]).status).not.toBe(0);
    expect(run(["hold", "t1", "title", "question", "later"]).status).not.toBe(0);
    expect(readJson("holds.json")).toEqual({ v: 1, holds: {} });
    ok(["hold", "t1", "title", "Which one?\n選項：A | B"]);
  });

  it("close-hold closes it and keeps it on file", () => {
    ok(["hold", "t1", "title", "question"]);
    ok(["close-hold", "t1"]);
    expect(holdsOf()["t1"]?.["state"]).toBe("closed");
  });
});

describe("agg-state.mjs with agg-board.mjs", SPAWNS, () => {
  function board(args: string[], stdin = ""): string {
    const result = spawnRun(PROGRAM, args, boardEnv(home), stdin);
    expect(result.stderr, `agg-board ${args.join(" ")}`).toBe("");
    expect(result.status).toBe(0);
    return result.stdout;
  }

  function deliver(record: Record<string, unknown>): unknown {
    return JSON.parse(board(["deliver"], `${JSON.stringify(record)}\n`));
  }

  beforeEach(() => {
    ok(["init"]);
  });

  it("feed reports the tasks, topics, holds and ledger agg-state wrote", () => {
    ok(["task", "t1", "kind=ship", "state=working", "detail=在跑"]);
    ok(["tag", "t1", "topic-a"]);
    ok(["ledger", "task.dispatched", "t1"]);
    ok(["hold", "t1", "快取", "要用哪個？\n選項：A | B"]);
    const report = JSON.parse(board(["feed", "main", "0", "-"])) as {
      schema: number;
      tasks: { id: string; state: string; detail: string }[];
      topics: Record<string, string>;
      holds: unknown[];
      ledger: { lines: string[] };
    };
    expect(report.schema).toBe(1);
    expect(report.tasks.find((entry) => entry.id === "t1")).toMatchObject({
      state: "working",
      detail: "在跑",
    });
    expect(report.topics["t1"]).toMatch(/^topic-a /);
    expect(report.ledger.lines).toHaveLength(1);
    expect(report.holds).toHaveLength(1);
  });

  it("deliver lands an answer to the hold agg-state opened, by its printed SHA-256", () => {
    ok(["task", "t1", "kind=ship", "state=working"]);
    ok(["tag", "t1", "topic-a"]);
    const sha = ok(["hold", "t1", "快取", "要用哪個？\n選項：A | B"]).trim().split(" ")[1];
    const outcome = deliver({
      v: 1,
      id: "w-test-1",
      attempt: 0,
      kind: "answer",
      home: "main",
      task: "t1",
      answer: "A",
      label: "A",
      mode: "release",
      question_sha256: sha,
      topic: { id: "topic-a", name: "Topic A" },
    });
    expect(outcome).toEqual({ outcome: "delivered" });
    expect(existsSync(agg("answers", "t1.json"))).toBe(true);
    expect(existsSync(agg("inbox", "w-test-1.json"))).toBe(true);
  });

  it("deliver says handled_elsewhere once close-hold closed the hold", () => {
    ok(["task", "t1", "kind=ship", "state=working"]);
    const sha = ok(["hold", "t1", "title", "question"]).trim().split(" ")[1];
    ok(["close-hold", "t1"]);
    const outcome = deliver({
      v: 1,
      id: "w-test-2",
      attempt: 0,
      kind: "answer",
      home: "main",
      task: "t1",
      answer: "A",
      label: "A",
      mode: "release",
      question_sha256: sha,
      topic: null,
    });
    expect(outcome).toEqual({ outcome: "handled_elsewhere" });
  });

  it("deliver refuses a direct message to a task drop-task took out", () => {
    ok(["task", "t1", "kind=ship", "state=working"]);
    ok(["drop-task", "t1"]);
    const outcome = deliver({
      v: 1,
      id: "w-test-3",
      attempt: 0,
      kind: "direct",
      home: "main",
      task: "t1",
      text: "hello",
    });
    expect(outcome).toMatchObject({ outcome: "failed" });
  });
});

/** What one run of agg-watch-inbox.mjs printed, line by line. */
interface Watched {
  status: number | null;
  lines: string[];
  stderr: string;
}

/**
 * Runs agg-watch-inbox.mjs with `args` until it exits, calling `onLine` with each line it prints.
 */
function watch(
  args: string[],
  myshapeHome: string | null,
  onLine: (line: string) => void = () => {},
): Promise<Watched> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [WATCH, ...args], {
      env: envWith(myshapeHome),
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    const printed: string[] = [];
    let pending = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      pending += chunk;
      let end = pending.indexOf("\n");
      while (end !== -1) {
        const line = pending.slice(0, end);
        pending = pending.slice(end + 1);
        printed.push(line);
        onLine(line);
        end = pending.indexOf("\n");
      }
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (status) => {
      resolve({ status, lines: printed, stderr });
    });
  });
}

/** Writes an inbox file the way `deliver` lands one. */
function landRecord(dir: string, name: string, record: Record<string, unknown>): void {
  writeFileSync(join(dir, name), `${JSON.stringify({ v: 1, received_ms: Date.now(), record })}\n`);
}

describe("agg-watch-inbox.mjs", SPAWNS, () => {
  const inbox = (): string => agg("inbox");

  beforeEach(() => {
    mkdirSync(join(inbox(), "handled"), { recursive: true });
  });

  it("prints a file already in $MYSHAPE_HOME/agg/inbox, with a one-line summary", async () => {
    landRecord(inbox(), "w-1.json", {
      v: 1,
      id: "w-1",
      kind: "message",
      topic: { id: "build", name: "建置" },
      text: "先跑\n測試",
    });
    landRecord(inbox(), "w-2.json", { v: 1, id: "w-2", kind: "answer", task: "t1", answer: "A" });
    const result = await watch(["--for", "200"], home);
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(result.lines).toEqual([
      "inbox w-1.json -> message build: 先跑 測試",
      "inbox w-2.json -> answer t1: A",
    ]);
  });

  it("prints a file that lands while it runs, once", async () => {
    landRecord(inbox(), "w-1.json", { v: 1, id: "w-1", kind: "notice", event: "e", text: "x" });
    const result = await watch(["--for", "5000", "--every", "100", inbox()], null, (line) => {
      if (line.startsWith("inbox w-1.json ")) {
        landRecord(inbox(), "w-2.json", { v: 1, id: "w-2", kind: "direct", task: "t1", text: "y" });
      }
    });
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(result.lines).toEqual([
      "inbox w-1.json -> notice e: x",
      "inbox w-2.json -> direct t1: y",
    ]);
  });

  it("skips inbox/handled/, names that start with '.', and other files", async () => {
    landRecord(join(inbox(), "handled"), "w-old.json", { v: 1, id: "w-old", kind: "tag" });
    landRecord(inbox(), ".tmp-w-3.json", { v: 1, id: "w-3", kind: "tag" });
    writeFileSync(join(inbox(), "notes.txt"), "not a record\n");
    landRecord(inbox(), "w-4.json", { v: 1, id: "w-4", kind: "tag" });
    writeFileSync(join(inbox(), "w-5.json"), "{not json");
    const result = await watch(["--for", "200", inbox()], null);
    expect(result.status).toBe(0);
    expect(result.lines).toEqual(["inbox w-4.json -> tag", "inbox w-5.json -> unreadable"]);
  });

  it("refuses to run with no directory and no MYSHAPE_HOME, or a bad --for", async () => {
    expect((await watch(["--for", "200"], null)).status).toBe(2);
    expect((await watch(["--for", "soon", inbox()], null)).status).toBe(2);
  });
});
