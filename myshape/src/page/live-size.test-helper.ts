// A page view the size of a busy live board, built by the board's own view
// code (view.ts buildView and the stores' views) from made-up homes: the
// speed tests (speed.test.ts) time the page on it. The counts follow a live
// board of 2026-12-10: 7 homes, about 250 workers (100 with no topic), 52
// decisions, 116 queued items, about 2,850 updates, 94 topics (61 queued).
import { emptyHashtags, hashtagView } from "#board/hashtags.js";
import type { JournalEvent, Summary } from "#board/journal.js";
import { PC_ONLY_ROUTES } from "#board/http.js";
import { NO_MACHINES } from "#board/machines.js";
import { NO_METRICS } from "#board/metrics.js";
import type { HomeReport, ReportHold, ReportQueued, ReportTask } from "#board/report.js";
import { scheduleView } from "#board/schedule-view.js";
import { emptySchedules } from "#board/schedules.js";
import { pageSnoozes, snoozableCards } from "#board/snoozes.js";
import { emptyState } from "#board/topics.js";
import type { TopicState } from "#board/topics.js";
import { emptyTodos } from "#board/todos.js";
import { buildView } from "#board/view.js";
import type { HomeSnapshot, ViewInput } from "#board/view.js";
import type { View } from "./state.js";

export const LIVE = {
  homes: 7,
  topics: 94,
  queued: { high: 4, normal: 36, later: 21 },
  tasksPerHome: 36,
  untaggedEvery: 5,
  holdsPerHome: 7,
  queuedPerHome: 17,
  updatesPerTask: 11,
};

/** The board's clock when the view was read; its snoozes last a day from here. */
export const NOW = Date.parse("2026-12-10T08:00:00Z");
/** Every SNOOZE_EVERY-th card of 待辦 is put off for a day, so 已延後 holds cards too. */
const SNOOZE_EVERY = 10;
const DAY_MS = 86_400_000;
const DAY_S = 86_400;

function topicState(): TopicState {
  const empty = emptyState();
  const ids = Array.from({ length: LIVE.topics }, (_, index) => `topic-${index}`);
  const topics = Object.fromEntries(
    ids.map((id, index) => [
      id,
      {
        name: `Topic ${index} ${"long name ".repeat(index % 4)}`.trim(),
        goal: `What topic ${index} is for, in a sentence or two of plain words.`,
        status: "confirmed" as const,
        created_at: "2026-11-01T00:00:00Z",
      },
    ]),
  );
  const { high, normal, later } = LIVE.queued;
  const queues = {
    high: ids.slice(0, high),
    normal: ids.slice(high, high + normal),
    later: ids.slice(high + normal, high + normal + later),
  };
  return { ...empty, doc: { ...empty.doc, topics, queues } };
}

function task(home: number, index: number): ReportTask {
  return {
    id: `h${home}-task-${index}`,
    kind: index % 3 === 0 ? "scout" : "ship",
    state: index % 2 === 0 ? "working" : "done",
    source: "status",
    detail: `step ${index} of the work, with a line of detail`,
    unstarted: false,
  };
}

function hold(home: number, index: number): ReportHold {
  return {
    id: `h${home}-call-${index}`,
    title: `Decision ${index} of home ${home}`,
    question: `Which way should this go?\n選項：A | B | C`,
    hold_bucket: "live",
    hold_until: null,
    unresolved_blocker_ids: [],
    hold_age_days: index,
    origin: "",
    on_answer: null,
    option_results: null,
    hold_set: null,
  };
}

function queued(home: number, index: number): ReportQueued {
  return {
    id: `h${home}-next-${index}`,
    kind: "ship",
    title: `Queued work ${index} of home ${home}`,
    hold: null,
    captain: false,
    blockers: [],
    topic_hint: `topic-${(home * 13 + index) % LIVE.topics}`,
    hold_until: null,
    turn: false,
  };
}

function report(home: number): HomeReport {
  const tasks = Array.from({ length: LIVE.tasksPerHome }, (_, index) => task(home, index));
  const topics = Object.fromEntries(
    tasks
      .filter((_, index) => index % LIVE.untaggedEvery !== 0)
      .map((entry, index) => [
        entry.id,
        `topic-${(home * 7 + index) % LIVE.topics} 2026-12-01T00:00:00Z`,
      ]),
  );
  return {
    queued: Array.from({ length: LIVE.queuedPerHome }, (_, index) => queued(home, index)),
    code_commit: "c",
    ledger_enabled: true,
    tasks,
    holds: Array.from({ length: LIVE.holdsPerHome }, (_, index) => hold(home, index)),
    status_decisions: [],
    topics,
    topic_asks: {},
    ledger: { status: "absent", to_offset: 0, to_prefix_sha256: "-", more: false, lines: [] },
    ledger_hint: null,
    aggregator: null,
    secondmates: [],
    closed_holds: [],
    closed_cursor: null,
    metrics: NO_METRICS,
    machines: NO_MACHINES,
  };
}

function snapshot(home: number): HomeSnapshot {
  return {
    id: home === 0 ? "main" : `mate-${home}`,
    report: report(home),
    lastOkAt: NOW - 1000,
    error: null,
    version: "same",
  };
}

/** Every task's ledger lines: a few statuses and, for every other task, a PR. */
function ledger(homes: HomeSnapshot[]): JournalEvent[] {
  const start = NOW / 1000 - 30 * DAY_S;
  return homes.flatMap((home) =>
    (home.report?.tasks ?? []).flatMap((entry, taskIndex) =>
      Array.from({ length: LIVE.updatesPerTask }, (_, index) => ({
        src: "ledger" as const,
        home: home.id,
        ts: start + taskIndex * 3600 + index * 600,
        event:
          index === LIVE.updatesPerTask - 1 && taskIndex % 2 === 0
            ? "task.pr_ready"
            : "task.status",
        task: entry.id,
        fields: {
          text: `status line ${index} of ${entry.id}: what changed and what is next`,
          pr: `https://example.invalid/pull/${taskIndex}`,
        },
      })),
    ),
  );
}

/**
 * What every home posted by `round`: `burst` status lines from each home in
 * each round, on its tasks in turn, all newer than the ledger above.
 */
function posted(homes: HomeSnapshot[], round: number, burst: number): JournalEvent[] {
  return homes.flatMap((home) => {
    const tasks = home.report?.tasks ?? [];
    return Array.from({ length: round * burst }, (_, index) => {
      const id = tasks[index % tasks.length]?.id ?? "";
      return {
        src: "ledger" as const,
        home: home.id,
        ts: NOW / 1000 + index,
        event: "task.status",
        task: id,
        fields: { text: `update ${index} from ${home.id} on ${id}` },
      };
    });
  });
}

function summaries(homes: HomeSnapshot[]): Summary[] {
  return homes.flatMap((home) =>
    (home.report?.tasks ?? []).slice(0, 12).map((entry, index) => ({
      ts: NOW / 1000 - index * 3600,
      home: home.id,
      task: entry.id,
      kind: index % 2 === 0 ? ("ready" as const) : ("progress" as const),
      text: `What ${entry.id} did, in a sentence.`,
    })),
  ) as Summary[];
}

/**
 * The board inputs (view.ts ViewInput) for a board the size of the live one,
 * after `round` rounds in which every home posted `burst` lines and moved its
 * first worker on a step.
 */
export function liveSizeInput(round = 0, burst = 0): ViewInput {
  const topics = topicState();
  const homes = Array.from({ length: LIVE.homes }, (_, home) => snapshot(home));
  for (const home of homes) {
    const first = home.report?.tasks[0];
    if (first !== undefined) first.detail = `step ${round} of the work`;
  }
  return {
    topics,
    todos: emptyTodos(),
    homes,
    events: [...ledger(homes), ...posted(homes, round, burst)],
    summaries: summaries(homes),
    nowMs: NOW,
    staleMs: 180_000,
    label: "aggregator",
  };
}

/** A whole page view the size of the live board, after `round` rounds of `burst` lines from every home. */
/** Every SNOOZE_EVERY-th card 待辦 can put off, put off for a day, as the board sends them. */
function putOff(board: ReturnType<typeof buildView>): View["snoozes"] {
  const cards = snoozableCards(board);
  const at = new Date(NOW).toISOString();
  const until = new Date(NOW + DAY_MS).toISOString();
  const entries = [...cards.values()]
    .filter((_identity, index) => index % SNOOZE_EVERY === 0)
    .map((identity) => [identity, { until, at }] as const);
  return pageSnoozes(Object.fromEntries(entries), cards, NOW);
}

export function liveSizeView(round = 0, burst = 0): View {
  const input = liveSizeInput(round, burst);
  const { topics } = input;
  const board = buildView(input);
  return {
    ...board,
    snoozes: putOff(board),
    boot_id: "boot",
    code_commit: "c",
    pc_only: PC_ONLY_ROUTES,
    version: String(round),
    polling: true,
    writes: [],
    hashtags: hashtagView(emptyHashtags(), []),
    schedules: scheduleView(emptySchedules(), topics, [], NOW),
    lifecycle: { settings: [] },
    aggregator: {
      connected: true,
      unavailable: null,
      binding: null,
      confirm: [],
      name: null,
      label: "aggregator",
      update_hint: null,
    },
  } as unknown as View;
}
