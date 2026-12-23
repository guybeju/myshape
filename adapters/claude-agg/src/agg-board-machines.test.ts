// The feed's machines block: agg-board.mjs hands over what the supervisor wrote
// to agg/machine.json, and nothing in that file can cost the board the report.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { removeTrees } from "./supervisor/fixtures.test-helper.js";
import { machineReporter, MACHINE_ID, thisMachine } from "./supervisor/machine.js";
import { StateStore } from "./supervisor/state-store.js";
import { REPO_ROOT, runProgram, scratchHome, snapshot, writeTasks } from "./test-home.js";

const homes: string[] = [];
afterAll(() => removeTrees(homes));

function newHome() {
  const made = scratchHome();
  homes.push(made.home);
  writeTasks(made.agg, { v: 1, tasks: { t1: { kind: "ship", state: "working" } } });
  return made;
}

type Fields = Record<string, unknown>;

/** The feed's report; the program must have ended well, with nothing on stderr. */
function feed(home: string): Fields {
  const run = runProgram(home, ["feed", "main", "0", "-"]);
  expect(run.stderr).toBe("");
  expect(run.status).toBe(0);
  return JSON.parse(run.stdout) as Fields;
}

/** Every field name under `value`, as a path; a list's items count as one. */
function fieldPaths(value: unknown, at = ""): string[] {
  if (Array.isArray(value)) return value.flatMap((item) => fieldPaths(item, `${at}[]`));
  if (typeof value !== "object" || value === null) return [];
  return Object.entries(value).flatMap(([key, inner]) => [
    `${at}.${key}`,
    ...fieldPaths(inner, `${at}.${key}`),
  ]);
}

describe("feed: machines", () => {
  it("is the reading as the supervisor wrote it, with the contract's fields only", () => {
    const { home, agg } = newHome();
    const store = new StateStore(
      agg,
      (text) => text,
      () => 1_796_000_000,
    );
    store.appendTag("t1", "billing", "2026-11-27T01:00:00Z");
    store.appendLedger({ event: "task.status", task: "t1", state: "working", text: "x" });
    machineReporter(
      store,
      thisMachine(home),
      () => 1_796_000_060,
      () => {},
    )();
    const before = snapshot(home);
    const block = feed(home)["machines"] as { machines: Fields[] };
    expect({ v: 1, machines: block }).toEqual(JSON.parse(before["agg/machine.json"] ?? ""));
    expect(block.machines[0]).toMatchObject({
      id: MACHINE_ID,
      measured_epoch: 1_796_000_060,
      resources: {
        work: {
          items: [{ name: "t1", topic: "billing", status: "running", since: 1_796_000_000 }],
        },
      },
    });
    const example = join(REPO_ROOT, "myshape", "test", "contract", "machines.json");
    const known = fieldPaths(JSON.parse(readFileSync(example, "utf8")));
    for (const path of fieldPaths(block)) expect(known).toContain(path);
    expect(snapshot(home)).toEqual(before);
  });

  it("is null, which the board takes as none, when no supervisor wrote a reading", () => {
    expect(feed(newHome().home)["machines"]).toBeNull();
  });

  it.each([
    ["not JSON", (path: string) => writeFileSync(path, "{")],
    ["another version", (path: string) => writeFileSync(path, '{"v":2,"machines":{}}')],
    ["no block", (path: string) => writeFileSync(path, '{"v":1,"machines":[]}')],
    ["not a file to read", (path: string) => mkdirSync(path)],
  ])("says so on the tab when it is %s, and the report still comes", (_what, put) => {
    const { home, agg } = newHome();
    put(join(agg, "machine.json"));
    const report = feed(home);
    expect(report["machines"]).toEqual({
      v: 1,
      note: "agg/machine.json 讀不了；supervisor 在跑的話，一分鐘內會重寫。",
      machines: [],
    });
    expect(report["tasks"]).toHaveLength(1);
  });
});
