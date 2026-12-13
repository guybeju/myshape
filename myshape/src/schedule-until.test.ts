// A schedule's end date (until, state ended) and the history length
// (keep_runs) in schedules.ts: what add, edit, pause, skip, undo and
// archive do around an end date, and how many ended occurrences each
// schedule keeps when the captain grows or shrinks the setting.
import { describe, expect, it } from "vitest";
import {
  addSchedule,
  editSchedule,
  emptySchedules,
  isPastEnd,
  parseSchedules,
  pauseForArchive,
  pushRecent,
  revertChange,
  setPaused,
  skipNext,
  updateSettings,
} from "./schedules.js";
import type {
  RecentEntry,
  ScheduleEnv,
  ScheduleInput,
  ScheduleRecord,
  ScheduleResult,
  ScheduleStore,
  Series,
} from "./schedules.js";
import { emptyState } from "./topics.js";
import type { TopicState } from "./topics.js";

// Thursday 2026-11-26 14:00 in Taipei.
const NOW = Date.UTC(2026, 10, 26, 6, 0);

function topics(): TopicState {
  const state = emptyState();
  const topic = (name: string) => ({
    name,
    goal: "g",
    status: "confirmed" as const,
    created_at: "T",
  });
  state.doc.topics = { sync: topic("週會"), mail: topic("看信") };
  state.doc.queues = { high: [], normal: [], later: ["sync", "mail"] };
  return state;
}

function env(
  by: "captain" | "aggregator" = "captain",
  extra: Partial<ScheduleEnv> = {},
): ScheduleEnv {
  return {
    topics: topics(),
    nowMs: NOW,
    actor: { by, label: "agg" },
    records: [],
    machineZone: "Asia/Taipei",
    ...extra,
  };
}

const WEEKLY: ScheduleInput = { topic: "sync", days: ["mon"], at: { hour: 10, minute: 0 } };

function storeOf(result: ScheduleResult): ScheduleStore {
  if (!result.ok || !result.changed)
    throw new Error(`expected a change: ${JSON.stringify(result)}`);
  return result.store;
}

function lineOf(result: ScheduleResult): string {
  return result.ok ? result.line : `${result.code}: ${result.line}`;
}

function sync(store: ScheduleStore): Series {
  const series = store.series["sync"];
  if (series === undefined) throw new Error("no schedule sync");
  return series;
}

/** A schedule on sync that ended at its end date, as the clock leaves it. */
function endedStore(extra: Partial<Series> = {}): ScheduleStore {
  const store = storeOf(addSchedule(emptySchedules(), env(), { ...WEEKLY, until: "2026-11-30" }));
  Object.assign(sync(store), {
    state: "ended",
    ended_notice: "w-s-sync-20261130T1600Z-ended",
    checked_through: "2026-11-30T16:00:00Z",
    ...extra,
  });
  return store;
}

describe("setting an end date", () => {
  it("adds a schedule with one and says it in the reply", () => {
    const result = addSchedule(emptySchedules(), env(), { ...WEEKLY, until: "2026-12-31" });
    expect(lineOf(result)).toBe(
      "ok sync 已排程：每週一 10:00（Asia/Taipei），到 2026-12-31 為止，最快的一場是 11-30（一）10:00",
    );
    expect(sync(storeOf(result)).until).toBe("2026-12-31");
  });

  it("takes today, in the schedule's zone, and says when nothing is left before it", () => {
    const result = addSchedule(emptySchedules(), env(), { ...WEEKLY, until: "2026-11-26" });
    expect(lineOf(result)).toContain("到 2026-11-26 為止，之後沒有場次");
  });

  it("refuses a day already past, a date that is not one, and leaves the store alone", () => {
    expect(lineOf(addSchedule(emptySchedules(), env(), { ...WEEKLY, until: "2026-11-25" }))).toBe(
      "usage: --until 2026-11-25 已經過了（Asia/Taipei 現在是 11-26（四）14:00）；要是今天或之後的日期",
    );
    for (const bad of ["2026-02-30", "2026-13-01", "20261231", "tomorrow"])
      expect(lineOf(addSchedule(emptySchedules(), env(), { ...WEEKLY, until: bad }))).toMatch(
        /^usage: --until 要是 YYYY-MM-DD/,
      );
    // 14:00 on 11-26 in Taipei is still 20:00 on 11-25 in Honolulu.
    const zoned = addSchedule(emptySchedules(), env(), {
      ...WEEKLY,
      tz: "Pacific/Honolulu",
      until: "2026-11-25",
    });
    expect(lineOf(zoned)).toMatch(/^ok sync 已排程/);
  });

  it("edits only the end date, clears it, and a repeat changes nothing", () => {
    const base = storeOf(addSchedule(emptySchedules(), env(), WEEKLY));
    const set = editSchedule(base, env(), { topic: "sync", until: "2026-12-31" });
    expect(lineOf(set)).toContain("每週一 10:00（Asia/Taipei），到 2026-12-31 為止");
    expect(editSchedule(storeOf(set), env(), { topic: "sync", until: "2026-12-31" })).toMatchObject(
      {
        changed: false,
      },
    );
    const cleared = storeOf(editSchedule(storeOf(set), env(), { topic: "sync", until: null }));
    expect(sync(cleared)).not.toHaveProperty("until");
    expect(editSchedule(cleared, env(), { topic: "sync", until: null })).toMatchObject({
      changed: false,
    });
  });

  it("ends at the start of the day after it, in the schedule's zone", () => {
    const series = { until: "2026-11-30", tz: "Asia/Taipei" };
    const nextMidnight = Date.UTC(2026, 10, 30, 16, 0);
    expect(isPastEnd(series, nextMidnight)).toBe(true);
    expect(isPastEnd(series, nextMidnight - 60_000)).toBe(false);
    expect(isPastEnd({ tz: "Asia/Taipei" }, nextMidnight)).toBe(false);
  });

  it("is put back with the skipped occurrence when an edit is taken back", () => {
    const agg = env("aggregator");
    const base = storeOf(addSchedule(emptySchedules(), agg, { ...WEEKLY, until: "2026-12-31" }));
    const skipped = storeOf(skipNext(base, agg, "sync"));
    const edit = editSchedule(skipped, agg, { topic: "sync", at: { hour: 11, minute: 0 } });
    if (!edit.ok || !edit.changed) throw new Error("no change");
    const [made] = edit.records;
    const record: ScheduleRecord = {
      rid: "r-1",
      ts: NOW / 1000,
      kind: made.kind,
      by: "aggregator",
      before: made.before as string,
      after: made.after as string,
    };
    const reverted = storeOf(
      revertChange(edit.store, env("captain", { records: [record] }), "r-1"),
    );
    expect(sync(reverted)).toMatchObject({ rule: "weekly mon 10:00", until: "2026-12-31" });
    expect(reverted.recent["sync"]).toEqual(skipped.recent["sync"]);
    expect(skipped.recent["sync"]).toHaveLength(1);
  });
});

describe("an ended schedule", () => {
  it("rings again when its end date moves later or is cleared, counting from now", () => {
    for (const until of ["2026-12-31", null]) {
      const result = editSchedule(endedStore(), env("captain", { nowMs: NOW + 7 * 86_400_000 }), {
        topic: "sync",
        until,
      });
      expect(lineOf(result)).toContain("排程重新開始");
      const series = sync(storeOf(result));
      expect(series.state).toBe("on");
      expect(series).not.toHaveProperty("ended_notice");
      expect(series.checked_through).toBe("2026-12-03T06:00:00Z");
    }
  });

  it("stays ended when an edit leaves its end date in the past", () => {
    const later = env("captain", { nowMs: NOW + 7 * 86_400_000 });
    const retimed = storeOf(
      editSchedule(endedStore(), later, { topic: "sync", at: { hour: 9, minute: 0 } }),
    );
    expect(sync(retimed).state).toBe("ended");
    expect(
      lineOf(editSchedule(endedStore(), later, { topic: "sync", until: "2026-12-01" })),
    ).toContain("已經過了");
  });

  it("holds the aggregator to the lock and the active limit when it switches one on again", () => {
    const later = env("aggregator", { nowMs: NOW + 7 * 86_400_000 });
    expect(lineOf(editSchedule(endedStore(), later, { topic: "sync", until: null }))).toContain(
      "上了鎖",
    );
    const full = endedStore({ locked: false });
    full.settings.max_active = 1;
    full.series["mail"] = { ...sync(full), topic: "mail", state: "on" };
    expect(lineOf(editSchedule(full, later, { topic: "sync", until: null }))).toContain(
      "啟用中的排程已有 1 筆",
    );
  });

  it("is not paused, resumed or skipped: its end date is what changes", () => {
    expect(lineOf(setPaused(endedStore(), env(), "sync", true))).toBe(
      "ok sync 排程已經結束（到 2026-11-30 為止）",
    );
    const resumed = lineOf(setPaused(endedStore(), env(), "sync", false));
    expect(resumed).toBe(
      "refused: 議題 sync 的排程已經結束（到 2026-11-30 為止）；要再響，用 schedule edit sync --until <日期> 改到之後，或 --until none 清除",
    );
    expect(lineOf(skipNext(endedStore(), env(), "sync"))).toBe(resumed);
  });

  it("says no occurrence is left to skip past its end date, and none after a last skip", () => {
    const last = storeOf(addSchedule(emptySchedules(), env(), { ...WEEKLY, until: "2026-11-30" }));
    const skipped = skipNext(last, env(), "sync");
    expect(lineOf(skipped)).toBe(
      "ok sync 跳過 11-30（一）10:00 那一場，下一場是 沒有了（到 2026-11-30 為止）",
    );
    expect(lineOf(skipNext(storeOf(skipped), env(), "sync"))).toContain("本來就已跳過");
    const none = storeOf(addSchedule(emptySchedules(), env(), { ...WEEKLY, until: "2026-11-27" }));
    expect(lineOf(skipNext(none, env(), "sync"))).toBe(
      "refused: 議題 sync 的排程到 2026-11-27 為止，之後沒有場次可以跳過",
    );
  });

  it("is left as it is when its topic is archived", () => {
    expect(pauseForArchive(endedStore(), env(), "sync")).toBeNull();
  });

  it("says why the aggregator's earlier change cannot be taken back once it ended", () => {
    const edit = editSchedule(
      storeOf(addSchedule(emptySchedules(), env("aggregator"), WEEKLY)),
      env("aggregator"),
      { topic: "sync", until: "2026-11-30" },
    );
    if (!edit.ok || !edit.changed) throw new Error("no change");
    const [made] = edit.records;
    const record: ScheduleRecord = {
      rid: "r-1",
      ts: NOW / 1000,
      kind: made.kind,
      by: "aggregator",
      before: made.before as string,
      after: made.after as string,
    };
    const ended = structuredClone(edit.store);
    sync(ended).state = "ended";
    expect(lineOf(revertChange(ended, env("captain", { records: [record] }), "r-1"))).toBe(
      "refused: 排程 sync 已經過了結束日期而結束；要再響，請直接改結束日期或清除。",
    );
    expect(lineOf(revertChange(edit.store, env("captain", { records: [record] }), "r-1"))).toBe(
      "ok 已撤回 r-1",
    );
  });

  it("reads back from the file, and an end date that is not one reads as none", () => {
    const raw = JSON.parse(JSON.stringify(endedStore())) as {
      series: Record<string, Record<string, unknown>>;
    };
    const parsed = parseSchedules(raw);
    expect(sync(parsed)).toMatchObject({
      state: "ended",
      until: "2026-11-30",
      ended_notice: "w-s-sync-20261130T1600Z-ended",
    });
    (raw.series["sync"] as Record<string, unknown>)["until"] = "2026-11-31";
    expect(sync(parseSchedules(raw))).not.toHaveProperty("until");
  });
});

describe("how many ended occurrences a schedule keeps", () => {
  const entry = (n: number): RecentEntry => ({
    key: `sync:202611${String(n).padStart(2, "0")}T0200Z`,
    outcome: "untaken",
    by: "board",
  });

  function filled(count: number, keep: number): ScheduleStore {
    const store = storeOf(addSchedule(emptySchedules(), env(), WEEKLY));
    store.settings.keep_runs = keep;
    for (let n = 1; n <= count; n += 1) pushRecent(store, "sync", entry(n));
    return store;
  }

  it("keeps the newest keep_runs, ten by default", () => {
    expect(filled(12, 10).recent["sync"]?.map((kept) => kept.key)).toEqual(
      [3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((n) => entry(n).key),
    );
    expect(filled(30, 25).recent["sync"]).toHaveLength(25);
    expect(emptySchedules().settings.keep_runs).toBe(10);
  });

  it("takes 10 to 100 whole, and refuses anything else", () => {
    for (const keep of [10, 55, 100])
      expect(updateSettings(emptySchedules(), env(), { keep_runs: keep })).toMatchObject({
        changed: keep !== 10,
      });
    for (const bad of [9, 101, 10.5, "20", null])
      expect(lineOf(updateSettings(emptySchedules(), env(), { keep_runs: bad }))).toBe(
        "usage: 每筆排程留幾場紀錄要是 10 到 100 的整數",
      );
  });

  it("drops the oldest of every schedule when it shrinks, and keeps all when it grows", () => {
    const shrunk = storeOf(updateSettings(filled(30, 30), env(), { keep_runs: 12 }));
    expect(shrunk.recent["sync"]?.map((kept) => kept.key)).toEqual(
      filled(30, 30)
        .recent["sync"]?.slice(-12)
        .map((kept) => kept.key),
    );
    const grown = storeOf(updateSettings(filled(10, 10), env(), { keep_runs: 40 }));
    expect(grown.recent["sync"]).toHaveLength(10);
    pushRecent(grown, "sync", entry(11));
    expect(grown.recent["sync"]).toHaveLength(11);
  });

  it("reads a stored value out of range, or a missing one, as ten", () => {
    for (const stored of [5, 101, "30", undefined])
      expect(parseSchedules({ v: 1, settings: { keep_runs: stored } }).settings.keep_runs).toBe(10);
    expect(parseSchedules({ v: 1, settings: { keep_runs: 50 } }).settings.keep_runs).toBe(50);
  });
});

describe("the end notice setting", () => {
  it("is notice by default, takes notice or record, and reads anything else as notice", () => {
    expect(emptySchedules().settings.end_notice).toBe("notice");
    const result = updateSettings(emptySchedules(), env(), { end_notice: "record" });
    if (!result.ok || !result.changed) throw new Error("no change");
    expect(result.records[0].text).toBe(
      "排程設定：沒人接或逾時結束的場次 notice → record（你在頁面上）",
    );
    expect(lineOf(updateSettings(emptySchedules(), env(), { end_notice: "loud" }))).toBe(
      "usage: 沒人接或逾時結束的場次要是 notice、record",
    );
    expect(parseSchedules({ v: 1, settings: { end_notice: "loud" } }).settings.end_notice).toBe(
      "notice",
    );
    expect(parseSchedules({ v: 1, settings: { end_notice: "record" } }).settings.end_notice).toBe(
      "record",
    );
  });
});
