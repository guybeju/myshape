import { describe, expect, it } from "vitest";
import {
  LIFECYCLE,
  TODO_TRANSITIONS,
  destinationOf,
  emptyLifecycle,
  isTimed,
  nextClocks,
  questionHashes,
  scheduleLines,
  todoState,
  todoTransitionProblem,
  visibleWait,
  writeLines,
} from "./lifecycle.js";
import type {
  Card,
  CardState,
  Clock,
  LifecycleContext,
  LifecycleStore,
  TodoCardState,
} from "./lifecycle.js";
import {
  DEFAULT_DEADLINES,
  TIMED_STATES,
  changeSettings,
  defaultSettings,
  durationWords,
  parseSettings,
} from "./lifecycle-settings.js";
import type { JournalEvent } from "./journal.js";
import { parseReport } from "./report.js";
import type { HomeReport, ReportHold, ReportQueued, ReportTask } from "./report.js";
import { emptySchedules } from "./schedules.js";
import type { Series } from "./schedules.js";
import { generator } from "./seeded-random.test-helper.js";
import { emptyState } from "./topics.js";
import type { TopicState } from "./topics.js";
import { emptyTodos } from "./todos.js";
import type { TodoItem, TodoStore } from "./todos.js";
import { evaluateBoard } from "./view.js";
import type { HomeSnapshot, ViewInput } from "./view.js";
import type { WriteRecord } from "./writes.js";
import { NO_MACHINES } from "./machines.js";
import { NO_METRICS } from "./metrics.js";

const NOW = Date.parse("2026-11-27T00:00:00Z");
const MINUTE = 60_000;
const DAY = 1440 * MINUTE;
const ago = (ms: number): string => new Date(NOW - ms).toISOString();

function topics(): TopicState {
  const state = emptyState();
  const topic = (name: string) => ({
    name,
    goal: "g",
    status: "confirmed" as const,
    created_at: "",
  });
  state.doc.topics = { hi: topic("High"), idle: topic("Idle"), lt: topic("Later") };
  state.doc.queues = { high: ["hi"], normal: ["idle"], later: ["lt"] };
  state.archive.topics = { gone: { ...topic("Gone"), archived_at: "2026-06-01T00:00:00Z" } };
  return state;
}

function report(extra: Partial<HomeReport> = {}): HomeReport {
  return {
    queued: [],
    code_commit: "c",
    ledger_enabled: true,
    tasks: [],
    holds: [],
    status_decisions: [],
    topics: {},
    topic_asks: {},
    ledger: { status: "absent", to_offset: 0, to_prefix_sha256: "-", more: false, lines: [] },
    ledger_hint: null,
    aggregator: null,
    secondmates: [],
    closed_holds: [],
    closed_cursor: null,
    metrics: NO_METRICS,
    machines: NO_MACHINES,
    ...extra,
  };
}

function hold(id: string, extra: Partial<ReportHold> = {}): ReportHold {
  return {
    id,
    title: id,
    question: `q ${id}`,
    hold_bucket: "live",
    hold_until: null,
    unresolved_blocker_ids: [],
    hold_age_days: 1,
    origin: "",
    on_answer: null,
    option_results: null,
    hold_set: null,
    ...extra,
  };
}

function queued(id: string, extra: Partial<ReportQueued> = {}): ReportQueued {
  return {
    id,
    kind: "ship",
    title: id,
    hold: null,
    captain: false,
    blockers: [],
    topic_hint: "hi",
    hold_until: null,
    turn: false,
    ...extra,
  };
}

function task(id: string, state: string, extra: Partial<ReportTask> = {}): ReportTask {
  return { id, kind: "ship", state, source: "pane", detail: "", unstarted: false, ...extra };
}

function home(id: string, extra: Partial<HomeSnapshot> = {}): HomeSnapshot {
  return { id, report: report(), lastOkAt: NOW - 1000, error: null, version: "same", ...extra };
}

function item(state: TodoItem["state"]): TodoItem {
  return {
    title: `item ${state}`,
    topic: "hi",
    action: "do",
    guidance: "",
    commands: [],
    state,
    reason: null,
    at: "T",
    by: "plain",
    ref: "",
    captain_closes: false,
    created_at: "T",
  };
}

function context(store: LifecycleStore, extra: Partial<LifecycleContext> = {}): LifecycleContext {
  return {
    store,
    schedules: [],
    allPaused: false,
    writes: [],
    fresh: new Set(["main"]),
    present: new Set(["main"]),
    questions: new Map(),
    readFrom: new Map([["main", NOW - 1000]]),
    label: "plain",
    nowMs: NOW,
    ...extra,
  };
}

function look(
  homes: HomeSnapshot[],
  store: LifecycleStore = emptyLifecycle(),
  extra: {
    todos?: TodoStore;
    context?: Partial<LifecycleContext>;
    events?: JournalEvent[];
    topics?: TopicState;
  } = {},
) {
  const input: ViewInput = {
    topics: extra.topics ?? topics(),
    todos: extra.todos ?? emptyTodos(),
    homes,
    events: extra.events ?? [],
    summaries: [],
    nowMs: NOW,
    staleMs: 180_000,
    label: "plain",
    lifecycle: context(store, extra.context),
  };
  return evaluateBoard(input);
}

/** The board's look at `nowMs`, from the memory an earlier look saved; that look's memory after it. */
function lookAt(homes: HomeSnapshot[], store: LifecycleStore, nowMs: number) {
  const result = evaluateBoard({
    topics: topics(),
    todos: emptyTodos(),
    homes: homes.map((snapshot) => ({ ...snapshot, lastOkAt: nowMs - 1000 })),
    events: [],
    summaries: [],
    nowMs,
    staleMs: 180_000,
    label: "plain",
    lifecycle: context(store, { nowMs, readFrom: new Map([["main", nowMs - 1000]]) }),
  });
  return { ...result, store: { ...store, ...result.evaluation.memory } };
}

const stateOf = (cards: Card[], key: string): CardState | undefined =>
  cards.find((card) => card.key === key)?.state;

/** A store whose clocks say each key was first seen in its state `ms` ago. */
function seen(entries: [string, Clock["state"], number][]): LifecycleStore {
  const store = emptyLifecycle();
  for (const [key, state, ms] of entries) store.clocks[key] = { state, since: ago(ms), sig: "" };
  return store;
}

describe("the rule table", () => {
  it("gives every state an owner, and every state the aggregator owns a deadline", () => {
    for (const [state, rule] of Object.entries(LIFECYCLE)) {
      if (rule.owner === "aggregator") expect(rule.deadline, state).not.toBeNull();
      else expect(rule.deadline, state).toBeNull();
    }
  });

  it("times each timed state by its own setting, and every setting times a state", () => {
    for (const state of TIMED_STATES) {
      expect(LIFECYCLE[state]).toEqual({ owner: "aggregator", deadline: state });
      expect(isTimed(state)).toBe(true);
    }
    expect(isTimed("T1")).toBe(false);
    expect(isTimed("N2")).toBe(false);
    // N3, the 沒人接 card the captain gave the aggregator, is timed by its own setting too.
    expect(LIFECYCLE.N3).toEqual({ owner: "aggregator", deadline: "N3" });
    expect(isTimed("N3")).toBe(false);
  });

  it("sends a topic with no work to 沒人處理的議題, D5 to the queue, every other card to 沒人接", () => {
    expect(destinationOf("T2")).toBe("idle");
    expect(destinationOf("D5")).toBe("queue");
    for (const state of TIMED_STATES.filter((name) => !["T2", "D5"].includes(name)))
      expect(destinationOf(state)).toBe("stall");
  });
});

describe("the state of every card", () => {
  it("classifies decisions, first rule that matches", () => {
    const { evaluation } = look([
      home("main", {
        report: report({
          holds: [
            hold("live"),
            hold("dated", { hold_bucket: "dated", hold_until: "2026-12-30" }),
            hold("due", { hold_bucket: "dated", hold_until: "2026-11-01" }),
            hold("waits", { hold_bucket: "blocked", unresolved_blocker_ids: ["q"] }),
            hold("lost", { hold_bucket: "blocked", unresolved_blocker_ids: ["nowhere"] }),
            hold("weird", { hold_bucket: "unknown", unreadable: '"snoozed"' }),
          ],
          queued: [queued("q")],
        }),
      }),
    ]);
    const states = ["live", "dated", "due", "waits", "lost", "weird"].map((id) =>
      stateOf(evaluation.cards, `hold\tmain\t${id}`),
    );
    expect(states).toEqual(["D1", "D3", "D1", "D4", "D5", "D9"]);
  });

  it("puts a decision put off by a delivered answer by its date, not in D8", () => {
    const write = (taskId: string, state: string, settledAt: number | null = NOW - 5000) => ({
      kind: "answer",
      home: "main",
      task: taskId,
      topic: null,
      state,
      question_sha256: "sha",
      mode: "defer",
      settledAt,
    });
    const ids = ["put-off", "due-again", "unread", "sending", "failed"];
    const { evaluation } = look(
      [
        home("main", {
          report: report({
            holds: [
              hold("put-off", { hold_bucket: "dated", hold_until: "2026-12-30" }),
              hold("due-again", { hold_bucket: "dated", hold_until: "2026-11-01" }),
              hold("unread", { hold_bucket: "dated", hold_until: "2026-12-30" }),
              hold("sending"),
              hold("failed"),
            ],
          }),
        }),
      ],
      emptyLifecycle(),
      {
        context: {
          writes: [
            write("put-off", "delivered"),
            write("due-again", "delivered"),
            // Delivered after the last good read began: still the board's to finish.
            write("unread", "delivered", NOW - 1000),
            write("sending", "retrying"),
            write("failed", "unknown"),
          ],
          questions: new Map(ids.map((id) => [`main\t${id}`, "sha"])),
        },
      },
    );
    expect(ids.map((id) => stateOf(evaluation.cards, `hold\tmain\t${id}`))).toEqual([
      "D3",
      "D1",
      "D6",
      "D6",
      "D7",
    ]);
  });

  it("keeps a decision with no date that a later put off in D11 until a read shows its day, then in D3", () => {
    const put = {
      kind: "answer",
      home: "main",
      task: "h",
      topic: null,
      state: "delivered",
      question_sha256: "sha",
      mode: "defer",
      settledAt: NOW - 5000,
    };
    const stateAs = (extra: Partial<ReportHold>): string | undefined => {
      const { evaluation } = look(
        [home("main", { report: report({ holds: [hold("h", extra)] }) })],
        emptyLifecycle(),
        { context: { writes: [put], questions: new Map([["main\th", "sha"]]) } },
      );
      return stateOf(evaluation.cards, "hold\tmain\th");
    };
    expect(stateAs({ hold_bucket: "deferred" })).toBe("D11");
    expect(stateAs({ hold_bucket: "dated", hold_until: "2026-12-30" })).toBe("D3");
  });

  it("goes by the latest answer of a decision that was put off before", () => {
    const write = (mode: string, state: string) => ({
      kind: "answer",
      home: "main",
      task: "h",
      topic: null,
      state,
      question_sha256: "sha",
      mode,
      settledAt: NOW - 5000,
    });
    const after = (mode: string, state: string): string | undefined => {
      const { evaluation } = look(
        [home("main", { report: report({ holds: [hold("h")] }) })],
        emptyLifecycle(),
        {
          context: {
            writes: [write("defer", "delivered"), write(mode, state)],
            questions: new Map([["main\th", "sha"]]),
          },
        },
      );
      return stateOf(evaluation.cards, "hold\tmain\th");
    };
    expect(after("release", "failed")).toBe("D7");
    expect(after("release", "delivered")).toBe("D8");
    expect(after("defer", "failed")).toBe("D7");
    expect(after("defer", "retrying")).toBe("D6");
  });

  it("puts a decision whose answer is being sent, failed, or delivered but still open in D6, D7, D8", () => {
    const write = (taskId: string, state: string, settledAt: number | null = NOW - 5000) => ({
      kind: "answer",
      home: "main",
      task: taskId,
      topic: null,
      state,
      question_sha256: "sha",
      settledAt,
    });
    const ids = ["a", "b", "c", "d", "e", "f"];
    const { evaluation } = look(
      [home("main", { report: report({ holds: ids.map((id) => hold(id)) }) })],
      emptyLifecycle(),
      {
        context: {
          writes: [
            write("a", "retrying"),
            write("b", "unknown"),
            write("c", "delivered"),
            {
              ...write("d", "delivered"),
              question_sha256: "an older question",
            },
            // Delivered after the last good read began: that read may predate the answer.
            write("e", "delivered", NOW - 1000),
            write("f", "delivered", null),
          ],
          questions: new Map(ids.map((id) => [`main\t${id}`, "sha"])),
        },
      },
    );
    expect(ids.map((id) => stateOf(evaluation.cards, `hold\tmain\t${id}`))).toEqual([
      "D6",
      "D7",
      "D8",
      "D1",
      "D6",
      "D8",
    ]);
    const unread = look(
      [home("main", { report: report({ holds: [hold("c")] }) })],
      emptyLifecycle(),
      {
        context: {
          writes: [write("c", "delivered")],
          questions: new Map([["main\tc", "sha"]]),
          readFrom: new Map(),
        },
      },
    );
    expect(stateOf(unread.evaluation.cards, "hold\tmain\tc")).toBe("D6");
  });

  it("flags a decision with no topic (NT), but not one that asks whether to open a topic", () => {
    const asked = "2026-11-26T00:00:00Z Payroll questions";
    const { evaluation } = look([
      home("main", {
        report: report({
          holds: [hold("bare"), hold("asked"), hold("filed")],
          queued: [queued("asked-q", { topic_hint: null })],
          tasks: [task("asked-a", "working")],
          topics: { filed: "hi 2026-11-26T00:00:00Z" },
          topic_asks: { asked, "asked-q": asked, "asked-a": asked },
        }),
      }),
    ]);
    expect(stateOf(evaluation.cards, "hold\tmain\tbare\tNT")).toBe("NT");
    expect(stateOf(evaluation.cards, "hold\tmain\tasked\tNT")).toBeUndefined();
    expect(stateOf(evaluation.cards, "hold\tmain\tfiled\tNT")).toBeUndefined();
    expect(stateOf(evaluation.cards, "queued\tmain\tasked-q\tNT")).toBeUndefined();
    expect(stateOf(evaluation.cards, "agent\tmain\tasked-a\tNT")).toBeUndefined();
  });

  describe.each(["live", "deferred"])("of a %s decision with no topic", (hold_bucket) => {
    const ASK = { d: "2026-11-26T00:00:00Z Payroll" };
    const flagsOf = (cards: Card[]): string[] =>
      cards.filter((found) => found.state === "NT").map((found) => found.key);
    /** The board's looks at decision `d`, read from a report, when it is new, a day old and three. */
    function looks(extra: object) {
      const ledger = {
        status: "absent",
        to_offset: 0,
        to_prefix_sha256: "-",
        more: false,
        lines: [],
      };
      const sent = { schema: 1, ledger, holds: [{ id: "d", hold_bucket }], ...extra };
      const parsed = parseReport(JSON.stringify(sent));
      if (parsed.kind !== "ok") throw new Error(`report not read: ${parsed.kind}`);
      const homes = [home("main", { report: parsed.report })];
      const first = lookAt(homes, emptyLifecycle(), NOW);
      const day = lookAt(homes, first.store, NOW + DAY);
      const raised = lookAt(homes, day.store, NOW + 3 * DAY);
      return {
        cards: first.evaluation.cards,
        hold: first.view.holds[0],
        nudge: day.evaluation.nudge?.text ?? "",
        members: raised.view.stalls.flatMap((stall) => stall.members.map((member) => member.key)),
      };
    }

    it.each([
      ["alone", {}, "hold\tmain\td"],
      ["listed as a queued item too", { queued: [{ id: "d", captain: true }] }, "queued\tmain\td"],
      ["asked by a running agent", { tasks: [{ id: "d", state: "working" }] }, "agent\tmain\td"],
    ])("flags, reminds and raises its task once: %s", (_name, extra, key) => {
      const { cards, nudge, members } = looks(extra);
      expect(flagsOf(cards)).toEqual([`${key}\tNT`]);
      expect(nudge.split("main/d（")).toHaveLength(2);
      expect(members).toEqual([key]);
    });

    it("flags it beside another task with no topic", () => {
      const { cards } = looks({ queued: [{ id: "other" }] });
      expect(flagsOf(cards)).toEqual(["hold\tmain\td\tNT", "queued\tmain\tother\tNT"]);
    });

    it("flags it when only its queued item names a topic, in its body", () => {
      const { cards } = looks({ queued: [{ id: "d", captain: true, topic_hint: "hi" }] });
      expect(flagsOf(cards)).toEqual(["hold\tmain\td\tNT"]);
    });

    it("flags nothing when it asks whether to open a topic, and carries the question", () => {
      const asked = looks({ queued: [{ id: "d", captain: true }], topic_asks: ASK });
      expect(flagsOf(asked.cards)).toEqual([]);
      expect(asked.nudge).not.toContain("main/d");
      expect(asked.members).toEqual([]);
      expect(asked.hold?.topic_ask).toBe("Payroll");
      expect(asked.hold?.live).toBe(hold_bucket === "live");
    });

    it("flags nothing once its task is tagged", () => {
      const tagged = looks({ topics: { d: "hi 2026-11-26T00:00:00Z" }, topic_asks: ASK });
      expect(flagsOf(tagged.cards)).toEqual([]);
      expect(tagged.hold?.topic_ask).toBeUndefined();
    });

    it("flags it when its tag names a topic the board does not have, though it asked before", () => {
      const tagged = looks({ topics: { d: "nowhere 2026-11-26T00:00:00Z" }, topic_asks: ASK });
      expect(flagsOf(tagged.cards)).toEqual(["hold\tmain\td\tNT"]);
      expect(tagged.hold?.topic_ask).toBeUndefined();
    });
  });

  it("flags a decision with no topic beside the same task id queued in another home", () => {
    const homes = [
      home("main", { report: report({ holds: [hold("d")] }) }),
      home("far", { report: report({ queued: [queued("d", { topic_hint: null })] }) }),
    ];
    const { evaluation } = look(homes, emptyLifecycle(), {
      context: { fresh: new Set(["main", "far"]) },
    });
    expect(stateOf(evaluation.cards, "hold\tmain\td\tNT")).toBe("NT");
    expect(stateOf(evaluation.cards, "queued\tfar\td\tNT")).toBe("NT");
  });

  it("does not flag a decision of a home read too long ago", () => {
    const { evaluation } = look([
      home("main", { lastOkAt: NOW - DAY, report: report({ holds: [hold("bare")] }) }),
    ]);
    expect(stateOf(evaluation.cards, "hold\tmain\tbare\tNT")).toBeUndefined();
  });

  it("classifies queued items, and flags one with no topic", () => {
    const { evaluation } = look([
      home("main", {
        report: report({
          queued: [
            queued("ready"),
            queued("parked", { hold: "waiting for a vendor" }),
            queued("ask", { captain: true, hold: "pick" }),
            queued("later", { topic_hint: "lt" }),
            queued("archived", { topic_hint: "gone" }),
            queued("after", { blockers: ["ready"] }),
            queued("lost", { blockers: ["nowhere"] }),
            queued("loop-a", { blockers: ["loop-b"] }),
            queued("loop-b", { blockers: ["loop-a"] }),
            queued("loose", { topic_hint: null }),
          ],
        }),
      }),
    ]);
    const ids = ["ready", "parked", "ask", "later", "archived", "after", "lost", "loop-a", "loose"];
    expect(ids.map((id) => stateOf(evaluation.cards, `queued\tmain\t${id}`))).toEqual([
      "Q1",
      "Q5",
      "Q2",
      "Q3",
      "Q4",
      "Q7",
      "Q8",
      "Q8",
      "Q1",
    ]);
    expect(stateOf(evaluation.cards, "queued\tmain\tloose\tNT")).toBe("NT");
    expect(stateOf(evaluation.cards, "queued\tmain\tready\tNT")).toBeUndefined();
  });

  it("reads a queued item's date and turn: Q6 until a day past its date, Q1 when it starts by itself, Q9 when unreadable", () => {
    const { evaluation } = look([
      home("main", {
        report: report({
          queued: [
            queued("dated", { hold: "waiting for CI", hold_until: "2026-12-05" }),
            queued("just-past", { hold: "waiting for CI", hold_until: "2026-11-26T01:00:00Z" }),
            queued("long-past", { hold: "waiting for CI", hold_until: "2026-11-25" }),
            queued("past-free", { hold_until: "2026-11-25" }),
            queued("turn", { hold: "a free place", turn: true }),
            queued("bad", { hold: "x", unreadable: 'turn: "yes"' }),
            queued("bad-ask", { captain: true, hold: "pick", unreadable: 'hold_until: "soon"' }),
            queued("dated-later", { topic_hint: "lt", hold_until: "2026-12-05" }),
          ],
        }),
      }),
    ]);
    const ids = ["dated", "just-past", "long-past", "past-free", "turn", "bad", "bad-ask"];
    expect(ids.map((id) => stateOf(evaluation.cards, `queued\tmain\t${id}`))).toEqual([
      "Q6",
      "Q6",
      "Q5",
      "Q1",
      "Q1",
      "Q9",
      "Q9",
    ]);
    expect(stateOf(evaluation.cards, "queued\tmain\tdated-later")).toBe("Q3");
    // A day past the date to the millisecond, the date no longer explains the wait.
    const edge = look([
      home("main", {
        report: report({
          queued: [
            queued("a-day-on", { hold: "x", hold_until: ago(DAY) }),
            queued("just-before", { hold: "x", hold_until: ago(DAY - 1) }),
          ],
        }),
      }),
    ]);
    expect(stateOf(edge.evaluation.cards, "queued\tmain\ta-day-on")).toBe("Q5");
    expect(stateOf(edge.evaluation.cards, "queued\tmain\tjust-before")).toBe("Q6");
    expect(isTimed("Q6")).toBe(false);
    expect(isTimed("Q9")).toBe(true);
    expect(evaluation.memory.clocks["queued\tmain\tdated"]).toBeUndefined();
  });

  it("classifies agents, and a stale home's as waiting for a read", () => {
    const tasks = [
      task("w", "working"),
      task("p", "parked"),
      task("u", "working", { unstarted: true }),
      task("b", "failed"),
      task("d", "done"),
      task("x", "weird"),
      task("ask", "working"),
    ];
    const topicsOf = Object.fromEntries(
      tasks.map((entry) => [entry.id, "hi 2026-11-01T00:00:00Z"]),
    );
    const fresh = look([
      home("main", { report: report({ tasks, topics: topicsOf, holds: [hold("ask")] }) }),
    ]).evaluation.cards;
    expect(tasks.map((entry) => stateOf(fresh, `agent\tmain\t${entry.id}`))).toEqual([
      "A1",
      "A2",
      "A3",
      "A4",
      "A5",
      "A6",
      "A7",
    ]);
    const stale = look([
      home("main", { lastOkAt: NOW - 200_000, report: report({ tasks: [task("w", "working")] }) }),
    ]).evaluation.cards;
    expect(stateOf(stale, "agent\tmain\tw")).toBe("A8");
    expect(stateOf(stale, "agent\tmain\tw\tNT")).toBeUndefined();
  });

  it("classifies topics: work, none, 暫緩, kept, and unclear when a home with its work cannot be read", () => {
    const store = emptyLifecycle();
    const busy = look([home("main", { report: report({ queued: [queued("q")] }) })], store);
    expect(stateOf(busy.evaluation.cards, "topic\thi")).toBe("T1");
    expect(stateOf(busy.evaluation.cards, "topic\tidle")).toBe("T2");
    expect(stateOf(busy.evaluation.cards, "topic\tlt")).toBe("T6");
    expect(busy.evaluation.memory.homes).toEqual({ hi: ["main"] });
    const kept = { ...store, kept: { idle: ago(-DAY) } };
    expect(stateOf(look([home("main")], kept).evaluation.cards, "topic\tidle")).toBe("T4");
    const dropped = { ...store, homes: { hi: ["sm1"] } };
    const unclear = look([home("main"), home("sm1", { report: null })], dropped, {
      context: { present: new Set(["main", "sm1"]) },
    });
    expect(stateOf(unclear.evaluation.cards, "topic\thi")).toBe("T5");
    expect(unclear.evaluation.memory.homes).toEqual({ hi: ["sm1"] });
  });

  it("classifies hands-on items, keeping an unknown state as its own", () => {
    const todos: TodoStore = {
      ...emptyTodos(),
      items: {
        open: item("open"),
        rejected: item("rejected"),
        claimed: item("claimed"),
        obsolete: item("obsolete"),
        odd: { ...item("unknown"), unknown_state: "parked" },
      },
    };
    const { evaluation, view } = look([home("main")], emptyLifecycle(), { todos });
    // Only an item in a state the board does not know carries the word it was read with.
    expect(view.todos.find((todo) => todo.task === "odd")?.unknown_state).toBe("parked");
    expect(view.todos.find((todo) => todo.task === "open")).not.toHaveProperty("unknown_state");
    expect(
      ["open", "rejected", "claimed", "obsolete", "odd"].map((id) =>
        stateOf(evaluation.cards, `todo\t${id}`),
      ),
    ).toEqual(["O1", "O2", "O3", "O4", "O6"]);
  });
});

describe("visibleWait", () => {
  it("follows blockers to a running agent, and refuses a loop or an id the board cannot see", () => {
    const { view } = look([
      home("main", {
        report: report({
          tasks: [task("run", "working")],
          queued: [
            queued("a", { blockers: ["b"] }),
            queued("b", { blockers: ["run"] }),
            queued("c", { blockers: ["c"] }),
          ],
        }),
      }),
    ]);
    expect(visibleWait(view, "main", ["a"])).toBe(true);
    expect(visibleWait(view, "main", ["c"], new Set(["c"]))).toBe(false);
    expect(visibleWait(view, "main", ["ghost"])).toBe(false);
    expect(visibleWait(view, "sm1", ["b"])).toBe(false);
  });
});

describe("clocks", () => {
  const card = (key: string, state: CardState, sig = ""): Card => ({
    key,
    kind: "queued",
    state,
    topic: "hi",
    home: key.split("\t")[1] ?? null,
    label: key,
    sig,
  });
  const where = { fresh: new Set(["main"]), present: new Set(["main", "sm1"]), nowMs: NOW };

  it("keeps a clock while the state and sig stay, and starts one again when either changes", () => {
    const previous = {
      a: { state: "Q5" as const, since: ago(DAY), sig: "" },
      b: { state: "Q5" as const, since: ago(DAY), sig: "" },
    };
    const next = nextClocks(previous, [card("a", "Q5"), card("b", "Q1")], where);
    expect(next["a"]?.since).toBe(ago(DAY));
    expect(next["b"]).toEqual({ state: "Q1", since: ago(0), sig: "" });
    const moved = nextClocks(previous, [card("a", "Q5", "changed")], where);
    expect(moved["a"]?.since).toBe(ago(0));
  });

  it("stops a clock only once a good read says its card is gone, never for a home not read well", () => {
    const previous = {
      "queued\tmain\tgone": { state: "Q5" as const, since: ago(DAY), sig: "" },
      "queued\tsm1\tunseen": { state: "Q5" as const, since: ago(DAY), sig: "" },
      "queued\tsm9\tretired": { state: "Q5" as const, since: ago(DAY), sig: "" },
      "todo\tclosed": { state: "O3" as const, since: ago(DAY), sig: "" },
    };
    expect(Object.keys(nextClocks(previous, [], where))).toEqual(["queued\tsm1\tunseen"]);
  });

  it("does not count a state with no deadline", () => {
    expect(nextClocks({}, [card("a", "Q2"), card("b", "Q7")], where)).toEqual({});
  });
});

describe("escalation", () => {
  it("does nothing before the deadline, and nothing at go-live: every clock starts then", () => {
    const first = look([
      home("main", { report: report({ queued: [queued("parked", { hold: "x" })] }) }),
    ]);
    expect(first.evaluation.records).toEqual([]);
    expect(first.evaluation.memory.clocks["queued\tmain\tparked"]?.since).toBe(ago(0));
    expect(first.evaluation.memory.clocks["topic\tidle"]?.since).toBe(ago(0));
    expect(first.view.stalls).toEqual([]);
    expect(first.view.idle).toEqual([]);
    expect(first.evaluation.nudge).toBeNull();
  });

  it("puts overdue work under its topic's 沒人接 card, once, with every overdue reason on one line", () => {
    const store = seen([
      ["queued\tmain\tparked", "Q5", 3 * DAY],
      ["queued\tmain\tloose", "Q1", 3 * DAY],
      ["queued\tmain\tloose\tNT", "NT", 3 * DAY],
      ["topic\thi", "T2", DAY],
    ]);
    const homes = [
      home("main", {
        report: report({
          queued: [queued("parked", { hold: "x" }), queued("loose", { topic_hint: null })],
        }),
      }),
    ];
    const { evaluation, view } = look(homes, store);
    expect(
      view.stalls.map((stall) => [
        stall.key,
        stall.state,
        stall.members.map((m) => `${m.label}:${m.states.join("+")}`),
      ]),
    ).toEqual([
      ["hi", "N2", ["main/parked:Q5"]],
      ["-", "N2", ["main/loose:NT"]],
    ]);
    expect(evaluation.records.map((record) => [record.kind, record.topic, record.outcome])).toEqual(
      [
        ["stall.raised", "hi", "stall"],
        ["stall.raised", null, "stall"],
      ],
    );
    const again = look(homes, { ...store, ...evaluation.memory });
    expect(again.evaluation.records).toEqual([]);
  });

  it("does not escalate a stale home's card, but keeps one it already put in front", () => {
    const store = seen([["queued\tmain\tparked", "Q5", 3 * DAY]]);
    const stale = [
      home("main", {
        lastOkAt: NOW - 200_000,
        report: report({ queued: [queued("parked", { hold: "x" })] }),
      }),
    ];
    const quiet = look(stale, store, { context: { fresh: new Set() } });
    expect(quiet.view.stalls).toEqual([]);
    const raised = {
      ...store,
      stalls: { hi: { since: ago(DAY), members: ["queued\tmain\tparked"] } },
    };
    const kept = look(stale, raised, { context: { fresh: new Set() } });
    expect(kept.view.stalls.map((stall) => stall.key)).toEqual(["hi"]);
    expect(kept.evaluation.records).toEqual([]);
    // A home that cannot report at all still names the member from what the board kept.
    const dropped = look([home("main", { report: null })], raised, {
      context: { fresh: new Set() },
    });
    expect(
      dropped.view.stalls[0]?.members.map((member) => `${member.label}:${member.states}`),
    ).toEqual(["main/parked:Q5"]);
  });

  it("settles a 沒人接 card once its members leave the overdue state", () => {
    const store = {
      ...emptyLifecycle(),
      stalls: { hi: { since: ago(DAY), members: ["queued\tmain\tparked"] } },
    };
    const { evaluation, view } = look([home("main")], store);
    expect(view.stalls).toEqual([]);
    expect(evaluation.records.map((record) => [record.kind, record.topic])).toEqual([
      ["stall.settled", "hi"],
    ]);
  });

  it("raises 沒人處理的議題 for a topic with no work past its deadline, and never a close proposal", () => {
    const store = seen([["topic\tidle", "T2", 3 * DAY]]);
    const { evaluation, view } = look(
      [home("main", { report: report({ queued: [queued("q")] }) })],
      store,
    );
    expect(view.idle).toEqual([
      { topic: "idle", since: ago(0), text: "這個議題 3 天沒有任何工作，plain 也沒處理" },
    ]);
    expect(view.topics["idle"]?.close_reason).toBeNull();
    expect(evaluation.records.map((record) => [record.kind, record.topic, record.outcome])).toEqual(
      [["stall.raised", "idle", "idle"]],
    );
    const settled = look(
      [home("main", { report: report({ queued: [queued("q", { topic_hint: "idle" })] }) })],
      {
        ...store,
        ...evaluation.memory,
      },
    );
    expect(settled.view.idle).toEqual([]);
    expect(settled.evaluation.records.map((record) => record.kind)).toEqual(["stall.settled"]);
  });

  it("puts a decision waiting on work it cannot see into the queue once overdue", () => {
    const blocked = hold("lost", { hold_bucket: "blocked", unresolved_blocker_ids: ["nowhere"] });
    const store = seen([["hold\tmain\tlost", "D5", 3 * DAY]]);
    const { view } = look([home("main", { report: report({ holds: [blocked] }) })], store);
    expect(view.holds[0]).toMatchObject({
      live: true,
      deferred_reason: null,
      note: "它等的 nowhere 看板找不到",
    });
    expect(view.turns.map((turn) => turn.key)).toEqual(["main\tlost"]);
  });

  it("puts a claim never checked under its topic's 沒人接 card, never closing it (decision 5)", () => {
    const todos: TodoStore = { ...emptyTodos(), items: { vpn: item("claimed") } };
    const store = seen([["todo\tvpn", "O3", 3 * DAY]]);
    const { evaluation, view } = look([home("main")], store, { todos });
    expect(
      view.stalls.map((stall) => [
        stall.key,
        stall.members.map((member) => `${member.id}:${member.states}`),
      ]),
    ).toEqual([["hi", ["vpn:O3"]]]);
    expect(view.todos[0]?.state).toBe("claimed");
    expect(evaluation.records.map((record) => record.kind)).toEqual(["stall.raised"]);
  });
});

describe("reminders", () => {
  const homes = [
    home("main", {
      report: report({
        queued: [
          queued("parked", { hold: "x" }),
          queued("young", { hold: "x" }),
          queued("loose", { topic_hint: null }),
        ],
      }),
    }),
  ];
  const store = (): LifecycleStore =>
    seen([
      ["topic\tidle", "T2", DAY],
      ["queued\tmain\tparked", "Q5", DAY],
      ["queued\tmain\tyoung", "Q5", DAY / 2],
      ["queued\tmain\tloose", "Q1", DAY],
      ["queued\tmain\tloose\tNT", "NT", DAY],
    ]);

  it("reminds of a topic with no work after 60 minutes on a board with no stored T2 setting", () => {
    const empty = [home("main", { report: report() })];
    const idleText = "議題「Idle」（id idle）沒有任何開著的工作";
    const before = look(empty, seen([["topic\tidle", "T2", 60 * MINUTE - 1]]));
    expect(before.evaluation.nudge?.text ?? "").not.toContain(idleText);
    const after = look(empty, seen([["topic\tidle", "T2", 60 * MINUTE]]));
    expect(after.evaluation.nudge?.text).toContain(idleText);
  });

  it("reminds the aggregator once of every card past its reminder deadline, in one notice", () => {
    const { evaluation } = look(homes, store());
    expect(evaluation.nudge?.text).toBe(
      "看板提醒：這些卡沒有人接手，期限到了就交給使用者決定：" +
        "議題「Idle」（id idle）沒有任何開著的工作，滿 3 天成為「沒人處理的議題」交給使用者；" +
        "議題「High」（id hi）的 main/parked（停著、沒有日期也沒有等的項目，滿 3 天交給使用者）；" +
        "沒有議題的 main/loose（沒有議題的待決事項、排隊項目與 agent，滿 3 天交給使用者）。",
    );
    expect(evaluation.nudge?.id).toMatch(/^w-n-[0-9a-f]{16}$/);
    const reminded = Object.entries(evaluation.memory.clocks)
      .filter(([, clock]) => clock.reminded === true)
      .map(([key]) => key);
    expect(reminded.toSorted()).toEqual([
      "queued\tmain\tloose\tNT",
      "queued\tmain\tparked",
      "topic\tidle",
    ]);
    expect(evaluation.records).toEqual([]);
    const again = look(homes, { ...store(), ...evaluation.memory });
    expect(again.evaluation.nudge).toBeNull();
    expect(again.evaluation.memory).toEqual(evaluation.memory);
  });

  it("gives the same reminder the same id, and another run of a card another", () => {
    const first = look(homes, store()).evaluation.nudge;
    expect(look(homes, store()).evaluation.nudge?.id).toBe(first?.id);
    const later = store();
    later.clocks["queued\tmain\tparked"] = { state: "Q5", since: ago(DAY + MINUTE), sig: "" };
    expect(look(homes, later).evaluation.nudge?.id).not.toBe(first?.id);
  });

  it("reminds again once a card leaves its state and comes back to one past the reminder", () => {
    const reminded = store();
    reminded.clocks["queued\tmain\tparked"] = {
      state: "Q8",
      since: ago(2 * DAY),
      sig: "",
      reminded: true,
    };
    const { evaluation } = look(homes, reminded);
    expect(evaluation.memory.clocks["queued\tmain\tparked"]).toEqual({
      state: "Q5",
      since: ago(0),
      sig: "",
      left: { Q8: ago(0) },
    });
  });

  it("does not remind of a card whose home was not read well, nor of one already overdue", () => {
    const quiet = look(homes, store(), { context: { fresh: new Set() } });
    expect(quiet.evaluation.nudge).toBeNull();
    const late = seen([["queued\tmain\tparked", "Q5", 3 * DAY]]);
    const { evaluation, view } = look(homes, late);
    expect(view.stalls.map((stall) => stall.key)).toEqual(["hi"]);
    expect(evaluation.nudge?.text ?? "").not.toContain("main/parked");
    expect(evaluation.memory.clocks["queued\tmain\tparked"]?.reminded).toBeUndefined();
  });

  it("reminds at once of a card the board cannot read, of an agent 10 minutes later, and of a schedule nobody takes by occurrences", () => {
    const unreadable = [
      home("main", {
        report: report({
          holds: [hold("weird", { hold_bucket: "unknown", unreadable: '"snoozed"' })],
          queued: [queued("blurred", { unreadable: "turn: 3" })],
          tasks: [task("odd", "napping")],
          topics: { odd: "hi 2026-01-01T00:00:00Z", weird: "hi 2026-01-01T00:00:00Z" },
        }),
      }),
    ];
    const first = lookAt(unreadable, emptyLifecycle(), NOW);
    expect(first.evaluation.nudge?.text).toBe(
      "看板提醒：這些卡沒有人接手，期限到了就交給使用者決定：" +
        "議題「High」（id hi）的 main/weird（讀不懂的待決事項，滿 1 天交給使用者）；" +
        "議題「High」（id hi）的 main/blurred（讀不懂的排隊項目，滿 1 天交給使用者）。",
    );
    const later = lookAt(unreadable, first.store, NOW + 11 * MINUTE);
    expect(later.evaluation.nudge?.text).toBe(
      "看板提醒：這些卡沒有人接手，期限到了就交給使用者決定：" +
        "議題「High」（id hi）的 main/odd（狀態讀不懂的 agent，滿 1 天交給使用者）。",
    );
    const schedule = look([home("main")], emptyLifecycle(), {
      context: {
        schedules: [
          {
            id: "sync",
            topic: "hi",
            title: "Sync",
            state: "on",
            pausedByAggregator: false,
            waitsEnable: false,
            unanswered: 3,
            open: false,
          },
        ],
      },
    });
    expect(schedule.evaluation.nudge?.text).toContain(
      "議題「High」（id hi）的 排程 sync（沒有人接的排程，連續第 5 場沒有人接就交給使用者）",
    );
  });
});

describe("an agent read that comes and goes", () => {
  const topicOf = { w: "hi 2026-01-01T00:00:00Z" };
  const read = (state: string, detail = ""): HomeSnapshot[] => [
    home("main", {
      report: report({ tasks: [task("w", state, { detail })], topics: topicOf }),
    }),
  ];

  /** Past A6's reminder deadline, so the second unreadable read in a row confirms the first. */
  const STEP = 11 * MINUTE;

  /** Looks STEP apart, each from the memory the one before saved; the reminders of w they handed over. */
  function looks(reads: HomeSnapshot[][], from = emptyLifecycle(), startMs = NOW) {
    let store = from;
    const nudges: string[] = [];
    reads.forEach((homes, index) => {
      const next = lookAt(homes, store, startMs + index * STEP);
      const text = next.evaluation.nudge?.text;
      if (text?.includes("main/w") === true) nudges.push(text);
      store = next.store;
    });
    return { nudges, store };
  }

  const paused = read("paused");
  const unknown = read("unknown");

  it("reminds once of one stuck run whose state flaps between paused and unreadable", () => {
    const flap = [paused, unknown, unknown, unknown, paused, unknown, paused, unknown, unknown];
    const { nudges } = looks([...flap, ...flap, ...flap]);
    expect(nudges).toEqual([
      "看板提醒：這些卡沒有人接手，期限到了就交給使用者決定：" +
        "議題「High」（id hi）的 main/w（狀態讀不懂的 agent，滿 1 天交給使用者）。",
    ]);
  });

  it("reminds again of a late state whose sig changes without leaving it, as before", () => {
    const store = emptyLifecycle();
    store.clocks["agent\tmain\tw"] = {
      state: "A4",
      since: ago(61 * MINUTE),
      sig: JSON.stringify(["blocked", "a", null]),
      reminded: true,
    };
    const moved = looks([read("blocked", "b")], store);
    expect(moved.nudges).toEqual([]);
    expect(looks([read("blocked", "b")], moved.store, NOW + 60 * MINUTE).nudges).toHaveLength(1);
  });

  it("reminds once when what the unreadable read says changes from read to read", () => {
    const { nudges } = looks([
      read("unknown", "a"),
      read("unknown", "b"),
      paused,
      read("unknown", "c"),
      read("unknown", "d"),
      paused,
    ]);
    expect(nudges).toHaveLength(1);
  });

  it("reminds once of a late state that stays, and not again from the memory it saved", () => {
    const first = looks([unknown, unknown, unknown, unknown]);
    expect(first.nudges).toHaveLength(1);
    expect(first.store.clocks["agent\tmain\tw"]?.reminded).toBe(true);
    const restarted = looks([unknown, unknown], first.store, NOW + 4 * STEP);
    expect(restarted.nudges).toEqual([]);
  });

  it("reminds again of a state the card comes back to two hours or more after it left it", () => {
    const left = looks([unknown, unknown, paused]).store;
    const leftAt = NOW + 2 * STEP;
    expect(left.clocks["agent\tmain\tw"]?.left).toEqual({ A6: new Date(leftAt).toISOString() });
    // Back STEP before the reminder comes due, which is what the two hours count to.
    const backAt = leftAt + 2 * 60 * MINUTE - STEP;
    expect(looks([unknown, unknown], left, backAt - 1).nudges).toEqual([]);
    expect(looks([unknown, unknown], left, backAt).nudges).toHaveLength(1);
  });

  it("counts the two hours to when the reminder comes due, not to when the card came back", () => {
    const blockedSince = (leftMs: number): LifecycleStore => {
      const store = emptyLifecycle();
      store.clocks["agent\tmain\tw"] = {
        state: "A4",
        since: ago(61 * MINUTE),
        sig: JSON.stringify(["blocked", "", null]),
        left: { A4: ago(leftMs) },
      };
      return store;
    };
    const blocked = [read("blocked")];
    expect(looks(blocked, blockedSince(2 * 60 * MINUTE - 1)).nudges).toEqual([]);
    expect(looks(blocked, blockedSince(2 * 60 * MINUTE)).nudges).toHaveLength(1);
  });

  it("still reminds of another late state, and forgets a state left two hours ago", () => {
    const left = looks([unknown, unknown, paused]).store;
    const leftAt = NOW + 2 * STEP;
    const blocked = looks([read("blocked"), read("blocked")], left, leftAt + 2 * 60 * MINUTE);
    expect(blocked.store.clocks["agent\tmain\tw"]?.left).toBeUndefined();
    const soon = looks([read("blocked")], left, leftAt + 60 * MINUTE);
    const late = looks([read("blocked")], soon.store, leftAt + 120 * MINUTE);
    expect(late.nudges).toEqual([
      "看板提醒：這些卡沒有人接手，期限到了就交給使用者決定：" +
        "議題「High」（id hi）的 main/w（卡住的 agent，滿 1 天交給使用者）。",
    ]);
  });
});

describe("the reminder of an agent whose state cannot be read", () => {
  /** One look, `at` minutes in, whose last good read of main began `from` minutes in. */
  interface Step {
    at: number;
    from: number;
    tasks: ReportTask[];
    events?: JournalEvent[];
  }

  const lost = (detail = ""): ReportTask[] => [task("w", "unknown", { detail })];
  const REMINDER =
    "看板提醒：這些卡沒有人接手，期限到了就交給使用者決定：" +
    "議題「High」（id hi）的 main/w（狀態讀不懂的 agent，滿 1 天交給使用者）。";

  /** The steps from one board memory; each look's minute, w's state then, and any reminder of w. */
  function over(steps: Step[], remind?: number) {
    let store = emptyLifecycle();
    if (remind !== undefined) store.settings.A6 = { remind, raise: 1440 };
    const states: (CardState | undefined)[] = [];
    const reminders: { at: number; text: string }[] = [];
    const stalled: number[] = [];
    for (const { at, from, tasks, events } of steps) {
      const topicOf = { w: "hi 2026-01-01T00:00:00Z" };
      const nowMs = NOW + at * MINUTE;
      const startedMs = NOW + from * MINUTE;
      const { evaluation, view } = evaluateBoard({
        topics: topics(),
        todos: emptyTodos(),
        homes: [
          home("main", {
            report: report({ tasks, topics: topicOf }),
            lastOkAt: startedMs,
            staleAfterMs: 30 * MINUTE,
          }),
        ],
        events: events ?? [],
        summaries: [],
        nowMs,
        staleMs: 180_000,
        label: "plain",
        lifecycle: context(store, { nowMs, readFrom: new Map([["main", startedMs]]) }),
      });
      states.push(stateOf(evaluation.cards, "agent\tmain\tw"));
      const text = evaluation.nudge?.text;
      if (text?.includes("main/w") === true) reminders.push({ at, text });
      if (view.stalls.some((stall) => stall.members.some((member) => member.id === "w")))
        stalled.push(at);
      store = { ...store, ...evaluation.memory };
    }
    return { states, reminders, stalled };
  }

  it("does not remind of one unreadable read once the next read no longer has the agent", () => {
    const { states, reminders } = over([
      { at: 0, from: 0, tasks: lost() },
      { at: 5, from: 0, tasks: lost() },
      { at: 10, from: 0, tasks: lost() },
      { at: 15, from: 15, tasks: [] },
      { at: 30, from: 30, tasks: [] },
    ]);
    expect(states).toEqual(["A6", "A6", "A6", undefined, undefined]);
    expect(reminders).toEqual([]);
  });

  it("reminds once of a lost agent, at the first read after the 10 minutes", () => {
    const { states, reminders } = over([
      { at: 0, from: 0, tasks: lost() },
      { at: 10, from: 0, tasks: lost() },
      { at: 15, from: 15, tasks: lost() },
      { at: 30, from: 30, tasks: lost() },
    ]);
    expect(states).toEqual(["A6", "A6", "A6", "A6"]);
    expect(reminders).toEqual([{ at: 15, text: REMINDER }]);
  });

  it("reminds once of a lost agent whose detail changes every 4 minutes", () => {
    const steps = [0, 4, 8, 12, 16, 20, 24].map((at) => ({
      at,
      from: at,
      tasks: lost(`seen ${at}`),
    }));
    expect(over(steps).reminders).toEqual([{ at: 12, text: REMINDER }]);
  });

  it("does not count a read that began before the limit, whenever it arrives", () => {
    const justBefore = 10 - 1 / 60_000;
    const { reminders } = over([
      { at: 0, from: 0, tasks: lost() },
      { at: 12, from: justBefore, tasks: lost() },
      { at: 13, from: 10, tasks: lost() },
    ]);
    expect(reminders).toEqual([{ at: 13, text: REMINDER }]);
  });

  it("does not count a failed read, which leaves the last good read as it was", () => {
    const { states, reminders } = over([
      { at: 0, from: 0, tasks: lost() },
      { at: 15, from: 0, tasks: lost() },
      { at: 25, from: 0, tasks: lost() },
      { at: 30, from: 30, tasks: lost() },
    ]);
    expect(states).toEqual(["A6", "A6", "A6", "A6"]);
    expect(reminders).toEqual([{ at: 30, text: REMINDER }]);
  });

  it("does not remind while the board has no good read of the home to go by", () => {
    const store = emptyLifecycle();
    store.clocks["agent\tmain\tw"] = {
      state: "A6",
      since: ago(20 * MINUTE),
      sig: JSON.stringify(["unknown", "", null]),
    };
    const homes = [
      home("main", {
        report: report({ tasks: lost(), topics: { w: "hi 2026-01-01T00:00:00Z" } }),
      }),
    ];
    const unread = look(homes, store, { context: { readFrom: new Map() } });
    expect(unread.evaluation.nudge).toBeNull();
    expect(look(homes, store).evaluation.nudge?.text).toBe(REMINDER);
  });

  it("still gives the card to the captain after 1 day, whatever its detail says", () => {
    const steps = [0, 15, 700, 1439, 1440].map((at) => ({
      at,
      from: at,
      tasks: lost(`seen ${at}`),
    }));
    const { reminders, stalled } = over(steps);
    expect(reminders.map(({ at }) => at)).toEqual([15]);
    expect(stalled).toEqual([1440]);
  });

  it("waits for a second good read, and no longer, when its reminder is set to 0", () => {
    const { reminders } = over(
      [
        { at: 0.1, from: 0, tasks: lost() },
        { at: 5, from: 0, tasks: lost() },
        { at: 5.1, from: 5, tasks: lost() },
        { at: 6, from: 6, tasks: lost() },
      ],
      0,
    );
    expect(reminders).toEqual([{ at: 5.1, text: REMINDER }]);
  });

  it("starts over when the ledger has something new about the agent", () => {
    const event: JournalEvent = {
      src: "ledger",
      home: "main",
      ts: NOW / 1000 + 480,
      event: "task.dispatched",
      task: "w",
      fields: { kind: "ship" },
    };
    const { states, reminders } = over([
      { at: 0, from: 0, tasks: lost() },
      { at: 9, from: 9, tasks: lost(), events: [event] },
      { at: 12, from: 12, tasks: lost(), events: [event] },
      { at: 19, from: 19, tasks: lost(), events: [event] },
    ]);
    expect(states).toEqual(["A6", "A6", "A6", "A6"]);
    expect(reminders).toEqual([{ at: 19, text: REMINDER }]);
  });
});

describe("an agent whose task has a decision not live yet", () => {
  const topicOf = { d: "hi 2026-01-01T00:00:00Z", other: "hi 2026-01-01T00:00:00Z" };
  const notLive: [string, Partial<ReportHold>][] = [
    ["dated, not due", { hold_bucket: "dated", hold_until: "2026-12-30" }],
    ["dated, no date", { hold_bucket: "dated", unreadable: "沒有 hold_until" }],
    ["blocked on visible work", { hold_bucket: "blocked", unresolved_blocker_ids: ["other"] }],
    ["blocked on unseen work", { hold_bucket: "blocked", unresolved_blocker_ids: ["ghost"] }],
    ["unreadable bucket", { hold_bucket: "unknown", unreadable: '"snoozed"' }],
    ["deferred, no date", { hold_bucket: "deferred" }],
  ];
  const done = (holds: ReportHold[]): HomeSnapshot[] => [
    home("main", {
      report: report({
        tasks: [task("d", "done"), task("other", "working")],
        topics: topicOf,
        holds,
      }),
    }),
  ];

  it.each(notLive)("waits on it (A10), not done unclaimed (A5), unreminded: %s", (_name, extra) => {
    const homes = done([hold("d", extra)]);
    const first = lookAt(homes, emptyLifecycle(), NOW - DAY);
    const { evaluation } = lookAt(homes, first.store, NOW);
    expect(stateOf(evaluation.cards, "agent\tmain\td")).toBe("A10");
    expect(evaluation.nudge?.text ?? "").not.toContain("做完還沒收的 agent");
    expect(evaluation.memory.clocks["agent\tmain\td"]).toBeUndefined();
    expect(isTimed("A10")).toBe(false);
    expect(LIFECYCLE.A10.owner).toBe("time");
  });

  it("waits on it whatever the agent reports, so a parked one is not reminded either", () => {
    const homes = [
      home("main", {
        report: report({
          tasks: [task("d", "parked"), task("u", "working", { unstarted: true })],
          topics: { ...topicOf, u: "hi 2026-01-01T00:00:00Z" },
          holds: [
            hold("d", { hold_bucket: "dated", hold_until: "2026-12-30" }),
            hold("u", { hold_bucket: "dated", hold_until: "2026-12-30" }),
          ],
        }),
      }),
    ];
    const first = lookAt(homes, emptyLifecycle(), NOW - DAY);
    const { evaluation } = lookAt(homes, first.store, NOW);
    expect(stateOf(evaluation.cards, "agent\tmain\td")).toBe("A10");
    expect(stateOf(evaluation.cards, "agent\tmain\tu")).toBe("A10");
    expect(evaluation.nudge?.text ?? "").not.toMatch(/停著的 agent|還沒開始的 agent/);
  });

  it("stays A10 when its decision, waiting on unseen work, goes to the queue overdue (D5)", () => {
    const homes = done([hold("d", { hold_bucket: "blocked", unresolved_blocker_ids: ["ghost"] })]);
    const first = lookAt(homes, emptyLifecycle(), NOW - 3 * DAY);
    const { evaluation, view } = lookAt(homes, first.store, NOW);
    expect(view.holds.find((entry) => entry.task === "d")?.live).toBe(true);
    expect(stateOf(evaluation.cards, "agent\tmain\td")).toBe("A10");
  });

  /** The holds a home's report gives the board after reading them, as `hold_until` was sent. */
  function readHolds(sent: Record<string, unknown>[]): ReportHold[] {
    const ledger = {
      status: "absent",
      to_offset: 0,
      to_prefix_sha256: "-",
      more: false,
      lines: [],
    };
    const parsed = parseReport(JSON.stringify({ schema: 1, ledger, holds: sent }));
    if (parsed.kind !== "ok") throw new Error(`report not read: ${parsed.kind}`);
    return parsed.report.holds;
  }

  it.each([
    ["missing", {}, "沒有 hold_until"],
    ["null", { hold_until: null }, "沒有 hold_until"],
    ["a month that is not one", { hold_until: "2026-13-01" }, 'hold_until: "2026-13-01"'],
    ["words", { hold_until: "someday" }, 'hold_until: "someday"'],
  ])(
    "puts a dated decision whose date it cannot read (%s) in D9, reminded",
    (_name, until, shown) => {
      const holds = readHolds([{ id: "d", hold_bucket: "dated", ...until }]);
      const { evaluation, view } = look(done(holds));
      expect(stateOf(evaluation.cards, "hold\tmain\td")).toBe("D9");
      expect(LIFECYCLE.D9).toEqual({ owner: "aggregator", deadline: "D9" });
      expect(evaluation.memory.clocks["hold\tmain\td"]?.state).toBe("D9");
      expect(evaluation.nudge?.text).toContain("main/d（讀不懂的待決事項，滿 1 天交給使用者）");
      expect(view.holds[0]?.deferred_reason).toBe(`讀不懂的日期：${shown}`);
      expect(stateOf(evaluation.cards, "agent\tmain\td")).toBe("A10");
    },
  );

  it("keeps a deferred decision with no date in D11: the captain's, never timed or reminded", () => {
    const holds = readHolds([{ id: "d", hold_bucket: "deferred" }]);
    const first = lookAt(done(holds), emptyLifecycle(), NOW);
    const later = lookAt(done(holds), first.store, NOW + 400 * DAY);
    expect(stateOf(later.evaluation.cards, "hold\tmain\td")).toBe("D11");
    expect(LIFECYCLE.D11).toEqual({ owner: "captain", deadline: null });
    expect(later.evaluation.memory.clocks["hold\tmain\td"]).toBeUndefined();
    expect(later.evaluation.nudge).toBeNull();
    expect(later.view.holds[0]?.live).toBe(false);
  });

  it("keeps a decision with a real date in D3 until the date, then live, its agent A7", () => {
    const holds = readHolds([{ id: "d", hold_bucket: "dated", hold_until: "2026-11-28" }]);
    const before = lookAt(done(holds), emptyLifecycle(), NOW);
    expect(stateOf(before.evaluation.cards, "hold\tmain\td")).toBe("D3");
    expect(stateOf(before.evaluation.cards, "agent\tmain\td")).toBe("A10");
    expect(before.evaluation.nudge).toBeNull();
    const due = lookAt(done(holds), before.store, Date.parse("2026-11-28T00:00:00Z"));
    expect(stateOf(due.evaluation.cards, "hold\tmain\td")).toBe("D1");
    expect(stateOf(due.evaluation.cards, "agent\tmain\td")).toBe("A7");
  });

  it("is still waiting on the captain (A7) when a decision of its task is live", () => {
    const cases: Partial<ReportHold>[] = [
      { hold_bucket: "live" },
      { hold_bucket: "aged" },
      { hold_bucket: "dated", hold_until: "2026-11-01" },
    ];
    for (const extra of cases) {
      const { evaluation } = look(done([hold("d", extra)]));
      expect(stateOf(evaluation.cards, "agent\tmain\td"), JSON.stringify(extra)).toBe("A7");
    }
  });

  it("takes the live decision over one not live yet, in either order", () => {
    const live = hold("d");
    const later = hold("d", { hold_bucket: "dated", hold_until: "2026-12-30" });
    for (const holds of [
      [live, later],
      [later, live],
    ]) {
      const { evaluation } = look(done(holds));
      expect(stateOf(evaluation.cards, "agent\tmain\td")).toBe("A7");
    }
  });

  it("is done unclaimed (A5) when the decision is another task's or another home's", () => {
    const later = { hold_bucket: "dated" as const, hold_until: "2026-12-30" };
    const { evaluation } = look(
      [
        ...done([hold("other", later)]),
        home("sm1", { report: report({ holds: [hold("d", later)], topics: topicOf }) }),
      ],
      emptyLifecycle(),
      { context: { fresh: new Set(["main", "sm1"]), present: new Set(["main", "sm1"]) } },
    );
    expect(stateOf(evaluation.cards, "agent\tmain\td")).toBe("A5");
    expect(stateOf(evaluation.cards, "agent\tmain\tother")).toBe("A10");
  });

  it("becomes done unclaimed (A5) once the decision closes, timed from then", () => {
    const waiting = done([hold("d", { hold_bucket: "dated", hold_until: "2026-12-30" })]);
    const first = lookAt(waiting, emptyLifecycle(), NOW - 2 * DAY);
    const closed = lookAt(done([]), first.store, NOW);
    expect(stateOf(closed.evaluation.cards, "agent\tmain\td")).toBe("A5");
    expect(closed.evaluation.memory.clocks["agent\tmain\td"]?.since).toBe(ago(0));
    expect(closed.evaluation.nudge?.text ?? "").not.toContain("做完還沒收的 agent");
    const almost = lookAt(done([]), closed.store, NOW + DAY - 1);
    expect(almost.evaluation.nudge?.text ?? "").not.toContain("做完還沒收的 agent");
    const due = lookAt(done([]), closed.store, NOW + DAY);
    expect(due.evaluation.nudge?.text).toContain("main/d（做完還沒收的 agent");
  });
});

describe("the one queue", () => {
  const store = (): LifecycleStore => {
    const base = seen([
      ["topic\tidle", "T2", 3 * DAY],
      ["queued\tmain\tparked", "Q5", 3 * DAY],
    ]);
    return base;
  };
  const homes = () => [
    home("main", {
      report: report({
        holds: [hold("ask")],
        queued: [queued("parked", { hold: "x" })],
        topics: { ask: "hi 2026-11-01T00:00:00Z" },
      }),
    }),
  ];

  it("puts every card in it, in order: decisions, close proposals, 沒人處理的議題, 沒人接", () => {
    const { view, evaluation } = look(homes(), store());
    expect(view.turns.map((turn) => `${turn.kind}:${turn.key}`)).toEqual([
      "hold:main\task",
      "idle:idle",
      "stall:hi",
    ]);
    // None of them waits behind another: the decision is the captain's now.
    expect(stateOf(evaluation.cards, "hold\tmain\task")).toBe("D1");
  });
});

describe("the hands-on transitions", () => {
  it("keeps a claim in O3, owned by the aggregator, however long it waits", () => {
    expect(todoState({ state: "claimed" })).toBe("O3");
    expect(todoState({ state: "unknown" })).toBe("O6");
  });

  it("refuses every operation from a state the table does not list, naming what may run", () => {
    const states: TodoCardState[] = ["O1", "O2", "O3", "O4", "O6"];
    for (const [op, from] of Object.entries(TODO_TRANSITIONS))
      for (const state of states) {
        const problem = todoTransitionProblem(op, "it", state);
        if (from.includes(state)) expect(problem, `${op} from ${state}`).toBeNull();
        else
          expect(problem, `${op} from ${state}`).toMatch(
            /^it 現在是「.+」，不能 .+；現在能做的：.*。$/,
          );
      }
    expect(todoTransitionProblem("todo-failed", "it", "O2")).toBe(
      "it 現在是「驗證沒過」，不能 todo-failed；現在能做的：todo-claim、todo-done、todo-obsolete、todo-drop。",
    );
    expect(todoTransitionProblem("rename", "it", "O1")).toBeNull();
  });
});

describe("the deadline settings", () => {
  it("reads a missing or invalid pair as its default", () => {
    const settings = parseSettings({
      T2: { remind: 5, raise: 9 },
      A3: { remind: 9, raise: 5 },
      S6: { remind: 1, raise: 11 },
    });
    expect(settings.T2).toEqual({ remind: 5, raise: 9 });
    expect(settings.A3).toEqual(DEFAULT_DEADLINES.A3);
    expect(settings.S6).toEqual(DEFAULT_DEADLINES.S6);
    expect(parseSettings("junk")).toEqual(defaultSettings());
  });

  it("takes a deadline at each end of what is allowed, and refuses one past it", () => {
    const current = defaultSettings();
    const longest = 90 * 1440;
    const accepted = [
      { A6: { remind: 0, raise: 1 } },
      { A6: { remind: 7, raise: 7 } },
      { A6: { remind: longest, raise: longest } },
      { S6: { remind: 1, raise: 10 } },
    ];
    for (const change of accepted) {
      expect(changeSettings(current, change).ok, JSON.stringify(change)).toBe(true);
      expect(parseSettings(change)).toEqual({ ...current, ...change });
    }
    const refused = [
      { A6: { remind: -1, raise: 1 } },
      { A6: { remind: 0, raise: 0 } },
      { A6: { remind: 8, raise: 7 } },
      { A6: { remind: 0, raise: longest + 1 } },
      { S6: { remind: 0, raise: 10 } },
      { S6: { remind: 1, raise: 11 } },
    ];
    for (const change of refused) {
      expect(changeSettings(current, change).ok, JSON.stringify(change)).toBe(false);
      expect(parseSettings(change)).toEqual(current);
    }
  });

  it("reminds of an unreadable agent (A6) after 10 minutes and gives it to the captain after 1 day", () => {
    expect(DEFAULT_DEADLINES.A6).toEqual({ remind: 10, raise: 1440 });
  });

  it("reminds of a topic with no work (T2) after 60 minutes and gives it to the captain after 3 days", () => {
    expect(DEFAULT_DEADLINES.T2).toEqual({ remind: 60, raise: 4320 });
  });

  it("keeps N3 (after 請 <aggregator> 處理) as a time to the captain only: a reminder does not apply", () => {
    expect(DEFAULT_DEADLINES.N3).toEqual({ raise: 1440 });
    expect(parseSettings({ N3: { raise: 120 } }).N3).toEqual({ raise: 120 });
    for (const raw of [
      { raise: 0 },
      { raise: 1.5 },
      { raise: 130_000 },
      { remind: 0, raise: 60 },
      5,
    ])
      expect(parseSettings({ N3: raw }).N3, JSON.stringify(raw)).toEqual({ raise: 1440 });
    expect(parseSettings({ N3: { raise: 129_600 } }).N3).toEqual({ raise: 129_600 });
    expect(parseSettings({ N3: { raise: 1 } }).N3).toEqual({ raise: 1 });
    const current = defaultSettings();
    const changed = changeSettings(current, { N3: { raise: 2880 } });
    if (!changed.ok || !changed.changed) throw new Error("expected a change");
    expect(changed.settings.N3).toEqual({ raise: 2880 });
    expect(changed.records[0].text).toBe(
      "期限設定（提醒 aggregator／交給你）：請 aggregator 處理之後的「沒人接」卡 1 天 → 2 天",
    );
    expect(changeSettings(current, { N3: { raise: 1440 } })).toMatchObject({ changed: false });
    expect(changeSettings(current, { N3: { remind: 0, raise: 60 } })).toEqual({
      ok: false,
      code: "usage",
      line: "「請 aggregator 處理之後的「沒人接」卡」只有交給你的期限（{raise}，分鐘，1 到 129600），沒有提醒",
    });
    expect(changeSettings(current, { N3: { raise: 0 } }).ok).toBe(false);
  });

  it("refuses a reminder after the escalation, an unbounded or broken value, or an unknown name", () => {
    const current = defaultSettings();
    for (const changes of [
      { T2: { remind: 10, raise: 5 } },
      { T2: { remind: 1, raise: 130_000 } },
      { T2: { remind: 1.5, raise: 5 } },
      { T2: { remind: 0, raise: 0 } },
      { T2: 5 },
      { S6: { remind: 3, raise: 11 } },
      { nope: { remind: 1, raise: 2 } },
    ])
      expect(changeSettings(current, changes).ok, JSON.stringify(changes)).toBe(false);
    expect(changeSettings(current, { T2: DEFAULT_DEADLINES.T2 })).toEqual({
      ok: true,
      changed: false,
      line: "ok 期限設定沒有變",
    });
  });

  it("records what changed, from and to", () => {
    const result = changeSettings(defaultSettings(), { A3: { remind: 30, raise: 240 } });
    expect(result).toMatchObject({ ok: true, changed: true, line: "ok 期限設定已改" });
    if (!result.ok || !result.changed) throw new Error("expected a change");
    expect(result.records[0].text).toBe(
      "期限設定（提醒 aggregator／交給你）：還沒開始的 agent 15 分鐘／2 小時 → 30 分鐘／4 小時",
    );
    expect(durationWords(0)).toBe("立刻");
    expect(durationWords(4320)).toBe("3 天");
  });
});

describe("scheduleLines", () => {
  const series = (topic: string, extra: Partial<Series> = {}): Series => ({
    topic,
    title: topic,
    rule: "daily 10:00",
    tz: "UTC",
    duration_min: null,
    lead_min: null,
    rt: "none",
    rt_locked: false,
    state: "on",
    locked: false,
    by: "aggregator",
    seen: true,
    created_at: "T",
    ...extra,
  });

  it("counts the occurrences in a row nobody took, and says who paused it last", () => {
    const store = emptySchedules();
    store.series = { a: series("a", { state: "paused" }), b: series("b") };
    const end = (outcome: string) => ({ key: `k-${outcome}`, outcome, by: "board" });
    store.recent = {
      b: [end("done"), end("untaken"), end("missed"), end("timed_out"), end("untaken")],
    };
    const lines = scheduleLines(store, (id) => id, [
      { kind: "schedule.paused", topic: "a", by: "captain" },
      { kind: "schedule.resumed", topic: "a", by: "captain" },
      { kind: "schedule.paused", topic: "a", by: "aggregator" },
      { kind: "schedule.edited", topic: "a", by: "captain" },
      { kind: "schedule.paused", topic: null, by: "captain" },
      { kind: "schedule.paused", topic: "b", by: "captain" },
    ]);
    expect(lines.map((line) => [line.id, line.pausedByAggregator, line.unanswered])).toEqual([
      ["a", true, 0],
      ["b", false, 3],
    ]);
    const { evaluation } = look([home("main")], emptyLifecycle(), {
      context: { schedules: lines },
    });
    expect(stateOf(evaluation.cards, "schedule\ta")).toBe("S3");
    expect(stateOf(evaluation.cards, "schedule\tb")).toBe("S6");
  });

  it("puts an ended schedule in S7, before all paused and a run nobody took, and its topic with the captain", () => {
    const store = emptySchedules();
    store.settings.all_paused = true;
    store.series = { lt: series("lt", { state: "ended", until: "2026-11-30" }) };
    const end = { key: "k", outcome: "untaken", by: "board" };
    store.recent = { lt: [end, end, end, end, end] };
    const lines = scheduleLines(store, (id) => id, []);
    expect(lines[0]).toMatchObject({ state: "ended", unanswered: 5 });
    const { evaluation } = look([home("main")], emptyLifecycle(), {
      context: { schedules: lines, allPaused: true },
    });
    expect(stateOf(evaluation.cards, "schedule\tlt")).toBe("S7");
    expect(stateOf(evaluation.cards, "topic\tlt")).toBe("T6");
  });
});

describe("invariant I, over random reads and time", () => {
  it("keeps every card in a state with a rule, and no fresh card past its deadline unescalated", () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const random = generator(seed);
      const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)] as T;
      let store = emptyLifecycle();
      let now = NOW;
      for (let step = 0; step < 40; step += 1) {
        now += pick([MINUTE, 3_600_000, DAY]);
        const items = ["a", "b", "c"].map((id) =>
          queued(
            id,
            pick([
              {},
              { hold: "x" },
              { blockers: ["ghost"] },
              { topic_hint: null },
              { captain: true },
            ]),
          ),
        );
        const tasks = ["w", "x"].map((id) =>
          task(id, pick(["working", "parked", "failed", "done", "?"])),
        );
        const homes = [
          home("main", { lastOkAt: now - 1000, report: report({ queued: items, tasks }) }),
        ];
        const input: ViewInput = {
          topics: topics(),
          todos: emptyTodos(),
          homes,
          events: [],
          summaries: [],
          nowMs: now,
          staleMs: 180_000,
          label: "plain",
          lifecycle: context(store, { nowMs: now }),
        };
        const { evaluation } = evaluateBoard(input);
        const members = new Set(
          Object.values(evaluation.memory.stalls).flatMap((stall) => stall.members),
        );
        for (const card of evaluation.cards) {
          expect(LIFECYCLE[card.state], `${seed} ${card.key}`).toBeDefined();
          if (!isTimed(card.state) || destinationOf(card.state) !== "stall") continue;
          const clock = evaluation.memory.clocks[card.key];
          expect(clock, `${seed} ${card.key}`).toBeDefined();
          const late =
            now - Date.parse(clock?.since ?? "") >= store.settings[card.state].raise * MINUTE;
          expect(members.has(card.key), `${seed} ${card.key} ${card.state}`).toBe(late);
        }
        store = { ...store, ...evaluation.memory };
      }
    }
  });
});

describe("the edges of each rule", () => {
  it("takes the board's latest answer to the question asked now", () => {
    const write = (state: string) => ({
      kind: "answer",
      home: "main",
      task: "a",
      topic: null,
      state,
      question_sha256: "sha",
      settledAt: NOW - 5000,
    });
    const { evaluation } = look(
      [home("main", { report: report({ holds: [hold("a")] }) })],
      emptyLifecycle(),
      {
        context: {
          writes: [write("failed"), write("delivered")],
          questions: new Map([["main\ta", "sha"]]),
        },
      },
    );
    expect(stateOf(evaluation.cards, "hold\tmain\ta")).toBe("D8");
  });

  it("does not take another home's card of the same id as one it waits for", () => {
    const { view } = look([
      home("main", { report: report({ queued: [queued("a", { blockers: ["x"] })] }) }),
      home("sm1", { report: report({ holds: [hold("x")], queued: [queued("y")] }) }),
    ]);
    expect(visibleWait(view, "main", ["x"])).toBe(false);
    expect(visibleWait(view, "main", ["y"])).toBe(false);
    expect(visibleWait(view, "sm1", ["x"])).toBe(true);
  });

  it("gives a finished agent no topic flag, and does not count it as work", () => {
    const dispatched = (taskId: string): JournalEvent => ({
      src: "ledger",
      home: "main",
      ts: NOW / 1000 - 100,
      event: "task.dispatched",
      task: taskId,
      fields: { kind: "ship" },
    });
    const homes = [
      home("main", {
        report: report({
          tasks: [task("live", "working")],
          topics: { done: "idle 2026-11-01T00:00:00Z" },
        }),
      }),
    ];
    const { evaluation } = look(homes, emptyLifecycle(), {
      events: [dispatched("live"), dispatched("done"), dispatched("loose")],
    });
    expect(stateOf(evaluation.cards, "agent\tmain\tlive\tNT")).toBe("NT");
    expect(stateOf(evaluation.cards, "agent\tmain\tloose")).toBe("A9");
    expect(stateOf(evaluation.cards, "agent\tmain\tloose\tNT")).toBeUndefined();
    expect(stateOf(evaluation.cards, "agent\tmain\tdone")).toBe("A9");
    expect(stateOf(evaluation.cards, "topic\tidle")).toBe("T2");
    expect(evaluation.memory.homes).toEqual({});
  });

  it("tells a topic's own schedule from another's, and 先不關 from one that just ran out", () => {
    const line = (topic: string) => ({
      id: topic,
      topic,
      title: topic,
      state: "on" as const,
      pausedByAggregator: false,
      waitsEnable: false,
      unanswered: 0,
      open: false,
    });
    const other = look([home("main")], emptyLifecycle(), { context: { schedules: [line("hi")] } });
    expect(stateOf(other.evaluation.cards, "topic\tlt")).toBe("T6");
    const own = look([home("main")], emptyLifecycle(), { context: { schedules: [line("lt")] } });
    expect(stateOf(own.evaluation.cards, "topic\tlt")).toBe("T7");
    const ending = { ...emptyLifecycle(), kept: { idle: ago(0) } };
    expect(stateOf(look([home("main")], ending).evaluation.cards, "topic\tidle")).toBe("T2");
  });

  it("times a topic another recurring job runs like a scheduled one, work or none", () => {
    const marked = topics();
    marked.doc.topics["lt"]!.recurring = {
      run_by: { kind: "topic", id: "hi" },
      by: "aggregator",
      at: ago(DAY),
    };
    expect(
      stateOf(
        look([home("main")], emptyLifecycle(), { topics: marked }).evaluation.cards,
        "topic\tlt",
      ),
    ).toBe("T7");
    const work = [
      home("main", { report: report({ queued: [queued("q", { topic_hint: "lt" })] }) }),
    ];
    expect(
      stateOf(look(work, emptyLifecycle(), { topics: marked }).evaluation.cards, "topic\tlt"),
    ).toBe("T7");
    const gone = structuredClone(marked);
    gone.doc.topics["lt"]!.recurring!.run_by = { kind: "schedule", id: "removed" };
    expect(
      stateOf(
        look([home("main")], emptyLifecycle(), { topics: gone }).evaluation.cards,
        "topic\tlt",
      ),
    ).toBe("T7");
    const outside = structuredClone(marked);
    outside.doc.queues = { high: ["hi"], normal: ["idle", "lt"], later: [] };
    expect(
      stateOf(
        look([home("main")], emptyLifecycle(), { topics: outside }).evaluation.cards,
        "topic\tlt",
      ),
    ).toBe("T2");
  });

  it("starts a topic's T2 clock afresh when its recurring mark is cleared into a queue", () => {
    const marked = topics();
    marked.doc.topics["lt"]!.recurring = {
      run_by: { kind: "topic", id: "hi" },
      by: "aggregator",
      at: ago(DAY),
    };
    const during = look([home("main")], seen([["topic\tlt", "T2", 5 * DAY]]), { topics: marked });
    expect(stateOf(during.evaluation.cards, "topic\tlt")).toBe("T7");
    expect(during.evaluation.memory.clocks["topic\tlt"]).toBeUndefined();
    const cleared = topics();
    cleared.doc.queues = { high: ["hi"], normal: ["idle", "lt"], later: [] };
    const after = look(
      [home("main")],
      { ...emptyLifecycle(), ...during.evaluation.memory },
      {
        topics: cleared,
      },
    );
    expect(stateOf(after.evaluation.cards, "topic\tlt")).toBe("T2");
    expect(after.evaluation.memory.clocks["topic\tlt"]).toMatchObject({
      state: "T2",
      since: new Date(NOW).toISOString(),
    });
  });

  it("knows no topic has no work before the root home's first good read, and keeps its clock", () => {
    const store = seen([["topic\tidle", "T2", 5 * DAY]]);
    const boot = look([], store, { context: { fresh: new Set(), present: new Set() } });
    expect(stateOf(boot.evaluation.cards, "topic\tidle")).toBe("T5");
    expect(boot.view.idle).toEqual([]);
    expect(boot.evaluation.memory.clocks["topic\tidle"]?.since).toBe(ago(5 * DAY));
  });

  it("stops a stored card's clock even when a home has the same name as its id", () => {
    const previous = { "todo\tmain": { state: "O3" as const, since: ago(DAY), sig: "" } };
    expect(
      nextClocks(previous, [], { fresh: new Set(), present: new Set(["main"]), nowMs: NOW }),
    ).toEqual({});
  });

  it("escalates exactly at the deadline, by time or by the run of unanswered occurrences", () => {
    const at = seen([["queued\tmain\tparked", "Q5", 3 * DAY]]);
    const homes = [home("main", { report: report({ queued: [queued("parked", { hold: "x" })] }) })];
    expect(look(homes, at).view.stalls.map((stall) => stall.key)).toEqual(["hi"]);
    const before = seen([["queued\tmain\tparked", "Q5", 3 * DAY - MINUTE]]);
    expect(look(homes, before).view.stalls).toEqual([]);
    const run = (unanswered: number) =>
      look([home("main")], emptyLifecycle(), {
        context: {
          schedules: [
            {
              id: "s",
              topic: "hi",
              title: "S",
              state: "on",
              pausedByAggregator: false,
              waitsEnable: false,
              unanswered,
              open: false,
            },
          ],
        },
      }).view.stalls.map((stall) => stall.members.map((member) => `${member.id}:${member.states}`));
    expect(run(4)).toEqual([]);
    expect(run(5)).toEqual([["s:S6"]]);
  });

  it("names each member by its card, with all its reasons since the earliest, two to a card", () => {
    const store = seen([
      ["queued\tmain\tloose", "Q5", 4 * DAY],
      ["queued\tmain\tloose\tNT", "NT", 3 * DAY],
      ["queued\tmain\tother", "Q1", 8 * DAY],
    ]);
    const homes = [
      home("main", {
        report: report({
          queued: [
            queued("loose", { hold: "x", topic_hint: null }),
            queued("other", { topic_hint: null }),
          ],
        }),
      }),
    ];
    const [stall] = look(homes, store).view.stalls;
    expect(stall).toMatchObject({ key: "-", topic: null, state: "N2", deferred_until: null });
    expect(stall?.members).toEqual([
      {
        key: "queued\tmain\tloose",
        kind: "queued",
        home: "main",
        id: "loose",
        label: "main/loose",
        states: ["Q5", "NT"],
        since: ago(4 * DAY),
      },
      {
        key: "queued\tmain\tother",
        kind: "queued",
        home: "main",
        id: "other",
        label: "main/other",
        states: ["Q1"],
        since: ago(8 * DAY),
      },
    ]);
  });

  it("names a member whose home cannot report from its key, and settles a card of a topic gone", () => {
    const store = {
      ...seen([["queued\tsm1\tparked", "Q5", 4 * DAY]]),
      stalls: {
        hi: { since: ago(DAY), members: ["queued\tsm1\tparked"] },
        ghost: { since: ago(DAY), members: ["queued\tmain\tgone"] },
      },
    };
    const { view, evaluation } = look([home("main"), home("sm1", { report: null })], store, {
      context: { present: new Set(["main", "sm1"]) },
    });
    expect(view.stalls[0]).toMatchObject({ key: "hi", topic: "hi" });
    expect(view.stalls[0]?.members).toEqual([
      {
        key: "queued\tsm1\tparked",
        kind: "queued",
        home: "sm1",
        id: "parked",
        label: "sm1/parked",
        states: ["Q5"],
        since: ago(4 * DAY),
      },
    ]);
    expect(evaluation.records.map((record) => record.text)).toEqual([
      "「沒人接」議題「ghost」已不需要：每張卡都離開了逾期的狀態",
    ]);
  });

  it("shows a card the captain put off as N4, out of the queue, until a new member comes", () => {
    const store = {
      ...seen([["queued\tmain\tparked", "Q5", 4 * DAY]]),
      stalls: {
        hi: {
          since: ago(DAY),
          members: ["queued\tmain\tparked"],
          deferred: { until: ago(-DAY), members: ["queued\tmain\tparked"] },
        },
      },
    };
    const homes = [home("main", { report: report({ queued: [queued("parked", { hold: "x" })] }) })];
    const { view } = look(homes, store);
    expect(view.stalls).toMatchObject([{ key: "hi", state: "N4", deferred_until: ago(-DAY) }]);
    expect(view.turns).toEqual([]);
  });

  it("asks the captain to enable only what the setting says waits for it", () => {
    const store = emptySchedules();
    store.series = {
      a: {
        topic: "a",
        title: "a",
        rule: "daily 10:00",
        tz: "UTC",
        duration_min: null,
        lead_min: null,
        rt: "none",
        rt_locked: false,
        state: "on",
        locked: false,
        by: "aggregator",
        seen: false,
        created_at: "T",
      },
    };
    expect(scheduleLines(store, (id) => id, [])[0]?.waitsEnable).toBe(false);
    store.settings.aggregator_needs_enable = true;
    expect(scheduleLines(store, (id) => id, [])[0]?.waitsEnable).toBe(true);
  });
});

describe("what the lifecycle reads of a write and of the questions", () => {
  const record = (
    action: WriteRecord["action"],
    extra: Partial<WriteRecord> = {},
  ): WriteRecord => ({
    id: "w-1",
    channel: "browser",
    home: "main",
    task: "x",
    topic: "old",
    text: "t",
    action,
    state: "delivered",
    attempt: 1,
    error: null,
    nextAt: null,
    createdAt: NOW,
    ...extra,
  });
  /** The lines of `records`, of which only "w-1" has settled. */
  const lines = (...records: WriteRecord[]) =>
    writeLines(
      {
        records: new Map(records.map((write) => [write.id, write])),
        settledAt: (id) => (id === "w-1" ? NOW : null),
      },
      merged,
    );
  const merged = (id: string): string => (id === "old" ? "kept" : id);

  it("takes an answer's question and mode, and its topic as it is now", () => {
    const answer = record({
      kind: "answer",
      home: "main",
      task: "x",
      answer: "a",
      label: "A",
      question_sha256: "sha",
      topic: null,
      mode: "defer",
      until: "2026-12-30",
    });
    expect(lines(answer)).toEqual([
      {
        kind: "answer",
        home: "main",
        task: "x",
        topic: "kept",
        state: "delivered",
        question_sha256: "sha",
        mode: "defer",
        settledAt: NOW,
      },
    ]);
  });

  it("has no question or mode for another write, and keeps a missing topic missing", () => {
    const direct = record(
      { kind: "direct", home: "far", task: "y", text: "t" },
      { id: "w-2", home: "far", task: "y", topic: null, state: "failed" },
    );
    expect(lines(direct)).toEqual([
      {
        kind: "direct",
        home: "far",
        task: "y",
        topic: null,
        state: "failed",
        question_sha256: null,
        mode: null,
        settledAt: null,
      },
    ]);
  });

  it("keeps the writes in the order they were made", () => {
    const direct = { kind: "direct", home: "main", task: "y", text: "t" } as const;
    const made = [record(direct, { id: "w-9" }), record(direct)];
    expect(lines(...made).map((line) => line.settledAt)).toEqual([null, NOW]);
  });

  it("hashes every open question by home and task, and skips a home never read", () => {
    const homes = [
      home("main", { report: report({ holds: [hold("a", { question: "派嗎？" })] }) }),
      home("far", { report: null }),
    ];
    expect([...questionHashes(homes)]).toEqual([
      ["main\ta", "a5f66868680aa5b76ac656a6a9ac60e98e2a7c9c2c9aa3d14ffba83b5b83f825"],
    ]);
  });
});
