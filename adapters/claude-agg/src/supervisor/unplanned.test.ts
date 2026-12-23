import { describe, expect, it } from "vitest";

import { TRIES_MAX, Unplanned, waitText } from "./unplanned.js";

const NOW = Date.parse("2026-11-27T02:00:00Z");
const MINUTE = 60_000;

function empty(): Unplanned {
  return new Unplanned(new Map(), new Set());
}

describe("the tries of an inbox file", () => {
  it("are three: at once, after 10 minutes, after an hour; then none", () => {
    const record = empty();
    expect(record.due(["a"], NOW)).toBe(true);
    expect(record.begin(["a"], NOW)).toBe(1);
    expect(record.failed(["a"], 1, NOW, null)).toEqual({ tries: 1, nextMs: NOW + 10 * MINUTE });
    expect(record.due(["a"], NOW + 10 * MINUTE - 1)).toBe(false);
    expect(record.due(["a"], NOW + 10 * MINUTE)).toBe(true);
    expect(record.begin(["a"], NOW)).toBe(2);
    expect(record.failed(["a"], 2, NOW, null)).toEqual({ tries: 2, nextMs: NOW + 60 * MINUTE });
    expect(record.begin(["a"], NOW)).toBe(TRIES_MAX);
    expect(record.failed(["a"], 3, NOW, null)).toEqual({ tries: 3, nextMs: null });
    expect(record.due(["a"], NOW + 1000 * MINUTE)).toBe(false);
    expect([1, 2, 3].map(waitText)).toEqual(["10 分鐘", "1 小時", undefined]);
  });

  it("count from the start of the session, and are kept as queued.json has them", () => {
    const record = empty();
    record.begin(["a", "b"], NOW);
    const entry = { tries: 1, next: "2026-11-27T02:10:00Z", running: true };
    expect(record.stored()).toEqual(
      new Map([
        ["a", entry],
        ["b", entry],
      ]),
    );
    const restarted = new Unplanned(record.stored(), new Set(["a"]));
    expect(restarted.stored()).toEqual(new Map([["a", entry]]));
    expect(restarted.begin(["a"], NOW)).toBe(2);
  });

  it("start again for all when a new file joins", () => {
    const record = empty();
    record.begin(["a"], NOW);
    record.failed(["a"], 3, NOW, null);
    expect(record.due(["a"], NOW)).toBe(false);
    expect(record.due(["a", "b"], NOW)).toBe(true);
    expect(record.begin(["a", "b"], NOW)).toBe(1);
    expect(record.begin(["a", "b"], NOW)).toBe(2);
  });

  it("end when the file expires before the next one", () => {
    const next = NOW + 10 * MINUTE;
    expect(empty().failed(["a"], 1, NOW, next + 1).nextMs).toBe(next);
    expect(empty().failed(["a"], 1, NOW, next).nextMs).toBeNull();
    expect(empty().failed(["a"], 3, NOW, next).nextMs).toBeNull();
  });

  it("are none when there is no file", () => {
    expect(empty().due([], NOW)).toBe(false);
    expect(empty().begin([], NOW)).toBe(1);
  });
});

describe("a try no end of which is on record", () => {
  it("is running from its start until it failed, was told, or its file is planned", () => {
    const record = empty();
    expect(record.isRunning("a")).toBe(false);
    record.begin(["a", "b", "c"], NOW);
    expect(record.isRunning("a")).toBe(true);
    record.failed(["a"], 1, NOW, null);
    record.told(["b", "new"]);
    record.planned(["c"]);
    record.told(["c"]);
    expect(["a", "b", "c"].filter((file) => record.isRunning(file))).toEqual([]);
    const ended = { tries: 1, next: "2026-11-27T02:10:00Z" };
    expect(record.stored()).toEqual(
      new Map<string, object>([
        ["a", ended],
        ["b", ended],
        ["c", { planned: true }],
      ]),
    );
  });

  it("is taken back whole when it is not to count", () => {
    const record = empty();
    record.begin(["a"], NOW);
    record.failed(["a"], 1, NOW, null);
    const undo = record.mark(["a"]);
    record.begin(["a"], NOW);
    undo();
    expect(record.isRunning("a")).toBe(false);
  });
});

describe("the try some files are at together", () => {
  it("is the latest of them, due when the first is, and none once one is new", () => {
    const record = empty();
    record.failed(["a"], 2, NOW, null);
    record.failed(["b"], 1, NOW, null);
    record.failed(["c"], 3, NOW, null);
    expect(record.tryOf(["a", "b", "c"])).toEqual({ tries: 3, nextMs: NOW + 10 * MINUTE });
    expect(record.tryOf(["c"])).toEqual({ tries: 3, nextMs: null });
    expect(record.tryOf(["a", "new"])).toBeUndefined();
    record.planned(["b"]);
    expect(record.tryOf(["a", "b"])).toBeUndefined();
  });
});

describe("a planned file", () => {
  it("is never due, and was not waiting when it leaves", () => {
    const record = empty();
    expect(record.isPlanned("a")).toBe(false);
    record.begin(["a"], NOW);
    expect(record.isPlanned("a")).toBe(false);
    record.planned(["a"]);
    expect(record.isPlanned("a")).toBe(true);
    expect(record.due(["a"], NOW + 1000 * MINUTE)).toBe(false);
    expect(record.stored()).toEqual(new Map([["a", { planned: true }]]));
    expect(record.forget("a")).toBe(false);
    expect(record.stored()).toEqual(new Map());
  });
});

it("says whether a file that leaves was waiting for another try", () => {
  const record = empty();
  expect(record.forget("a")).toBe(false);
  record.begin(["a"], NOW);
  expect(record.forget("a")).toBe(true);
  expect(record.forget("a")).toBe(false);
});

it("goes back to the mark of the files it names, and leaves the others", () => {
  const record = empty();
  record.begin(["a"], NOW);
  const before = record.stored().get("a");
  const undo = record.mark(["a", "b"]);
  record.planned(["a", "b", "c"]);
  undo();
  expect(record.stored()).toEqual(
    new Map([
      ["a", before],
      ["c", { planned: true }],
    ]),
  );
});
