// Running a schedule now (schedule-run.ts, contracts 3.9 現在跑一次): the
// occurrence it opens, every refusal, when it closes against the next regular
// occurrence, what each reader of `recent` makes of it, and who may ask.
import { describe, expect, it } from "vitest";
import { tick } from "./schedule-clock.js";
import type { TickResult } from "./schedule-clock.js";
import { runNow } from "./schedule-run.js";
import {
  closeOccurrence,
  deleteSchedule,
  editSchedule,
  emptySchedules,
  nextOccurrence,
  parseSchedules,
  pushRecent,
  revertChange,
  skipNext,
  takeOccurrence,
  updateSettings,
} from "./schedules.js";
import type {
  Occurrence,
  RecentEntry,
  ScheduleEnv,
  ScheduleRecord,
  ScheduleResult,
  ScheduleStore,
  Series,
} from "./schedules.js";
import { scheduleLines } from "./lifecycle.js";
import { scheduleView } from "./schedule-view.js";
import { emptyState } from "./topics.js";
import type { TopicState } from "./topics.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** Monday 2026-11-30 10:00 in Taipei: the regular occurrence, coming up from 09:45. */
const T = Date.UTC(2026, 10, 30, 2, 0);
/** The same day at 14:00:20, long after the regular one ended. */
const NOW = Date.UTC(2026, 10, 30, 6, 0, 20);
const KEY = "sync:20261130T0600Z";
const START = "w-s-sync-20261130T0600Z-start";
const END = "w-s-sync-20261130T0600Z-end";

function topics(): TopicState {
  const state = emptyState();
  state.doc.topics = {
    sync: { name: "週會", goal: "g", status: "confirmed", created_at: "T" },
  };
  state.doc.queues = { high: [], normal: [], later: ["sync"] };
  return state;
}

function env(
  nowMs = NOW,
  by: "captain" | "aggregator" = "captain",
  records: readonly ScheduleRecord[] = [],
): ScheduleEnv {
  return {
    topics: topics(),
    nowMs,
    actor: { by, label: "agg" },
    records,
    machineZone: "Asia/Taipei",
  };
}

const iso = (ms: number): string => new Date(ms).toISOString().replace(".000Z", "Z");

/** The regular occurrence of `T` plus `days`, closed as `outcome`. */
function regular(days: number, outcome = "done"): RecentEntry {
  const at = T + days * 24 * HOUR;
  const key = `sync:${iso(at).replace(/[-:]/g, "").replace("00Z", "Z")}`;
  return { key, outcome, by: "board", closed_at: iso(at + HOUR) };
}

/** A daily 10:00 schedule on sync whose occurrence of today was handled. */
function store(extra: Partial<Series> = {}): ScheduleStore {
  const fresh = emptySchedules();
  fresh.series["sync"] = {
    topic: "sync",
    title: "Weekly sync",
    rule: "daily 10:00",
    tz: "Asia/Taipei",
    duration_min: null,
    lead_min: null,
    rt: "none",
    rt_locked: false,
    state: "on",
    locked: false,
    by: "captain",
    created_at: "2026-11-26T06:00:00Z",
    checked_through: iso(T + HOUR),
    ...extra,
  };
  fresh.recent["sync"] = [regular(0)];
  return fresh;
}

function storeOf(result: ScheduleResult): ScheduleStore {
  if (!result.ok || !result.changed)
    throw new Error(`expected a change: ${JSON.stringify(result)}`);
  return result.store;
}

function refusal(result: ScheduleResult): string {
  if (result.ok) throw new Error(`expected a refusal: ${result.line}`);
  return `${result.code}: ${result.line}`;
}

function occurrence(from: ScheduleStore, key = KEY): Occurrence {
  const found = from.occurrences[key];
  if (found === undefined) throw new Error(`no occurrence ${key}`);
  return found;
}

const run = (from: ScheduleStore, nowMs = NOW): ScheduleStore =>
  storeOf(runNow(from, env(nowMs), "sync"));
const at = (nowMs: number, from: ScheduleStore): TickResult =>
  tick(from, { topics: topics(), nowMs });
function after(result: TickResult): ScheduleStore {
  if (result.change === null) throw new Error(`expected a change: ${result.line}`);
  return result.change.store;
}
const ids = (result: TickResult): (string | undefined)[] =>
  result.notices.map((notice) => notice.fixed?.id);

describe("the occurrence it opens", () => {
  it("is due at this minute, marked with who asked, and leaves the clock's mark alone", () => {
    const result = runNow(store(), env(), "sync");
    const next = storeOf(result);
    expect(next.occurrences).toEqual({
      [KEY]: {
        series: "sync",
        at: "2026-11-30T06:00:00Z",
        state: "due",
        opened_at: "2026-11-30T06:00:20Z",
        closes_by: "2026-11-30T07:00:00Z",
        asked_by: "captain",
        notices: { start: START },
      },
    });
    expect(next.series).toEqual(store().series);
    expect(next.recent).toEqual(store().recent);
    expect(result).toMatchObject({
      line: `ok sync 現在跑一次：${KEY} 開了，最晚 11-30（一）15:00 結束`,
      records: [
        {
          kind: "schedule.run",
          topic: "sync",
          text: "排程「Weekly sync」現在跑一次：11-30（一）14:00 那一場開了，最晚 11-30（一）15:00 結束（你在頁面上）",
        },
      ],
    });
  });

  it("carries an ordinary schedule.due, the very one the clock hands over again", () => {
    const result = runNow(store({ rt: "hard-rt", note: "看 notes/" }), env(), "sync");
    const notice = result.ok && result.changed ? result.notice : undefined;
    expect(notice).toMatchObject({
      topic: "sync",
      line: `排程「週會」11-30（一）14:00 時間到了（議題 sync，這一場 ${KEY}）（hard-rt）`,
      fixed: { id: START },
      action: {
        kind: "notice",
        event: "schedule.due",
        topic: { id: "sync", name: "週會" },
        occurrence: {
          key: KEY,
          at: "2026-11-30T06:00:00Z",
          phase: "start",
          rt: "hard-rt",
          late_min: 0,
          expires_at: "2026-11-30T07:00:00Z",
        },
      },
    });
    expect(notice?.action.text).toContain("看 notes/");
    const again = at(NOW, storeOf(result));
    expect(again.change).toBeNull();
    expect(again.notices).toEqual([notice]);
  });

  it("keeps its mark through the file, open and ended; any other mark reads as none", () => {
    const ended = storeOf(closeOccurrence(run(store()), env(), KEY, "done"));
    const both = { ...run(store()), recent: ended.recent };
    const read = parseSchedules(JSON.parse(JSON.stringify(both)));
    expect(occurrence(read).asked_by).toBe("captain");
    expect(read.recent["sync"]?.at(-1)).toMatchObject({ key: KEY, asked_by: "captain" });
    const odd = JSON.parse(
      JSON.stringify(both).replaceAll('"asked_by":"captain"', '"asked_by":"x"'),
    );
    expect(parseSchedules(odd).occurrences[KEY]).not.toHaveProperty("asked_by");
    expect(parseSchedules(odd).recent["sync"]?.at(-1)).not.toHaveProperty("asked_by");
  });
});

describe("one occurrence at a time, one per minute", () => {
  it("is refused while one is open, and says so differently once the clock must end it", () => {
    const open = run(store());
    expect(refusal(runNow(open, env(NOW + 5 * MINUTE), "sync"))).toBe(
      `refused: 排程「Weekly sync」已經有一場開著（${KEY}）；它結束之後才能再跑一次`,
    );
    expect(refusal(runNow(open, env(NOW + HOUR), "sync"))).toBe(
      `refused: ${KEY} 那一場剛到結束的時間，時鐘還沒收走；最多等 30 秒再試一次`,
    );
  });

  it("is refused in a minute whose key was used, and opens in the next", () => {
    const closed = storeOf(closeOccurrence(run(store()), env(), KEY, "done"));
    expect(refusal(runNow(closed, env(NOW + 30_000), "sync"))).toBe(
      "refused: 11-30（一）14:00 這一分鐘已經有一場；過一分鐘再試一次",
    );
    expect(Object.keys(run(closed, NOW + MINUTE).occurrences)).toEqual(["sync:20261130T0601Z"]);
  });

  it("is refused in the minute of a regular occurrence that will not open", () => {
    // Resumed within the minute of 14:00, so the clock looks only after it.
    const resumed = store({ rule: "daily 14:00", checked_through: iso(NOW - 10_000) });
    expect(refusal(runNow(resumed, env(), "sync"))).toContain("這一分鐘已經有一場");
  });
});

describe("the next regular occurrence keeps its time", () => {
  // Tomorrow's occurrence opens at 09:45 in Taipei.
  const OPENS = T + 24 * HOUR - 15 * MINUTE;
  const NEXT = "sync:20261201T0200Z";

  it("closes when the next one opens, untaken or taken, and the next opens on time", () => {
    const nowMs = OPENS - 20 * MINUTE;
    const key = "sync:20261201T0125Z";
    const open = run(store(), nowMs);
    expect(occurrence(open, key).closes_by).toBe(iso(OPENS));
    const taken = storeOf(takeOccurrence(open, env(nowMs + MINUTE, "aggregator"), key));
    expect(occurrence(taken, key)).toMatchObject({
      state: "taken",
      asked_by: "captain",
      closes_by: iso(OPENS),
    });
    const result = at(OPENS, taken);
    expect(after(result).recent["sync"]?.at(-1)).toMatchObject({
      key,
      outcome: "timed_out",
      asked_by: "captain",
    });
    expect(occurrence(after(result), NEXT).state).toBe("upcoming");
  });

  it("a take gives the longest open time when the next one is further off", () => {
    const taken = storeOf(takeOccurrence(run(store()), env(), KEY));
    expect(occurrence(taken).closes_by).toBe("2026-11-30T09:00:00Z");
  });

  it("is refused with less than five minutes left, allowed with five", () => {
    expect(refusal(runNow(store(), env(OPENS - 5 * MINUTE + 1000), "sync"))).toBe(
      "refused: 下一場 12-01（二）10:00 在 12-01（二）09:45 就要開了，剩不到 5 分鐘；等那一場，或先跳過它",
    );
    const last = run(store(), OPENS - 5 * MINUTE);
    expect(occurrence(last, "sync:20261201T0140Z").closes_by).toBe(iso(OPENS));
  });

  it("lets the clock handle an occurrence first: one that just came, and one missed", () => {
    const wait = (when: string) => `refused: ${when} 那一場時鐘還沒處理；最多等 30 秒再試一次`;
    expect(refusal(runNow(store(), env(OPENS), "sync"))).toBe(wait("12-01（二）10:00"));
    const back = T + 30 * HOUR;
    expect(refusal(runNow(store(), env(back), "sync"))).toBe(wait("12-01（二）10:00"));
    const handled = after(at(back, store()));
    expect(handled.recent["sync"]?.at(-1)).toMatchObject({ key: NEXT, outcome: "missed" });
    expect(Object.keys(run(handled, back).occurrences)).toHaveLength(1);
  });

  it("looks past a skipped occurrence, and past none after the end date", () => {
    const skipped = storeOf(skipNext(store(), env(), "sync"));
    const open = run(skipped, OPENS);
    expect(occurrence(open, "sync:20261201T0145Z").closes_by).toBe(iso(OPENS + HOUR));
    const ending = run(store({ until: "2026-11-30" }), T + 13 * HOUR);
    const key = "sync:20261130T1500Z";
    const taken = storeOf(takeOccurrence(ending, env(T + 13 * HOUR), key));
    expect(occurrence(taken, key).closes_by).toBe(iso(T + 16 * HOUR));
  });

  it("a skip taken back while it is open limits a later take", () => {
    const skipped = skipNext(store(), env(NOW, "aggregator"), "sync");
    if (!skipped.ok || !skipped.changed) throw new Error("no skip");
    const { before, after: left } = skipped.records[0];
    const saved = { rid: "r-1", ts: NOW / 1000, kind: "schedule.skipped", by: "aggregator" };
    const records = [{ ...saved, before: before ?? "", after: left ?? "" }];
    const nowMs = OPENS - 90 * MINUTE;
    const key = "sync:20261201T0015Z";
    const open = run(skipped.store, nowMs);
    const reverted = storeOf(revertChange(open, env(nowMs, "captain", records), "r-1"));
    const taken = storeOf(takeOccurrence(reverted, env(nowMs), key));
    expect(occurrence(taken, key).closes_by).toBe(iso(OPENS));
  });

  it("a take never shortens it when a retime put the next one inside it", () => {
    const edit = { topic: "sync", at: { hour: 14, minute: 40 } };
    const moved = storeOf(editSchedule(run(store()), env(NOW), edit));
    const taken = storeOf(takeOccurrence(moved, env(NOW + MINUTE), KEY));
    expect(occurrence(taken).closes_by).toBe("2026-11-30T07:00:00Z");
    // 14:40 opens late, when the asked one ends at 15:00: late, not lost.
    const ended = after(at(NOW + HOUR, taken));
    expect(occurrence(ended, "sync:20261130T0640Z").state).toBe("due");
  });
});

describe("the readers of recent", () => {
  const asked = (n: number, outcome = "done"): RecentEntry => ({
    key: `sync:20261130T06${String(n).padStart(2, "0")}Z`,
    outcome,
    by: "board",
    asked_by: "captain",
    closed_at: "2026-11-30T06:59:00Z",
  });

  it("the clock and the next occurrence look past one, even one a clock going back left ahead", () => {
    const from = store();
    const ahead = { ...asked(0), key: "sync:20261201T0230Z" };
    from.recent["sync"]?.push(ahead);
    const tomorrow = T + 24 * HOUR;
    expect(nextOccurrence(from, "sync", NOW)).toBe(tomorrow);
    expect(Object.keys(after(at(tomorrow, from)).occurrences)).toEqual(["sync:20261201T0200Z"]);
  });

  it("the clock's mark after one still finds an occurrence it has not handled", () => {
    const from = store();
    from.recent["sync"]?.push({ ...asked(0), key: "sync:20261202T0300Z" });
    const found = after(at(T + 49 * HOUR + 30 * MINUTE, from));
    expect(found.recent["sync"]?.at(-1)).toMatchObject({ outcome: "missed", count: 2 });
  });

  it("keeps the last keep_runs of each kind apart, also when the setting shrinks", () => {
    const from = storeOf(updateSettings(store(), env(), { keep_runs: 12 }));
    from.recent["sync"] = [];
    for (let n = 0; n < 12; n += 1) {
      pushRecent(from, "sync", regular(n - 12));
      pushRecent(from, "sync", asked(n));
    }
    pushRecent(from, "sync", asked(12));
    const kept = from.recent["sync"];
    expect(kept.filter((entry) => entry.asked_by === undefined)).toHaveLength(12);
    expect(kept.filter((entry) => entry.asked_by !== undefined).map((entry) => entry.key)).toEqual(
      Array.from({ length: 12 }, (_, n) => asked(n + 1).key),
    );
    expect(kept.slice(0, 3)).toEqual([regular(-12), regular(-11), asked(1)]);
    const shrunk = storeOf(updateSettings(from, env(), { keep_runs: 10 })).recent["sync"];
    expect(shrunk).toHaveLength(20);
    expect(shrunk?.[0]).toEqual(regular(-10));
  });

  it("ten of them do not bring back a skipped occurrence", () => {
    const skipped = storeOf(skipNext(store(), env(), "sync"));
    for (let n = 0; n < 11; n += 1) pushRecent(skipped, "sync", asked(n));
    expect(at(T + 24 * HOUR, skipped).change).toBeNull();
  });

  it("a retime keeps one, closed before its own minute by a clock that went back", () => {
    const from = store();
    const odd = { ...asked(30, "skipped"), closed_at: "2026-11-30T06:00:00Z" };
    from.recent["sync"]?.push(odd);
    const edited = editSchedule(from, env(), { topic: "sync", at: { hour: 11, minute: 0 } });
    expect(storeOf(edited).recent["sync"]).toContainEqual(odd);
    const view = scheduleView(from, topics(), [], NOW);
    expect(view.series[0]?.strip[0]).toMatchObject({ key: odd.key, advance: false });
  });

  it("S6 neither counts one nor is broken by one", () => {
    const from = store();
    from.recent["sync"] = [
      regular(-2, "untaken"),
      asked(0),
      regular(-1, "untaken"),
      asked(1, "untaken"),
      regular(0, "timed_out"),
      asked(2, "timed_out"),
    ];
    expect(scheduleLines(from, (id) => id, [])[0]?.unanswered).toBe(3);
  });

  it("the page's strip says who asked, and nobody for a regular one", () => {
    const from = store();
    from.recent["sync"]?.push({ ...asked(0), asked_by: "aggregator" });
    const strip = scheduleView(from, topics(), [], NOW).series[0]?.strip;
    expect(strip?.map((cell) => cell.asked_by)).toEqual(["aggregator", null]);
  });
});

describe("when and who", () => {
  const refused = (from: ScheduleStore, by: "captain" | "aggregator" = "captain", nowMs = NOW) =>
    refusal(runNow(from, env(nowMs, by), "sync"));

  it("is refused for a schedule that does not ring, saying what to do first", () => {
    expect(refused(store({ state: "paused" }))).toBe(
      "refused: 議題 sync 的排程暫停中；先恢復它（schedule resume sync），再現在跑一次",
    );
    const all = store();
    all.settings.all_paused = true;
    expect(refused(all)).toBe("refused: 所有排程暫停中；先在頁面上按「全部恢復」，再現在跑一次");
    const waiting = store({ by: "aggregator", seen: false });
    waiting.settings.aggregator_needs_enable = true;
    expect(refused(waiting)).toBe(
      "refused: 排程「Weekly sync」還沒啟用；先請 captain 在頁面上按啟用，再現在跑一次",
    );
    const ended = "refused: 議題 sync 的排程已經結束（到 2026-11-30 為止）；要再響，";
    expect(refused(store({ state: "ended", until: "2026-11-30" }))).toContain(ended);
    // Past its end date, before the clock's next check ends it.
    expect(refused(store({ until: "2026-11-30" }), "captain", T + 14 * HOUR)).toContain(ended);
    expect(refusal(runNow(emptySchedules(), env(), "sync"))).toBe("refused: 議題 sync 沒有排程。");
  });

  it("the lock and the hourly cap hold the aggregator, not the captain", () => {
    const locked = store({ locked: true });
    expect(refused(locked, "aggregator")).toContain("上了鎖，agg 不能改");
    expect(run(locked).occurrences[KEY]?.asked_by).toBe("captain");
    const records = Array.from({ length: 10 }, (_, n) => ({
      rid: `r-${n}`,
      ts: NOW / 1000 - 60,
      kind: "schedule.run",
      by: "aggregator",
    }));
    const capped = runNow(store(), env(NOW, "aggregator", records), "sync");
    expect(refusal(capped)).toContain("超過每小時上限");
    const under = runNow(store(), env(NOW, "aggregator", records.slice(1)), "sync");
    expect(occurrence(storeOf(under)).asked_by).toBe("aggregator");
    expect(
      storeOf(runNow(store(), env(NOW, "captain", records), "sync")).occurrences,
    ).toHaveProperty([KEY]);
    // The captain's own do not count against the aggregator.
    const captains = records.map((record) => ({ ...record, by: "captain" }));
    expect(runNow(store(), env(NOW, "aggregator", captains), "sync").ok).toBe(true);
  });

  describe("on a schedule the aggregator made, its first-ring minutes hold the aggregator", () => {
    const HELD =
      "refused: 排程「Weekly sync」是 agg 剛建的，建立後 60 分鐘內 agg 不能要求現在跑；11-30（一）14:30 起可以";
    /** Made at 13:29:40 in Taipei, with 60 first-ring minutes unless `ahead` says otherwise. */
    const CREATED = NOW - 30 * MINUTE - 40_000;
    const made = (extra: Partial<Series> = {}, ahead = 60): ScheduleStore => {
      const from = store({ by: "aggregator", seen: true, created_at: iso(CREATED), ...extra });
      from.settings.first_bell_min_ahead = ahead;
      return from;
    };
    const ask = (from: ScheduleStore, nowMs = NOW, by: "captain" | "aggregator" = "aggregator") =>
      runNow(from, env(nowMs, by), "sync");

    it("inside the time, up to its last second, and not from its end on", () => {
      expect(refusal(ask(made()))).toBe(HELD);
      expect(refusal(ask(made(), CREATED + HOUR - 1000))).toBe(HELD);
      expect(ask(made(), CREATED + HOUR).ok).toBe(true);
    });

    it("also after a retime, which does not start the time again", () => {
      const old = made({ created_at: iso(NOW - 2 * HOUR) });
      const edit = { topic: "sync", at: { hour: 11, minute: 0 } };
      const retimed = editSchedule(old, env(NOW, "aggregator"), edit);
      expect(ask(storeOf(retimed)).ok).toBe(true);
    });

    it("not with the setting at 0, on one the captain made, or asked on the page", () => {
      expect(ask(made({ created_at: iso(NOW - 20_000) }, 0)).ok).toBe(true);
      expect(ask(made({ by: "captain" })).ok).toBe(true);
      expect(ask(made(), NOW, "captain").ok).toBe(true);
    });
  });

  it("is not among the changes the captain sees as made or takes back", () => {
    const records = [{ rid: "r-1", ts: NOW / 1000, kind: "schedule.run", by: "aggregator" }];
    expect(scheduleView(store(), topics(), records, NOW).recent).toEqual([]);
    expect(refusal(revertChange(store(), env(NOW, "captain", records), "r-1"))).toContain(
      "不能撤回",
    );
  });
});

describe("how it ends", () => {
  it("by a close with its result, and by deleting the schedule, with its mark and duration", () => {
    const later = env(NOW + 10 * MINUTE, "aggregator");
    const result = {
      link: "https://example.test/1",
      parts: [{ name: "a", outcome: "done" as const }],
    };
    const closed = storeOf(closeOccurrence(run(store()), later, KEY, "done", "好了", result));
    expect(closed.recent["sync"]?.at(-1)).toEqual({
      key: KEY,
      outcome: "done",
      by: "aggregator",
      asked_by: "captain",
      note: "好了",
      closed_at: "2026-11-30T06:10:20Z",
      duration_s: 600,
      notices: { start: START },
      ...result,
    });
    const deleted = storeOf(deleteSchedule(run(store()), env(), "sync"));
    expect(deleted.recent["sync"]?.at(-1)).toMatchObject({
      outcome: "skipped",
      asked_by: "captain",
    });
  });

  it("by time with an end notice that lasts to the next coming-up notice", () => {
    const result = at(NOW + HOUR, run(store()));
    expect(after(result).recent["sync"]?.at(-1)).toMatchObject({
      key: KEY,
      outcome: "untaken",
      by: "board",
      asked_by: "captain",
      notice: END,
    });
    expect(result.notices[0]?.action).toMatchObject({
      event: "schedule.untaken",
      occurrence: { key: KEY, phase: "end", expires_at: "2026-12-01T01:45:00Z" },
    });
  });

  it("the end notice of one that ended as the next opened is not already out of date", () => {
    const opens = T + 24 * HOUR - 15 * MINUTE;
    const result = at(opens, run(store(), opens - 10 * MINUTE));
    const ended = result.notices.find((notice) => notice.action.event === "schedule.untaken");
    const expires = iso(opens + 24 * HOUR);
    expect(ended?.action.occurrence?.expires_at).toBe(expires);
    expect(ids(result)).toContain("w-s-sync-20261201T0200Z-pre");
    // Built again after a stop, it is the same notice.
    const again = at(opens + MINUTE, after(result));
    expect(again.notices.find((notice) => notice.fixed?.id === ended?.fixed?.id)).toEqual(ended);
  });

  it("the end notice of a regular one still counts from its own time, however late it ended", () => {
    const from = store({ checked_through: iso(T - HOUR) });
    delete from.recent["sync"];
    from.settings.max_open_min = 24 * 60;
    const key = "sync:20261130T0200Z";
    const taken = storeOf(takeOccurrence(after(at(T, from)), env(T, "aggregator"), key));
    const result = at(T + 24 * HOUR, taken);
    const ended = result.notices.find((notice) => notice.action.event === "schedule.timed_out");
    expect(ended?.action.occurrence).toMatchObject({
      key,
      expires_at: iso(T + 24 * HOUR - 15 * MINUTE),
    });
  });
});
