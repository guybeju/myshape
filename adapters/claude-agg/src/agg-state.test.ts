/**
 * Tests for `bin/agg-state.mjs`, the writer of `$MYSHAPE_HOME/agg/` when no
 * supervisor runs, and `bin/agg-watch-inbox.mjs`, which prints the inbox's
 * records. Each test runs the script as a child process against a scratch
 * home. The "with agg-board.mjs" group hands what agg-state wrote to the
 * program the board runs (feed and deliver), so the formats are checked
 * against that program, not only against the spec.
 */
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { PACKAGE_DIR, type Run, runProgram, snapshot } from "./test-home.js";

const AGG_STATE = join(PACKAGE_DIR, "bin", "agg-state.mjs");
const WATCH = join(PACKAGE_DIR, "bin", "agg-watch-inbox.mjs");
/** Each test spawns node a few times, which is slow on a loaded Windows machine. */
const SPAWNS = { timeout: 30_000 };
/**
 * A child agg-state run still running after this is killed, so a run that never ends fails its
 * test instead of hanging the suite (vitest cannot interrupt a test blocked in spawnSync). Every
 * run, the 5 s lock wait included, ends well before it.
 */
const RUN_TIMEOUT_MS = 20_000;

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

function run(args: string[], myshapeHome: string | null = home): Run {
  return runProgram(home, args, "", AGG_STATE, envWith(myshapeHome), RUN_TIMEOUT_MS);
}

/** Runs agg-state without waiting for it, so several runs overlap. */
function runAsync(args: string[]): Promise<Run> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [AGG_STATE, ...args], {
      env: envWith(home),
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      timeout: 60_000,
      killSignal: "SIGKILL",
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (status) => {
      resolve({ status, stdout, stderr });
    });
  });
}

function ok(args: string[]): string {
  const result = run(args);
  expect(result.stderr, `agg-state ${args.join(" ")}`).toBe("");
  expect(result.status).toBe(0);
  return result.stdout;
}

/** Runs agg-state, expects it to fail with `status`, and returns its stderr. */
function fails(args: string[], status: number): string {
  const result = run(args);
  expect(result.status, `agg-state ${args.join(" ")}: ${result.stderr}`).toBe(status);
  expect(result.stdout).toBe("");
  expect(result.stderr).toMatch(/^agg-state: .+\n$/);
  return result.stderr;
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

/** Writes answers/<task>.json the way `deliver` lands an answer. */
function landAnswer(task: string, id: string, question: string): string {
  const text = `${JSON.stringify({
    v: 1,
    received_ms: Date.now(),
    record: {
      v: 1,
      id,
      attempt: 0,
      kind: "answer",
      task,
      answer: "A",
      question_sha256: sha256(question),
    },
  })}\n`;
  writeFileSync(agg("answers", `${task}.json`), text);
  return text;
}

describe("agg-state.mjs: the home and exit codes", SPAWNS, () => {
  it("refuses to run without an absolute MYSHAPE_HOME with exit 2, and writes nothing", () => {
    for (const myshapeHome of [null, "relative/home"]) {
      const result = run(["init"], myshapeHome);
      expect(result.status).toBe(2);
      expect(result.stderr).toMatch(/MYSHAPE_HOME/);
    }
    expect(existsSync(agg())).toBe(false);
  });

  it("refuses no command and an unknown command with exit 2", () => {
    for (const args of [[], ["frobnicate"], ["constructor"]]) {
      expect(fails(args, 2)).toMatch(/usage: agg-state\.mjs init\|task\|/);
    }
  });

  it("refuses every command but init with exit 2 before init, and writes nothing", () => {
    for (const args of [
      ["task", "t1", "kind=ship", "state=working"],
      ["tag", "t1", "topic-a"],
      ["ledger", "task.dispatched", "t1"],
      ["hold", "t1", "title", "question"],
      ["show"],
    ]) {
      expect(fails(args, 2)).toMatch(/run agg-state\.mjs init first/);
    }
    expect(existsSync(agg())).toBe(false);
  });

  it("refuses with exit 2 more or fewer arguments than a command takes, and writes nothing", () => {
    expect(fails(["init", "extra"], 2)).toMatch(/usage: agg-state\.mjs init\n$/);
    expect(existsSync(agg())).toBe(false);
    ok(["init"]);
    ok(["task", "a", "kind=ship", "state=working"]);
    ok(["task", "b", "kind=ship", "state=working"]);
    ok(["hold", "a", "title", "question"]);
    const before = snapshot(agg());
    for (const args of [
      ["init", "extra"],
      ["task"],
      ["task", "a"],
      ["drop-task"],
      ["drop-task", "a", "b"],
      ["tag", "a"],
      ["tag", "a", "topic-a", "extra"],
      ["ledger", "task.dispatched"],
      ["hold", "b", "title"],
      ["hold", "b", "title", "question", "release", "extra"],
      ["close-hold"],
      ["close-hold", "a", "b"],
      ["show", "extra"],
    ]) {
      const stderr = fails(args, 2);
      expect(stderr).toMatch(
        new RegExp(`argument\\(s\\) given; usage: agg-state\\.mjs ${args[0]}`),
      );
    }
    expect(snapshot(agg())).toEqual(before);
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
    ok(["task", "t1", "detail=second", "title=Second title"]);
    const task = tasksOf()["t1"];
    expect(task?.["kind"]).toBe("ship");
    expect(task?.["detail"]).toBe("second");
    expect(task?.["title"]).toBe("Second title");
  });

  it("keeps a text field as text, reads another value as JSON when it is JSON, and keeps '='", () => {
    ok(["task", "t1", "kind=ship", "state=working", "detail=42", "title=true"]);
    expect(tasksOf()["t1"]).toMatchObject({ detail: "42", title: "true" });
    ok(["task", "t1", "unstarted=true", "weight=0.42", "note=null", "title=a=b"]);
    expect(tasksOf()["t1"]).toMatchObject({
      detail: "42",
      title: "a=b",
      unstarted: true,
      weight: 0.42,
      note: null,
    });
  });

  it("keeps Chinese text as written", () => {
    ok(["task", "t1", "kind=ship", "state=working", "detail=PR #68 已開，等 CI 與 review"]);
    expect(tasksOf()["t1"]?.["detail"]).toBe("PR #68 已開，等 CI 與 review");
  });

  it("refuses a task id outside the board's grammar with exit 2 and writes nothing", () => {
    for (const id of [".hidden", "a/b", "has space", "x".repeat(129), ""]) {
      expect(fails(["task", id, "kind=ship", "state=working"], 2)).toMatch(/bad task id/);
    }
    ok(["task", "x".repeat(128), "kind=ship", "state=working"]);
    expect(Object.keys(tasksOf())).toEqual(["x".repeat(128)]);
  });

  it("refuses a field without '=' with exit 2", () => {
    fails(["task", "t1", "working"], 2);
    expect(readJson("tasks.json")).toEqual({ v: 1, tasks: {} });
  });

  it("refuses with exit 2 every entry the board could not show as given, and writes nothing", () => {
    const refused: [string[], RegExp][] = [
      [["state=working"], /kind must be non-empty text/],
      [["kind=ship"], /state must be one of working, paused, blocked, failed, done/],
      [["kind=", "state=working"], /kind must be non-empty text/],
      [["kind=ship", "state="], /state must be one of/],
      [["kind=ship", "state=running"], /state must be one of/],
      [["kind=ship", "state=Working"], /state must be one of/],
      [["kind=secondmate", "state=working"], /kind cannot be secondmate/],
      [["kind=ship", "state=working", "unstarted=yes"], /unstarted must be true or false/],
      [["kind=ship", "state=working", "unstarted=null"], /unstarted must be true or false/],
      [["kind=ship", "state=working", "unstarted=1"], /unstarted must be true or false/],
    ];
    for (const [given, message] of refused) {
      const stderr = fails(["task", "t1", ...given], 2);
      expect(stderr).toMatch(message);
      expect(stderr).toMatch(/could not show it as given, so nothing was written/);
    }
    expect(readJson("tasks.json")).toEqual({ v: 1, tasks: {} });
    ok(["task", "t1", "kind=ship", "state=working"]);
    const before = readFileSync(agg("tasks.json"), "utf8");
    fails(["task", "t1", "kind="], 2);
    fails(["task", "t1", "state="], 2);
    fails(["task", "t1", "state=stuck"], 2);
    expect(readFileSync(agg("tasks.json"), "utf8")).toBe(before);
    for (const state of ["paused", "blocked", "failed", "done"]) {
      ok(["task", "t1", `state=${state}`]);
      expect(tasksOf()["t1"]?.["state"]).toBe(state);
    }
  });

  it("refuses with exit 2 each field only the supervisor sets, new task or not, and writes nothing", () => {
    ok(["task", "t1", "kind=ship", "state=working"]);
    const before = readFileSync(agg("tasks.json"), "utf8");
    for (const pair of [
      "repo=owner/name",
      "session_id=abc",
      "worktree=/tmp/t1",
      "branch=agg/t1",
      "pr_url=https://example.invalid/pull/1",
      "pr_url=null",
      "model=opus",
      "cost_usd_estimate=0.42",
    ]) {
      const field = pair.slice(0, pair.indexOf("="));
      for (const id of ["t1", "t2"]) {
        const stderr = fails(["task", id, "kind=ship", "state=working", pair], 2);
        expect(stderr).toMatch(new RegExp(`${field} is the supervisor's`));
        expect(stderr).toMatch(/a task made by hand cannot set it, so nothing was written/);
      }
    }
    expect(readFileSync(agg("tasks.json"), "utf8")).toBe(before);
  });

  it("writes one compact JSON line, as the supervisor does, and leaves no temporary file", () => {
    ok(["task", "t1", "kind=ship", "state=working"]);
    const text = readFileSync(agg("tasks.json"), "utf8");
    expect(text).toBe(`${JSON.stringify(JSON.parse(text))}\n`);
    expect(readdirSync(agg()).filter((name) => name.startsWith("."))).toEqual([]);
  });

  it("drop-task takes one task out and leaves the others", () => {
    ok(["task", "t1", "kind=ship", "state=working"]);
    ok(["task", "t2", "kind=ship", "state=paused"]);
    ok(["drop-task", "t1"]);
    expect(Object.keys(tasksOf())).toEqual(["t2"]);
  });

  it("drop-task refuses with exit 2 a task whose hold is open or whose answer waits", () => {
    ok(["task", "t1", "kind=ship", "state=working"]);
    ok(["hold", "t1", "title", "question"]);
    const before = snapshot(agg());
    expect(fails(["drop-task", "t1"], 2)).toMatch(/has an open hold: run close-hold t1 first/);
    expect(snapshot(agg())).toEqual(before);
    landAnswer("t1", "w-a-1", "question");
    writeFileSync(agg("holds.json"), '{"v":1,"holds":{}}\n');
    expect(fails(["drop-task", "t1"], 2)).toMatch(/answers\/t1\.json is still there/);
    expect(Object.keys(tasksOf())).toEqual(["t1"]);
    rmSync(agg("answers", "t1.json"));
    ok(["drop-task", "t1"]);
    expect(tasksOf()).toEqual({});
  });

  it("drop-task refuses an unknown task with exit 2 and writes nothing", () => {
    ok(["task", "t1", "kind=ship", "state=working"]);
    const before = readFileSync(agg("tasks.json"), "utf8");
    expect(fails(["drop-task", "t2"], 2)).toMatch(/no task t2/);
    expect(readFileSync(agg("tasks.json"), "utf8")).toBe(before);
    expect(existsSync(agg(".agg-state.lock"))).toBe(false);
  });
});

describe("agg-state.mjs: a state file that is not the spec's format", SPAWNS, () => {
  beforeEach(() => {
    ok(["init"]);
  });

  /** Writes `content` as agg/<name>, runs `args`, expects exit 1 naming the file, and no change. */
  function refusesBroken(name: string, content: string, args: string[], problem: RegExp): void {
    writeFileSync(agg(name), content);
    const stderr = fails(args, 1);
    expect(stderr).toContain(agg(name));
    expect(stderr).toMatch(problem);
    expect(readFileSync(agg(name), "utf8")).toBe(content);
  }

  it("refuses a tasks.json without tasks, of another v, or with a task that is not an object", () => {
    const task = ["task", "t1", "kind=ship", "state=working"];
    refusesBroken("tasks.json", '{"v":1}', task, /has no tasks object/);
    refusesBroken("tasks.json", '{"v":2,"tasks":{}}', task, /is not a v 1 object/);
    refusesBroken("tasks.json", '{"v":1,"tasks":{"t1":3}}', task, /tasks t1 is not an object/);
    refusesBroken("tasks.json", '{"v":1,"tasks":[]}', ["drop-task", "t1"], /has no tasks object/);
  });

  it("refuses a holds.json that is not a v 1 object or not valid JSON", () => {
    ok(["task", "t1", "kind=ship", "state=working"]);
    refusesBroken("holds.json", "{}", ["hold", "t1", "title", "question"], /is not a v 1 object/);
    refusesBroken("holds.json", '{"v":1,"holds":{', ["close-hold", "t1"], /is not valid JSON/);
  });

  it("refuses a queued.json whose queued is not an array", () => {
    refusesBroken("queued.json", '{"v":1,"queued":{}}', ["show"], /has no queued array/);
  });

  it("close-hold refuses an answer file with no write id and leaves the hold open", () => {
    ok(["task", "t1", "kind=ship", "state=working"]);
    ok(["hold", "t1", "title", "question"]);
    writeFileSync(agg("answers", "t1.json"), '{"v":1,"record":{}}\n');
    const stderr = fails(["close-hold", "t1"], 1);
    expect(stderr).toContain(agg("answers", "t1.json"));
    expect(stderr).toMatch(/no write id/);
    expect(holdsOf()["t1"]?.["state"]).toBe("open");
    expect(existsSync(agg("answers", "t1.json"))).toBe(true);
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

  it("refuses a topic id outside the grammar, or longer than 64 characters, with exit 2", () => {
    fails(["tag", "t1", "bad topic"], 2);
    fails(["tag", "t1", "x".repeat(65)], 2);
    expect(existsSync(agg("tags", "t1"))).toBe(false);
  });
});

describe("agg-state.mjs ledger", SPAWNS, () => {
  beforeEach(() => {
    ok(["init"]);
  });

  it("appends one JSON line per event with v, ts, event, task and the fields", () => {
    const before = Math.floor(Date.now() / 1000);
    ok(["ledger", "task.dispatched", "t1", "kind=ship"]);
    ok(["ledger", "task.pr_ready", "t1", "pr=https://github.com/owner/repo.js/pull/68"]);
    ok(["ledger", "task.status", "t1", "state=working", "text=在跑測試"]);
    ok(["ledger", "task.merged", "t1", "pr=68", "extra=3"]);
    const records = lines(agg("ledger.jsonl")).map(
      (line) => JSON.parse(line) as Record<string, unknown>,
    );
    expect(records.map(({ ts: _ts, ...rest }) => rest)).toEqual([
      { v: 1, event: "task.dispatched", task: "t1", kind: "ship" },
      { v: 1, event: "task.pr_ready", task: "t1", pr: "https://github.com/owner/repo.js/pull/68" },
      { v: 1, event: "task.status", task: "t1", state: "working", text: "在跑測試" },
      { v: 1, event: "task.merged", task: "t1", pr: "68", extra: 3 },
    ]);
    for (const record of records) {
      expect(Number.isInteger(record["ts"])).toBe(true);
      expect(record["ts"]).toBeGreaterThanOrEqual(before);
    }
  });

  it("refuses with exit 2 a field that would replace v, ts, event or task, or no event", () => {
    for (const field of ["v=2", "ts=0", "event=x", "task=other"]) {
      expect(fails(["ledger", "task.status", "t1", field], 2)).toMatch(/ledger sets \w+ itself/);
    }
    fails(["ledger", "", "t1"], 2);
    expect(existsSync(agg("ledger.jsonl"))).toBe(false);
  });

  it("refuses with exit 2 an event the board does not know, and a state it does not know", () => {
    for (const event of ["task.started", "Task.status", "stall.nudge", "x"]) {
      expect(fails(["ledger", event, "t1"], 2)).toMatch(/the board knows no ledger event/);
    }
    expect(fails(["ledger", "task.status", "t1", "text=hi"], 2)).toMatch(
      /task\.status needs state=/,
    );
    for (const event of ["task.status", "task.dispatched"]) {
      expect(fails(["ledger", event, "t1", "state=running", "text=hi"], 2)).toMatch(
        /state must be one of working, paused, blocked, failed, done/,
      );
    }
    expect(existsSync(agg("ledger.jsonl"))).toBe(false);
    expect(fails(["ledger", "task.dispatched", "t1", "kind=secondmate"], 2)).toMatch(
      /kind cannot be secondmate/,
    );
    expect(existsSync(agg("ledger.jsonl"))).toBe(false);
    ok(["ledger", "task.cleaned_up", "t1"]);
    ok(["ledger", "task.status", "t1", "state=done"]);
    expect(lines(agg("ledger.jsonl"))).toHaveLength(2);
  });
});

describe("agg-state.mjs ledger task.pr_ready", SPAWNS, () => {
  it("refuses with exit 2 an event with no pull request URL, and writes nothing", () => {
    ok(["init"]);
    for (const fields of [
      [],
      ["text=ready"],
      ["pr="],
      ["pr=68"],
      ["pr=#68"],
      ["pr=github.com/owner/repo/pull/68"],
      ["pr=http://github.com/owner/repo/pull/68"],
      ["pr=https://example.invalid/owner/repo/pull/68"],
      ["pr=https://github.com/owner/repo/issues/68"],
      ["pr=https://github.com/owner/repo/pull/68/files"],
      ["pr=see https://github.com/owner/repo/pull/68"],
      ["pr=https://github.com/owner/repo/pull/"],
    ]) {
      expect(fails(["ledger", "task.pr_ready", "t1", ...fields], 2)).toMatch(
        /task\.pr_ready needs pr=https:\/\/github\.com\/<owner>\/<repo>\/pull\/<number>/,
      );
    }
    expect(existsSync(agg("ledger.jsonl"))).toBe(false);
  });
});

describe("agg-state.mjs hold and close-hold", SPAWNS, () => {
  beforeEach(() => {
    ok(["init"]);
    for (const id of ["t1", "t2", "t3"]) ok(["task", id, "kind=ship", "state=working"]);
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

  it("takes options wherever the board's parseOptions reads them", () => {
    ok(["hold", "t1", "title", "Which one?選項：A | B"]);
    ok(["hold", "t2", "title", "Which one?\n選項：A | B\n"]);
    ok(["hold", "t3", "title", "選項：mentioned\nWhich one?\n選項：A | B | C"]);
    expect(Object.keys(holdsOf())).toEqual(["t1", "t2", "t3"]);
  });

  it("refuses with exit 2 options the board would not read, and a bad answer mode", () => {
    for (const question of [
      "選項：A | B\nmore text",
      "Which one?\n選項：A",
      "Which one?\n選項：A|B",
      "Which one?\n選項：A | ",
    ]) {
      expect(fails(["hold", "t1", "title", question], 2)).toMatch(/options only from/);
    }
    expect(fails(["hold", "t1", "title", "question", "later"], 2)).toMatch(/release or close/);
    fails(["hold", "t1", "title"], 2);
    expect(readJson("holds.json")).toEqual({ v: 1, holds: {} });
  });

  it("refuses with exit 2 a task not in tasks.json, and a blank title or question", () => {
    expect(fails(["hold", "t9", "title", "question"], 2)).toMatch(
      /no task t9 in tasks\.json: run task t9 .* first/,
    );
    for (const title of ["", "  "]) {
      expect(fails(["hold", "t1", title, "question"], 2)).toMatch(/a title that is not blank/);
    }
    for (const question of ["", " \n "]) {
      expect(fails(["hold", "t1", "title", question], 2)).toMatch(/a question that is not blank/);
    }
    expect(readJson("holds.json")).toEqual({ v: 1, holds: {} });
  });

  it("replaces the task's open hold with a new one", () => {
    ok(["hold", "t1", "first", "first question"]);
    ok(["hold", "t1", "second", "second question"]);
    expect(holdsOf()["t1"]).toMatchObject({
      state: "open",
      title: "second",
      question: "second question",
    });
  });

  it("refuses with exit 2 a new hold while the last answer is still in answers/", () => {
    ok(["hold", "t1", "title", "question"]);
    landAnswer("t1", "w-a-1", "question");
    const before = readFileSync(agg("holds.json"), "utf8");
    expect(fails(["hold", "t1", "title", "next question"], 2)).toMatch(/run close-hold t1 first/);
    expect(readFileSync(agg("holds.json"), "utf8")).toBe(before);
  });

  it("close-hold closes the hold and keeps it on file", () => {
    ok(["hold", "t1", "title", "question"]);
    expect(ok(["close-hold", "t1"])).toBe("");
    expect(holdsOf()["t1"]?.["state"]).toBe("closed");
  });

  it("close-hold moves the answer to answers/handled/<task>.<write-id>.json", () => {
    ok(["hold", "t1", "title", "question"]);
    const answer = landAnswer("t1", "w-a-1", "question");
    expect(ok(["close-hold", "t1"])).toBe(
      "moved answers/t1.json to answers/handled/t1.w-a-1.json\n",
    );
    expect(holdsOf()["t1"]?.["state"]).toBe("closed");
    expect(existsSync(agg("answers", "t1.json"))).toBe(false);
    expect(readFileSync(agg("answers", "handled", "t1.w-a-1.json"), "utf8")).toBe(answer);
  });

  it("close-hold sets aside an answer to an earlier question and leaves the hold open", () => {
    ok(["hold", "t1", "title", "question two"]);
    const stale = landAnswer("t1", "w-a-1", "question one");
    expect(ok(["close-hold", "t1"])).toBe(
      "moved answers/t1.json to answers/handled/t1.w-a-1.json: it answers an earlier question, not the one the hold asks now; the hold stays open\n",
    );
    expect(holdsOf()["t1"]?.["state"]).toBe("open");
    expect(existsSync(agg("answers", "t1.json"))).toBe(false);
    expect(readFileSync(agg("answers", "handled", "t1.w-a-1.json"), "utf8")).toBe(stale);

    writeFileSync(agg("answers", "t1.json"), '{"v":1,"record":{"v":1,"id":"w-a-2"}}\n');
    expect(ok(["close-hold", "t1"])).toMatch(/t1\.w-a-2\.json: it answers an earlier question/);
    expect(holdsOf()["t1"]?.["state"]).toBe("open");

    landAnswer("t1", "w-a-3", "question two");
    expect(ok(["close-hold", "t1"])).toBe(
      "moved answers/t1.json to answers/handled/t1.w-a-3.json\n",
    );
    expect(holdsOf()["t1"]?.["state"]).toBe("closed");
  });

  it("close-hold refuses a task with no hold with exit 2 and writes nothing", () => {
    ok(["hold", "t1", "title", "question"]);
    const before = readFileSync(agg("holds.json"), "utf8");
    expect(fails(["close-hold", "t2"], 2)).toMatch(/no hold for task t2/);
    expect(readFileSync(agg("holds.json"), "utf8")).toBe(before);
  });
});

describe("agg-state.mjs: the lock", SPAWNS, () => {
  const lock = (): string => agg(".agg-state.lock");
  const guard = (): string => `${lock()}.break`;
  /** The mark of this host and platform, as a run that records no PID namespace writes it. */
  const PLAIN_HOST = `${hostname()}/${process.platform}`;
  const HOST =
    process.platform === "linux"
      ? `${PLAIN_HOST}/${readlinkSync("/proc/self/ns/pid")}`
      : PLAIN_HOST;
  const LOCKED = `${process.pid} ${HOST} 0123456789abcdef\n`;
  const GUARDED = `${process.pid} ${HOST} fedcba9876543210\n`;
  const deadPid = (): number | undefined => spawnSync(process.execPath, ["-e", ""]).pid;
  const deadLock = (): string => `${deadPid()} ${HOST} 0123456789abcdef\n`;
  /**
   * The test's own bound. It does not stop a run that hangs (RUN_TIMEOUT_MS kills that); the
   * elapsed-time checks against WAIT_BOUND_MS catch a run that waits too long.
   */
  const BOUNDED = { timeout: 20_000 };
  /** LOCK_WAIT_MS plus room for node to start and one retry on a loaded machine. */
  const WAIT_BOUND_MS = 12_000;
  const dotFiles = (): string[] => readdirSync(agg()).filter((name) => name.startsWith("."));
  const setTime = (path: string, offsetMs: number): void => {
    const time = new Date(Date.now() + offsetMs);
    utimesSync(path, time, time);
  };
  /** Runs `args`, expects exit `status`, and returns its stderr and how long it took. */
  const timed = (args: string[], status: number): { stderr: string; ms: number } => {
    const started = Date.now();
    const stderr = status === 0 ? (ok(args), "") : fails(args, status);
    return { stderr, ms: Date.now() - started };
  };

  beforeEach(() => {
    ok(["init"]);
  });

  it(
    "lets runs started together take turns, so none loses another's write",
    { timeout: 120_000 },
    async () => {
      const ids = Array.from({ length: 16 }, (_, index) => `p${index}`);
      const tasks = await Promise.all(
        ids.map((id) => runAsync(["task", id, "kind=ship", "state=working"])),
      );
      const holds = await Promise.all(
        ids.map((id) => runAsync(["hold", id, `title ${id}`, `question ${id}`])),
      );
      for (const result of [...tasks, ...holds]) {
        expect(result.stderr).toBe("");
        expect(result.status).toBe(0);
      }
      expect(Object.keys(tasksOf()).toSorted()).toEqual(ids.toSorted());
      expect(Object.keys(holdsOf()).toSorted()).toEqual(ids.toSorted());
      expect(existsSync(lock())).toBe(false);
    },
  );

  it(
    "lets several runs that find a killed run's lock together all finish without losing a write (smoke test: the takeover race itself is not forced)",
    { timeout: 120_000 },
    async () => {
      writeFileSync(lock(), deadLock());
      const ids = Array.from({ length: 8 }, (_, index) => `s${index}`);
      const results = await Promise.all(
        ids.map((id) => runAsync(["task", id, "kind=ship", "state=working"])),
      );
      for (const result of results) {
        expect(result.stderr).toBe("");
        expect(result.status).toBe(0);
      }
      expect(Object.keys(tasksOf()).toSorted()).toEqual(ids.toSorted());
      expect(dotFiles()).toEqual([]);
    },
  );

  it("keeps what init and task do when they run at the same time", async () => {
    rmSync(agg("tasks.json"));
    const results = await Promise.all([
      runAsync(["init"]),
      runAsync(["task", "t1", "kind=ship", "state=working"]),
    ]);
    for (const result of results) expect(result.status).toBe(0);
    expect(Object.keys(tasksOf())).toEqual(["t1"]);
  });

  it("waits while another run holds the lock, and goes on once it is gone", async () => {
    writeFileSync(lock(), LOCKED);
    let exited = false;
    const waiting = runAsync(["task", "t1", "kind=ship", "state=working"]).finally(() => {
      exited = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(exited).toBe(false);
    expect(tasksOf()).toEqual({});
    rmSync(lock());
    const result = await waiting;
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(Object.keys(tasksOf())).toEqual(["t1"]);
  });

  it(
    "exits 2 after about 5 s with a retry hint, and writes nothing, while the lock stays held",
    BOUNDED,
    () => {
      writeFileSync(lock(), LOCKED);
      const before = readFileSync(agg("tasks.json"), "utf8");
      const { stderr, ms } = timed(["task", "t1", "kind=ship", "state=working"], 2);
      expect(stderr).toMatch(
        new RegExp(
          `is held by another agg-state run \\(pid ${process.pid}\\); nothing was written: run the command again`,
        ),
      );
      expect(ms).toBeGreaterThanOrEqual(4000);
      expect(ms).toBeLessThan(WAIT_BOUND_MS);
      expect(readFileSync(agg("tasks.json"), "utf8")).toBe(before);
      expect(readFileSync(lock(), "utf8")).toBe(LOCKED);
      ok(["ledger", "task.dispatched", "t1"]);
      ok(["tag", "t1", "topic-a"]);
    },
  );

  it("does not take over a fresh lock from another host or platform", { timeout: 40_000 }, () => {
    for (const host of ["other-host/linux", `${hostname()}/other-platform`]) {
      const text = `${deadPid()} ${host} 0123456789abcdef\n`;
      writeFileSync(lock(), text);
      expect(fails(["task", "t1", "kind=ship", "state=working"], 2)).toMatch(/is held by another/);
      expect(readFileSync(lock(), "utf8")).toBe(text);
    }
    expect(tasksOf()).toEqual({});
  });

  it.runIf(process.platform === "linux")(
    "judges a lock from another PID namespace, or one that names none, by its age only",
    { timeout: 40_000 },
    () => {
      for (const [id, host] of [
        ["t1", `${PLAIN_HOST}/pid:[1]`],
        ["t2", PLAIN_HOST],
      ] as const) {
        const text = `${deadPid()} ${host} 0123456789abcdef\n`;
        writeFileSync(lock(), text);
        expect(fails(["task", id, "kind=ship", "state=working"], 2)).toMatch(/is held by another/);
        expect(readFileSync(lock(), "utf8")).toBe(text);
        setTime(lock(), -120_000);
        ok(["task", id, "kind=ship", "state=working"]);
        expect(dotFiles()).toEqual([]);
      }
      expect(Object.keys(tasksOf())).toEqual(["t1", "t2"]);
    },
  );

  it("takes over a lock whose run was killed", () => {
    writeFileSync(lock(), deadLock());
    ok(["task", "t1", "kind=ship", "state=working"]);
    expect(Object.keys(tasksOf())).toEqual(["t1"]);
    expect(existsSync(lock())).toBe(false);
  });

  it("takes over a lock more than 60 s old, even when its pid runs", () => {
    writeFileSync(lock(), LOCKED);
    setTime(lock(), -120_000);
    ok(["task", "t1", "kind=ship", "state=working"]);
    expect(existsSync(lock())).toBe(false);
    expect(Object.keys(tasksOf())).toEqual(["t1"]);
  });

  it(
    "leaves a running process's lock dated ahead, exiting 2 after about 5 s, and takes over a killed run's",
    BOUNDED,
    () => {
      writeFileSync(lock(), LOCKED);
      setTime(lock(), 3_600_000);
      const { ms } = timed(["task", "t1", "kind=ship", "state=working"], 2);
      expect(ms).toBeGreaterThanOrEqual(4000);
      expect(ms).toBeLessThan(WAIT_BOUND_MS);
      expect(readFileSync(lock(), "utf8")).toBe(LOCKED);
      writeFileSync(lock(), deadLock());
      setTime(lock(), 3_600_000);
      expect(timed(["task", "t1", "kind=ship", "state=working"], 0).ms).toBeLessThan(4000);
      expect(Object.keys(tasksOf())).toEqual(["t1"]);
      expect(dotFiles()).toEqual([]);
    },
  );

  it(
    "takes a killed run's lock over at once when a killed run's fresh guard is left",
    BOUNDED,
    () => {
      writeFileSync(lock(), deadLock());
      writeFileSync(guard(), `${deadPid()} ${HOST} fedcba9876543210\n`);
      expect(timed(["task", "t1", "kind=ship", "state=working"], 0).ms).toBeLessThan(4000);
      expect(Object.keys(tasksOf())).toEqual(["t1"]);
      expect(dotFiles()).toEqual([]);
    },
  );

  it(
    "takes over a guard more than 60 s old even when its pid runs, and a killed run's dated ahead",
    BOUNDED,
    () => {
      for (const [id, text, offset] of [
        ["t1", GUARDED, -120_000],
        ["t2", `${deadPid()} ${HOST} fedcba9876543210\n`, 3_600_000],
      ] as const) {
        writeFileSync(lock(), deadLock());
        writeFileSync(guard(), text);
        setTime(guard(), offset);
        expect(timed(["task", id, "kind=ship", "state=working"], 0).ms).toBeLessThan(4000);
        expect(dotFiles()).toEqual([]);
      }
      expect(Object.keys(tasksOf())).toEqual(["t1", "t2"]);
    },
  );

  it(
    "exits 2 after about 5 s while a running process holds a stale lock's guard, dated now or ahead",
    {
      timeout: 40_000,
    },
    () => {
      for (const offset of [0, 3_600_000]) {
        const stale = deadLock();
        writeFileSync(lock(), stale);
        writeFileSync(guard(), GUARDED);
        setTime(guard(), offset);
        const { stderr, ms } = timed(["task", "t1", "kind=ship", "state=working"], 2);
        expect(stderr).toMatch(
          /is held by another agg-state run .*remove it and \.agg-state\.lock\.break/,
        );
        expect(ms).toBeGreaterThanOrEqual(4000);
        expect(ms).toBeLessThan(WAIT_BOUND_MS);
        expect(readFileSync(lock(), "utf8")).toBe(stale);
        expect(readFileSync(guard(), "utf8")).toBe(GUARDED);
      }
      expect(tasksOf()).toEqual({});
    },
  );

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "exits 1 at once naming what it cannot make when agg/ does not let files be made",
    BOUNDED,
    () => {
      chmodSync(agg(), 0o500);
      try {
        expect(fails(["task", "t1", "kind=ship", "state=working"], 1)).toMatch(
          /cannot make .*\.agg-state\.lock: /,
        );
      } finally {
        chmodSync(agg(), 0o700);
      }
      writeFileSync(lock(), deadLock());
      chmodSync(agg(), 0o500);
      try {
        const { stderr, ms } = timed(["task", "t1", "kind=ship", "state=working"], 1);
        expect(stderr).toMatch(/cannot make .*\.agg-state\.lock\.break: /);
        expect(ms).toBeLessThan(4000);
      } finally {
        chmodSync(agg(), 0o700);
      }
      expect(tasksOf()).toEqual({});
    },
  );

  it.runIf(process.platform === "win32")(
    "exits 1 after about 5 s with a permission hint when Windows denies making files in agg/",
    { timeout: 40_000 },
    () => {
      const user = process.env["USERNAME"] ?? "";
      const icacls = (...args: string[]): void => {
        const result = spawnSync("icacls", [agg(), ...args], {
          encoding: "utf8",
          windowsHide: true,
        });
        expect(result.status, result.stdout + result.stderr).toBe(0);
      };
      for (const [stale, name] of [
        [false, /cannot make .*\.agg-state\.lock: /],
        [true, /cannot make .*\.agg-state\.lock\.break: /],
      ] as const) {
        if (stale) writeFileSync(lock(), deadLock());
        icacls("/deny", `${user}:(WD)`);
        try {
          const { stderr, ms } = timed(["task", "t1", "kind=ship", "state=working"], 1);
          expect(stderr).toMatch(name);
          expect(stderr).toMatch(/nothing holds it \(check the permissions of /);
          expect(ms).toBeGreaterThanOrEqual(4000);
          expect(ms).toBeLessThan(WAIT_BOUND_MS);
        } finally {
          icacls("/remove:d", user);
        }
      }
      expect(tasksOf()).toEqual({});
    },
  );
});

describe("agg-state.mjs show", SPAWNS, () => {
  it("prints the three files, and says when one is missing", () => {
    ok(["init"]);
    ok(["task", "t1", "kind=ship", "state=working"]);
    rmSync(agg("queued.json"));
    const out = ok(["show"]);
    expect(out).toMatch(
      /^== tasks\.json\n[\s\S]*"t1"[\s\S]*\n== holds\.json\n[\s\S]*\n== queued\.json\n\(no file\)\n$/,
    );
  });
});

describe("agg-state.mjs with agg-board.mjs", SPAWNS, () => {
  function board(args: string[], stdin = ""): string {
    const result = runProgram(home, args, stdin);
    expect(result.stderr, `agg-board ${args.join(" ")}`).toBe("");
    expect(result.status).toBe(0);
    return result.stdout;
  }

  function deliver(record: Record<string, unknown>): unknown {
    return JSON.parse(board(["deliver"], `${JSON.stringify(record)}\n`));
  }

  function answer(id: string, sha: string | undefined): Record<string, unknown> {
    return {
      v: 1,
      id,
      attempt: 0,
      kind: "answer",
      home: "main",
      task: "t1",
      answer: "A",
      label: "A",
      mode: "release",
      question_sha256: sha,
      topic: null,
    };
  }

  interface Report {
    schema: number;
    tasks: { id: string; state: string; detail: string }[];
    topics: Record<string, string>;
    holds: { id: string; question: string }[];
    ledger: { lines: string[] };
  }

  const feed = (): Report => JSON.parse(board(["feed", "main", "0", "-"])) as Report;

  beforeEach(() => {
    ok(["init"]);
  });

  it("feed reports the tasks, topics, holds and ledger agg-state wrote", () => {
    ok(["task", "t1", "kind=ship", "state=working", "detail=在跑"]);
    ok(["tag", "t1", "topic-a"]);
    ok(["ledger", "task.dispatched", "t1"]);
    ok(["hold", "t1", "快取", "要用哪個？\n選項：A | B"]);
    const report = feed();
    expect(report.schema).toBe(1);
    expect(report.tasks.find((entry) => entry.id === "t1")).toMatchObject({
      state: "working",
      detail: "在跑",
    });
    expect(report.topics["t1"]).toMatch(/^topic-a /);
    expect(report.ledger.lines).toHaveLength(1);
    expect(report.holds).toHaveLength(1);
  });

  it("feed still reads tasks.json after task was refused, and a number given as detail", () => {
    ok(["task", "t1", "kind=ship", "state=working", "detail=42"]);
    for (const given of [
      ["state=working"],
      ["kind=secondmate", "state=working"],
      ["unstarted=yes"],
    ])
      fails(["task", "t2", ...given], 2);
    fails(["task", "t1", "kind="], 2);
    expect(feed().tasks.map(({ id, detail }) => ({ id, detail }))).toEqual([
      { id: "t1", detail: "42" },
    ]);
  });

  it("deliver lands an answer to the hold agg-state opened, by its printed SHA-256", () => {
    ok(["task", "t1", "kind=ship", "state=working"]);
    ok(["tag", "t1", "topic-a"]);
    const sha = ok(["hold", "t1", "快取", "要用哪個？\n選項：A | B"]).trim().split(" ")[1];
    expect(
      deliver({ ...answer("w-test-1", sha), topic: { id: "topic-a", name: "Topic A" } }),
    ).toEqual({
      outcome: "delivered",
    });
    expect(existsSync(agg("answers", "t1.json"))).toBe(true);
    expect(existsSync(agg("inbox", "w-test-1.json"))).toBe(true);
  });

  it("after close-hold, a new hold reaches the board and takes its answer, same question or not", () => {
    ok(["task", "t1", "kind=ship", "state=working"]);
    const sha1 = ok(["hold", "t1", "title", "question one"]).trim().split(" ")[1];
    expect(deliver(answer("w-1", sha1))).toEqual({ outcome: "delivered" });
    expect(feed().holds).toEqual([]);
    ok(["close-hold", "t1"]);

    ok(["hold", "t1", "title", "question one"]);
    expect(feed().holds.map((hold) => hold.id)).toEqual(["t1"]);
    expect(deliver(answer("w-2", sha1))).toEqual({ outcome: "delivered" });
    ok(["close-hold", "t1"]);

    const sha2 = ok(["hold", "t1", "title", "question two"]).trim().split(" ")[1];
    expect(feed().holds.map((hold) => hold.question)).toEqual(["question two"]);
    expect(deliver(answer("w-3", sha2))).toEqual({ outcome: "delivered" });
    ok(["close-hold", "t1"]);

    expect(readdirSync(agg("answers", "handled")).toSorted()).toEqual([
      "t1.w-1.json",
      "t1.w-2.json",
      "t1.w-3.json",
    ]);
    expect(readdirSync(agg("answers")).filter((name) => name.endsWith(".json"))).toEqual([]);
  });

  it("deliver says handled_elsewhere once close-hold closed the hold", () => {
    ok(["task", "t1", "kind=ship", "state=working"]);
    const sha = ok(["hold", "t1", "title", "question"]).trim().split(" ")[1];
    ok(["close-hold", "t1"]);
    expect(deliver(answer("w-test-2", sha))).toEqual({ outcome: "handled_elsewhere" });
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
 * Runs agg-watch-inbox.mjs with `args` until it exits, calling `onLine` with each line it prints
 * and the child, which `onLine` may kill.
 */
function watch(
  args: string[],
  myshapeHome: string | null,
  onLine: (line: string, child: ChildProcess) => void = () => {},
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
        onLine(line, child);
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
function landRecord(
  dir: string,
  name: string,
  record: Record<string, unknown>,
  receivedMs = Date.now(),
): void {
  writeFileSync(join(dir, name), `${JSON.stringify({ v: 1, received_ms: receivedMs, record })}\n`);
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

  it("prints the backlog in received_ms order, then by name", async () => {
    landRecord(
      inbox(),
      "w-a.json",
      { v: 1, id: "w-a", kind: "direct", task: "t1", text: "a" },
      300,
    );
    landRecord(
      inbox(),
      "w-b.json",
      { v: 1, id: "w-b", kind: "direct", task: "t1", text: "b" },
      100,
    );
    landRecord(
      inbox(),
      "w-d.json",
      { v: 1, id: "w-d", kind: "direct", task: "t1", text: "d" },
      200,
    );
    landRecord(
      inbox(),
      "w-c.json",
      { v: 1, id: "w-c", kind: "direct", task: "t1", text: "c" },
      200,
    );
    const result = await watch(["--for", "200", inbox()], null);
    expect(result.lines.map((line) => line.split(" ")[1])).toEqual([
      "w-b.json",
      "w-c.json",
      "w-d.json",
      "w-a.json",
    ]);
  });

  it("prints a file that lands while it runs, once", async () => {
    landRecord(inbox(), "w-1.json", { v: 1, id: "w-1", kind: "notice", event: "e", text: "x" });
    const result = await watch(
      ["--for", "20000", "--every", "100", inbox()],
      null,
      (line, child) => {
        if (line.startsWith("inbox w-1.json ")) {
          landRecord(inbox(), "w-2.json", {
            v: 1,
            id: "w-2",
            kind: "direct",
            task: "t1",
            text: "y",
          });
        } else {
          child.kill();
        }
      },
    );
    expect(result.stderr).toBe("");
    expect(result.lines).toEqual([
      "inbox w-1.json -> notice e: x",
      "inbox w-2.json -> direct t1: y",
    ]);
  });

  it("skips inbox/handled/, names that start with '.', and other files", async () => {
    landRecord(join(inbox(), "handled"), "w-old.json", { v: 1, id: "w-old", kind: "tag" });
    landRecord(inbox(), ".tmp-w-3.json", { v: 1, id: "w-3", kind: "tag" });
    writeFileSync(join(inbox(), "notes.txt"), "not a record\n");
    landRecord(inbox(), "w-4.json", { v: 1, id: "w-4", kind: "tag", task: "t1", topic: "topic-b" });
    writeFileSync(join(inbox(), "w-5.json"), "{not json");
    const result = await watch(["--for", "200", inbox()], null);
    expect(result.status).toBe(0);
    expect(result.lines).toEqual([
      "inbox w-4.json -> tag t1: topic-b",
      "inbox w-5.json -> unreadable",
    ]);
  });

  it("says on stderr while the inbox is missing, and again once it is there", async () => {
    rmSync(inbox(), { recursive: true });
    const missing = await new Promise<Watched>((resolve, reject) => {
      const child = spawn(process.execPath, [WATCH, "--for", "20000", "--every", "100", inbox()], {
        env: envWith(null),
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
      let stderr = "";
      const printed: string[] = [];
      child.stderr.setEncoding("utf8");
      child.stdout.setEncoding("utf8");
      child.stderr.on("data", (chunk: string) => {
        stderr += chunk;
        if (stderr.includes("waiting for it") && !existsSync(inbox())) {
          mkdirSync(inbox());
          landRecord(inbox(), "w-1.json", {
            v: 1,
            id: "w-1",
            kind: "notice",
            event: "e",
            text: "x",
          });
        }
      });
      child.stdout.on("data", (chunk: string) => {
        printed.push(chunk);
        child.kill();
      });
      child.on("error", reject);
      child.on("close", (status) => {
        resolve({ status, lines: printed.join("").split("\n").filter(Boolean), stderr });
      });
    });
    const stderrLines = missing.stderr.split("\n").filter(Boolean);
    expect(stderrLines).toHaveLength(2);
    expect(stderrLines[0]).toMatch(/^agg-watch-inbox: cannot read .+ \(ENOENT\); waiting for it$/);
    expect(stderrLines[1]).toMatch(/^agg-watch-inbox: .+ can be read now$/);
    expect(missing.lines).toEqual(["inbox w-1.json -> notice e: x"]);
  });

  it("refuses with exit 2 no directory and no absolute MYSHAPE_HOME, or a bad --for or --every", async () => {
    expect((await watch(["--for", "200"], null)).status).toBe(2);
    expect((await watch(["--for", "200"], "relative/home")).status).toBe(2);
    expect((await watch(["--for", "soon", inbox()], null)).status).toBe(2);
    const tooLong = await watch(["--every", "3000000000", inbox()], null);
    expect(tooLong.status).toBe(2);
    expect(tooLong.stderr).toMatch(/up to 2147483647/);
    expect((await watch(["--for", "2147483648", inbox()], null)).status).toBe(2);
  });
});
