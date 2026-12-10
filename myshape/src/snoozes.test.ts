import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  changeSnooze,
  pageSnoozes,
  parseSnoozes,
  pressSnooze,
  readSnoozes,
  snoozableCards,
} from "./snoozes.js";
import type { SnoozeCards, Snoozes } from "./snoozes.js";
import type { HoldView, TodoView, TurnView } from "./view.js";

const NOW = Date.parse("2026-12-02T10:00:00.000Z");
const HOUR = 3_600_000;

function hold(task: string, question: string): Pick<HoldView, "home" | "task" | "question"> {
  return { home: "main", task, question };
}

function todo(task: string, state: TodoView["state"] = "open"): Pick<TodoView, "task" | "state"> {
  return { task, state };
}

function turn(kind: TurnView["kind"], key: string): TurnView {
  return { kind, key, topic: kind === "hold" ? "t" : key };
}

/** A board with one of every card 待辦 can put off, and one claimed item it cannot. */
function board(question = "用哪個？\n選項：A | B"): SnoozeCards {
  return snoozableCards({
    holds: [hold("h1", question)],
    todos: [todo("k1"), todo("k2", "claimed")],
    turns: [
      turn("hold", "main\th1"),
      turn("close", "old"),
      turn("idle", "quiet"),
      turn("stall", "t"),
    ],
  });
}

/** Puts one card off on `cards` at `at`, and returns the snoozes after. */
function snooze(
  snoozes: Snoozes,
  card: { kind: string; key: string; days: number },
  cards = board(),
  at = NOW,
): Snoozes {
  const result = changeSnooze(snoozes, card, cards, at);
  if (!result.ok) throw new Error(result.line);
  return result.snoozes;
}

describe("which cards 待辦 can put off", () => {
  it("are every card that waits on the captain, and not a claimed item", () => {
    expect([...board().keys()].toSorted()).toEqual([
      "close\told",
      "hold\tmain\th1",
      "idle\tquiet",
      "stall\tt",
      "todo\tk1",
    ]);
  });

  it("keeps a decision under its question, so a new question is another card", () => {
    const first = board().get("hold\tmain\th1");
    const again = board().get("hold\tmain\th1");
    const changed = board("改問別的？").get("hold\tmain\th1");
    expect(first).toBe(again);
    expect(first).toMatch(/^hold\tmain\th1\t[0-9a-f]{16}$/);
    expect(changed).not.toBe(first);
    expect(board().get("close\told")).toBe("close\told");
    const unread = snoozableCards({ holds: [], todos: [], turns: [turn("hold", "main\th9")] });
    expect(unread.get("hold\tmain\th9")).toBe("hold\tmain\th9");
  });
});

describe("putting a card off", () => {
  it("says how long and until when", () => {
    expect(changeSnooze({}, { kind: "todo", key: "k1", days: 1 }, board(), NOW)).toMatchObject({
      line: `已延後 1 天，到 ${new Date(NOW + 24 * HOUR).toISOString()}。`,
    });
  });

  it("is dropped at the next press from the moment the card is back", () => {
    const first = snooze({}, { kind: "idle", key: "quiet", days: 1 });
    const back = NOW + 24 * HOUR;
    expect(
      Object.keys(snooze(first, { kind: "todo", key: "k1", days: 1 }, board(), back - 1)),
    ).toEqual(["idle\tquiet", "todo\tk1"]);
    expect(Object.keys(snooze(first, { kind: "todo", key: "k1", days: 1 }, board(), back))).toEqual(
      ["todo\tk1"],
    );
  });

  it("lasts exactly 24 or 72 hours from the press", () => {
    for (const [days, hours] of [
      [1, 24],
      [3, 72],
    ] as const) {
      const snoozes = snooze({}, { kind: "todo", key: "k1", days });
      const until = NOW + hours * HOUR;
      expect(snoozes["todo\tk1"]).toEqual({
        until: new Date(until).toISOString(),
        at: new Date(NOW).toISOString(),
      });
      expect(pageSnoozes(snoozes, board(), until - 1)).toEqual([
        { kind: "todo", key: "k1", until: new Date(until).toISOString() },
      ]);
      expect(pageSnoozes(snoozes, board(), until)).toEqual([]);
      expect(pageSnoozes(snoozes, board(), until + HOUR)).toEqual([]);
    }
  });

  it("names each card to the page by its kind and key", () => {
    let snoozes: Snoozes = {};
    const cards: [string, string][] = [
      ["hold", "main\th1"],
      ["close", "old"],
      ["idle", "quiet"],
      ["stall", "t"],
    ];
    for (const [kind, key] of cards) snoozes = snooze(snoozes, { kind, key, days: 1 });
    expect(pageSnoozes(snoozes, board(), NOW).map((entry) => `${entry.kind}|${entry.key}`)).toEqual(
      ["hold|main\th1", "close|old", "idle|quiet", "stall|t"],
    );
  });

  it("is taken back with 0 days, at once", () => {
    const snoozes = snooze({}, { kind: "close", key: "old", days: 3 });
    const back = snooze(snoozes, { kind: "close", key: "old", days: 0 });
    expect(back).toEqual({});
    expect(pageSnoozes(back, board(), NOW)).toEqual([]);
  });

  it("moves the time when the card is put off again", () => {
    const first = snooze({}, { kind: "todo", key: "k1", days: 3 });
    const again = snooze(first, { kind: "todo", key: "k1", days: 1 }, board(), NOW + HOUR);
    expect(again["todo\tk1"]?.until).toBe(new Date(NOW + 25 * HOUR).toISOString());
  });

  it("no longer applies to a decision whose question changed, and drops it at the next press", () => {
    const snoozes = snooze({}, { kind: "hold", key: "main\th1", days: 1 });
    const asked = board("改問別的？");
    expect(pageSnoozes(snoozes, asked, NOW)).toEqual([]);
    expect(snooze(snoozes, { kind: "todo", key: "k1", days: 1 }, asked)).toEqual({
      "todo\tk1": {
        until: new Date(NOW + 24 * HOUR).toISOString(),
        at: new Date(NOW).toISOString(),
      },
    });
  });

  it("drops a card that left the board, and an expired one, at the next press", () => {
    let snoozes = snooze({}, { kind: "idle", key: "quiet", days: 1 });
    snoozes = snooze(snoozes, { kind: "stall", key: "t", days: 3 });
    const gone = snoozableCards({ holds: [], todos: [todo("k1")], turns: [turn("stall", "t")] });
    const later = NOW + HOUR;
    const after = snooze(snoozes, { kind: "todo", key: "k1", days: 1 }, gone, later);
    expect(Object.keys(after).toSorted()).toEqual(["stall\tt", "todo\tk1"]);
    const expired = snooze(after, { kind: "todo", key: "k1", days: 0 }, gone, NOW + 80 * HOUR);
    expect(expired).toEqual({});
  });

  it("leaves a claimed item and a card the board does not have out, and says so", () => {
    for (const card of [
      { kind: "todo", key: "k2", days: 1 },
      { kind: "todo", key: "nope", days: 3 },
      { kind: "close", key: "k1", days: 1 },
    ])
      expect(changeSnooze({}, card, board(), NOW)).toEqual({
        ok: false,
        code: "refused",
        line: "這張卡已經不在「待辦」了，沒有延後。",
      });
  });

  it("takes back a card that is gone without a complaint", () => {
    expect(changeSnooze({}, { kind: "todo", key: "nope", days: 0 }, board(), NOW)).toEqual({
      ok: true,
      changed: false,
      snoozes: {},
      line: "已取消延後。",
    });
  });

  it("refuses a request that is not one card and 0, 1 or 3 days", () => {
    for (const body of [
      {},
      { kind: "todo", key: "k1" },
      { kind: "todo", key: "k1", days: 2 },
      { kind: "todo", key: "k1", days: "1" },
      { kind: "todo", key: "k1", days: 1.5 },
      { kind: "agent", key: "k1", days: 1 },
      { kind: "todo", key: "", days: 1 },
      { kind: "todo", key: 7, days: 1 },
      { kind: "todo", key: "k".repeat(513), days: 1 },
    ])
      expect(changeSnooze({}, body, board(), NOW)).toMatchObject({ ok: false, code: "usage" });
    const longest = "k".repeat(512);
    const cards = snoozableCards({ holds: [], todos: [todo(longest)], turns: [] });
    expect(changeSnooze({}, { kind: "todo", key: longest, days: 1 }, cards, NOW)).toMatchObject({
      ok: true,
    });
  });
});

describe("snoozes.json", () => {
  let dir: string;
  let file: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "snoozes-"));
    file = path.join(dir, "snoozes.json");
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("means no snoozes when it is missing, without a problem", () => {
    expect(readSnoozes(file)).toEqual({ snoozes: {}, problem: null });
  });

  it("means no snoozes when it cannot be read, and says why", () => {
    fs.writeFileSync(file, "{ not json");
    const read = readSnoozes(file);
    expect(read.snoozes).toEqual({});
    expect(read.problem).toMatch(/^snoozes\.json 讀不懂/);
  });

  it("keeps only the entries it can read", () => {
    const until = new Date(NOW).toISOString();
    expect(
      parseSnoozes({
        v: 1,
        snoozes: {
          good: { until, at: until },
          "no until": { at: until },
          "bad time": { until: "soon", at: until },
          "number at": { until, at: 5 },
          number: 3,
        },
      }),
    ).toEqual({ good: { until, at: until } });
    for (const raw of [null, [], { v: 2, snoozes: {} }, { v: 1, snoozes: [] }, { v: 1 }])
      expect(parseSnoozes(raw)).toEqual({});
  });

  it("skips a __proto__ key and leaves Object.prototype as it was", () => {
    const until = new Date(NOW + HOUR).toISOString();
    const entry = JSON.stringify({ until, at: until });
    fs.writeFileSync(
      file,
      `{"v": 1, "snoozes": {"__proto__": ${entry}, "todo\\tk1": ${entry}, "constructor": ${entry}}}`,
    );
    const read = readSnoozes(file);
    expect(read.problem).toBeNull();
    expect(Object.hasOwn(read.snoozes, "__proto__")).toBe(false);
    expect(Object.keys(read.snoozes)).toEqual(["todo\tk1", "constructor"]);
    expect(read.snoozes["todo\tk1"]).toEqual({ until, at: until });
    expect(Object.getPrototypeOf(read.snoozes)).toBeNull();
    expect(Object.getPrototypeOf({})).toBe(Object.prototype);
    expect("until" in {}).toBe(false);
  });

  it("is written by a press and read back the same, with only the owner able to read it", () => {
    const pressed = pressSnooze(file, {}, { kind: "todo", key: "k1", days: 3 }, board(), NOW);
    expect(pressed).toMatchObject({ ok: true, changed: true });
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    if (!pressed.ok) throw new Error(pressed.line);
    expect(readSnoozes(file)).toEqual({ snoozes: pressed.snoozes, problem: null });
    expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual({ v: 1, snoozes: pressed.snoozes });
  });

  it("is not written by a press that changes nothing or is refused", () => {
    pressSnooze(file, {}, { kind: "todo", key: "nope", days: 0 }, board(), NOW);
    pressSnooze(file, {}, { kind: "todo", key: "nope", days: 1 }, board(), NOW);
    pressSnooze(file, {}, { kind: "todo", key: "k1", days: 2 }, board(), NOW);
    expect(fs.existsSync(file)).toBe(false);
  });

  it("says the press was not saved when the file cannot be written", () => {
    const missing = path.join(dir, "no-such-dir", "snoozes.json");
    const pressed = pressSnooze(missing, {}, { kind: "todo", key: "k1", days: 1 }, board(), NOW);
    expect(pressed).toMatchObject({ ok: false, code: "refused" });
    if (pressed.ok) throw new Error("saved");
    expect(pressed.line).toMatch(/^延後沒有存下來/);
  });

  it("changes no other file of the board, and no line of events.jsonl", () => {
    const data = path.join(dir, "data");
    const boardDir = path.join(data, "myshape");
    fs.mkdirSync(boardDir, { recursive: true });
    const others: Record<string, string> = {
      "topics.json": '{"v":1}\n',
      "topics-archive.json": '{"v":1}\n',
      "myshape/hashtags.json": '{"v":1}\n',
      "myshape/schedules.json": '{"v":1}\n',
      "myshape/todos.json": '{"v":1}\n',
      "myshape/lifecycle.json": '{"v":1}\n',
      "myshape/summaries.jsonl": "",
      "myshape/events.jsonl": '{"src":"board","kind":"topic.created"}\n',
    };
    for (const [name, text] of Object.entries(others))
      fs.writeFileSync(path.join(data, name), text);
    const before = fs.readdirSync(data, { recursive: true }).toSorted();
    const target = path.join(boardDir, "snoozes.json");
    let snoozes: Snoozes = {};
    for (const card of [
      { kind: "todo", key: "k1", days: 1 },
      { kind: "hold", key: "main\th1", days: 3 },
      { kind: "todo", key: "k1", days: 0 },
    ]) {
      const pressed = pressSnooze(target, snoozes, card, board(), NOW);
      if (!pressed.ok) throw new Error(pressed.line);
      snoozes = pressed.snoozes;
    }
    expect(fs.readdirSync(data, { recursive: true }).toSorted()).toEqual(
      [...before, "myshape/snoozes.json"].toSorted(),
    );
    for (const [name, text] of Object.entries(others))
      expect(fs.readFileSync(path.join(data, name), "utf8")).toBe(text);
  });
});
