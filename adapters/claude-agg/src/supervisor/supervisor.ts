// The supervisor (plan section 4): it plans topics into tasks, starts at most
// two sessions at once (one per topic), runs each worker in its own git
// worktree outside the board home, writes the agent's state files and the
// ledger, writes summaries through the board's command, cleans worktrees up,
// and stops dispatching while the quota or rate limit says so. It takes the
// captain's actions from inbox/ (messages, directs, answers, 要你動手 notices),
// opens holds for workers' questions, keeps workers' 要你動手 items on the
// board, proposes closing a topic whose tasks have all landed, and puts on or
// takes off the hashtags a topic's planner asks for (hashtags.ts). For the
// board's schedules it takes an occurrence, keeps a place free for it, starts
// its work at its time, closes it when the work ends, and answers a missed one
// by its rt (schedule-step.ts, occurrences.ts). On the board's stall.nudge it
// resumes a paused worker or plans an idle topic, and on summary.missing it
// writes the missing summary again (nudge.ts). It is the only writer of the
// agent's state and the only one that runs the board's command; workers never
// write the board.

import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";

import type { HoldEntry, TaskEntry } from "#agg/state-files.js";

import { askFirst, type AskedWork } from "./ask-first.js";
import {
  hasSummary,
  noteOf,
  readBoard,
  readTodos,
  type Board,
  type SchedulesFile,
  type TodoItem,
} from "./board-files.js";
import {
  BoardCommand,
  Git,
  pullRequestState,
  type PlainEnv,
  type RunCommand,
  type SummaryKind,
} from "./commands.js";
import { lostTries, tellLostTries } from "./lost-tries.js";
import { dispatchOrder, followMerges, topicEntry, type OrderEntry } from "./dispatch-order.js";
import { ensurePushRepo, Forge } from "./forge.js";
import {
  hashtagList,
  pickHashtags,
  quoted,
  revertedChanges,
  Tagger,
  type HashtagSend,
} from "./hashtags.js";
import {
  askedFirst,
  endingOf,
  TEXT,
  TEXT_PREFIX,
  type EndTodos,
  type Ending,
  type HoldRequest,
} from "./ending.js";
import { parseInboxFile, sortInbox, type GapItem, type InboxItem, type Sorted } from "./inbox.js";
import { isoTime } from "./iso-time.js";
import { closeReason } from "./landing.js";
import {
  NO_NUDGES,
  NUDGE_WHY,
  Nudges,
  taskBlock,
  type GapKind,
  type NudgePass,
  type SummaryGap,
} from "./nudge.js";
import {
  NOTE,
  occurrencePhase,
  scheduleWork,
  workId,
  workOf,
  type OccurrencePhase,
  type ScheduleWork,
  type WorkRef,
} from "./occurrences.js";
import { parsePlannerOutput, type HashtagAsk, type PlannerOutput, type Todo } from "./outputs.js";
import { couldNotStart, notStarted, WAITS_FOR_USER } from "./not-started.js";
import {
  failedLog,
  failedWord,
  NO_WORK,
  PlanWords,
  planWordId,
  whyNoPlan,
  whyThrew,
  type PlannedFor,
  type PlanWhyNot,
} from "./plan-word.js";
import {
  livePrompt,
  plannerPrompt,
  resumePrompt,
  workerPrompt,
  type PlannerBrief,
  type ResumeInput,
} from "./prompts.js";
import { QUOTA_WAIT_MS, quotaUntil } from "./quota-wait.js";
import { ScheduleStep, type MakeUp } from "./schedule-step.js";
import { WAIT, schedule, type Candidate, type Slot, type TopicStatus } from "./scheduler.js";
import { checkPlugin, checkPluginPlace } from "./plugin.js";
import type { QueryFn } from "./sdk.js";
import { removeSessionDir } from "./session-dir.js";
import { followSession, PromptStream, type SessionReport } from "./session.js";
import {
  FORGE_TOOLS,
  PLANNER_TOOLS,
  plannerOptions,
  projectSandboxProblem,
  SESSION_MODE,
  WORKER_TOOLS,
  workerOptions,
  type SessionContext,
} from "./session-options.js";
import { checkSettings, takeLock, type RepoSetting, type Settings } from "./settings.js";
import { StateStore, type PlannedTask } from "./state-store.js";
import { boardTodos, todoOps, type TodoOp } from "./todos.js";
import { Unplanned } from "./unplanned.js";
import { Watches } from "./watches.js";
import { AUTH_SOURCE, redactor, type Credential } from "./credential.js";
import {
  IDENTITY_ROOT,
  identityPathProblem,
  makeIdentityDir,
  writeGitConfig,
  type CheckedIdentity,
} from "./git-identity.js";

export interface Deps {
  query: QueryFn;
  run: RunCommand;
  /** The settings' credential, handed to sessions only. */
  credential: Credential;
  /** The author of workers' commits: written into each worker session's own git config file. */
  gitIdentity: CheckedIdentity;
  env: PlainEnv;
  nowMs: () => number;
  log: (line: string) => void;
  realPath: (path: string) => string;
  pid: number;
  isAlive: (pid: number) => boolean;
  /** Where each session's own temporary directory is made: SESSION_TMP_ROOT in production. */
  tmpRoot: string;
  /** The supervisor's plugin directory: PLUGIN_DIR in production. */
  pluginDir: string;
}

/** The planner's own empty working directory, in the worktree root. */
export const PLANNER_DIR = ".claude-agg-planner";
/** The supervisor's bare push repositories, one per listed repository, in the worktree root. */
export const PUSH_DIR = ".claude-agg-push";

export const DETAIL = {
  preparing: "準備 worktree",
  started: (model: string, why?: string) =>
    `worker 在做（${why === undefined ? "" : `${why}；`}模型：${model}）`,
  restarted: "supervisor 重啟時這個 worker 已經不在了，等使用者決定接著做或結束",
  resumed: "額度恢復，接著做",
  unpushed: "worktree 還有沒推的提交",
  dirty: (reason: string) => `worktree 沒有刪掉：${reason}`,
  noWorktree: (reason: string) => `建不出 worktree：${reason}`,
  noSession: "沒有可以接回的 session",
  noPushRepo: (reason: string) => `建不出推送用的 repo：${reason}`,
  merged: "已合併",
  closed: "PR 關掉了，沒有合併",
  answered: (label: string) => `接著做：使用者回答了「${label}」`,
  directed: "接著做：使用者直送了話",
  verifying: "回來確認使用者做完的要你動手的事",
  nudged: "接著做：看板提醒這個 task 停著沒有人接手",
  /** Why a nudged worker works, in its working detail until its next state change. */
  afterNudge: "看板提醒後接著做",
} as const;

/** The summary of a task whose PR merged. */
function landedText(pr: string): string {
  return `${DETAIL.merged}：${pr}`;
}

const ENDED_STATES = new Set(["done", "failed"]);

export const QUOTA_HOLD = {
  title: "額度用盡或被限流",
  resumeNow: "現在恢復",
  question: (until: string) =>
    [
      "訂閱額度用盡或被限流，supervisor 暫停派新的 worker；在跑的不停，這個 task 停在原地。",
      `預計 ${until} 自動恢復派工。要現在就恢復，選「現在恢復」。`,
      "選項：現在恢復 | 等它自己恢復",
    ].join("\n"),
};

/** Why a nudge does not start a planner on a topic whose messages wait. */
const MESSAGES_WAIT = "its messages wait for their next try, or for the user's next one";

const PLAN_PREFIX = "plan:";

function planId(topic: string): string {
  return `${PLAN_PREFIX}${topic}`;
}

const NOTHING_SORTED: Sorted = {
  retire: [],
  close: [],
  push: [],
  messages: new Map(),
  inputs: new Map(),
  schedule: [],
  nudges: [],
  gaps: [],
};

const NO_SCHEDULES: SchedulesFile = { series: new Map(), occurrences: new Map() };

const PHASE_STATUS: Readonly<Record<OccurrencePhase, TopicStatus>> = {
  due: "dispatchable",
  notYet: "notYet",
  silent: "silent",
  ended: "gone",
};

/** How a candidate stands: by its occurrence's phase, its topic being live, or its place. */
interface StatusRules {
  phase: (key: string) => TopicStatus;
  live: (topic: string) => TopicStatus;
  topic: (topic: string) => TopicStatus;
}

/**
 * Whether a topic (merges followed) recurs: it has a schedule, or another
 * recurring job runs it (its recurring mark). A recurring topic is never
 * proposed closed.
 */
function isRecurring(board: Board, topic: string): boolean {
  if (board.topics.marked.has(topic)) return true;
  return [...board.schedules.series.values()].some(
    (series) => followMerges(board.topics.merged, series.topic) === topic,
  );
}

/** What a planner plans for: an occurrence's work, a make-up, or the topic's ordinary work. */
interface PlanFor {
  ref: WorkRef;
  /** The occurrence's T, in UTC. */
  at: string;
  /** The missed notice a make-up answers, retired once the planner has run. */
  makeUp: MakeUp | undefined;
}

/** Why a planner runs: what it plans for, and whether the board's nudge named its topic. */
interface PlanWhy {
  purpose: PlanFor | undefined;
  nudged: boolean;
}

/** One planner session: what it plans for, and the inbox files it is given. */
interface PlanJob extends PlanWhy {
  entry: OrderEntry;
  /** The topic's messages, all given to the planner. */
  messages: readonly (InboxItem & { kind: "message" })[];
  /**
   * The inbox files whose tries this session counts as: the make-up's notice,
   * or the messages when it plans nothing else. An occurrence has none.
   */
  own: readonly string[];
}

/** How a planner session ended: its plan is in the queue, or it left nothing behind. */
type PlanEnd =
  | { kind: "planned"; queued: number; hashtags: readonly HashtagAsk[] }
  | { kind: "failed"; why: PlanWhyNot }
  /** The quota, or the supervisor stopping: no fault of the plan, so no try. */
  | { kind: "cutOff" };

/** What came of a task's worker, for its task. */
interface TaskEnd {
  ending: Ending;
  costUsd: number;
}

/** What a worker session of a task is started with. */
interface WorkerJob {
  text: string;
  /** The session to go on with; undefined for a new one. */
  resume?: string | undefined;
  /** Why the session works again (Resume's `why`). */
  why?: string | undefined;
  forge: Forge | null;
}

/** A resume: what the captain did, and the inbox files it consumes. */
interface Resume {
  input: ResumeInput;
  detail: string;
  /** Why the session works again, kept in its working detail; undefined says only the model. */
  why: string | undefined;
  files: InboxItem[];
  /** The write id of the answer to the task's hold, when an answer resumes it. */
  answerId: string | undefined;
}

interface Quota {
  untilMs: number;
  /** The task whose hold says so, or null when no task carries it (the planner hit it). */
  hold: string | null;
}

export class Supervisor {
  private readonly settings: Settings;
  private readonly deps: Deps;
  private readonly store: StateStore;
  private readonly board: BoardCommand;
  private readonly tagger: Tagger;
  private readonly git: Git;
  private readonly redact: (text: string) => string;
  private readonly release: () => void;
  /** The plugin every worker loads, checked and resolved once at start. */
  private readonly plugin: string;
  private tasks = new Map<string, TaskEntry>();
  private holds = new Map<string, HoldEntry>();
  private queued: PlannedTask[] = [];
  private readonly live = new Map<
    string,
    { topic: string; occurrence?: string; done: Promise<void> }
  >();
  private readonly planned = new Set<string>();
  /** The inbox files a planner was given that are still in inbox/. */
  private unplanned = new Unplanned(new Map(), new Set());
  private quota: Quota | null = null;
  /** Set by stop(): nothing new starts, and a session cut off by it is not ended as failed. */
  private stopping = false;
  /** The abort controller of every session running now. */
  private readonly aborts = new Set<AbortController>();
  /** The inbox as this pass sorted it. */
  private sorted: Sorted = NOTHING_SORTED;
  /** The streaming input of each running worker session. */
  private readonly streams = new Map<string, PromptStream>();
  /** Inbox files pushed into a running session and not taken yet, with the task. */
  private readonly pushed = new Map<string, string>();
  /** Handled inbox files that did not move, each logged once this run. */
  private readonly unmoved = new Set<string>();
  /** The message files given to the planners that run now. */
  private readonly offered = new Set<string>();
  /** The board's 要你動手 items as this pass read them. */
  private todoItems: ReadonlyMap<string, TodoItem> = new Map();
  /** The board's merges as the last pass read them. */
  private merged: ReadonlyMap<string, string> = new Map();
  /** The board's files as the last pass read them. */
  private boardNow: Board | undefined;
  /** The board's schedules as the last pass read them. */
  private schedules: SchedulesFile = NO_SCHEDULES;
  private readonly step: ScheduleStep;
  /** The standing watches: they stop a push, keep their topics and are never started. */
  private readonly watches: Watches;
  private readonly words: PlanWords;
  /** Occurrences whose planner planned nothing, or gave no usable plan, this run. */
  private readonly plannedFor = new Map<string, "nothing" | "failed">();
  /** Missed soft-rt occurrences waiting for their planner this pass, by topic. */
  private makeUps: ReadonlyMap<string, MakeUp> = new Map();
  /** The board's nudges waiting in the inbox, and what this pass does about them. */
  private readonly nudges = new Nudges();
  private nudgePass: NudgePass = NO_NUDGES;
  /** summary.missing files already taken this run: each gap is written once. */
  private readonly gapsTaken = new Set<string>();
  /** Writes that run outside any session (missing summaries); idle() waits for them. */
  private readonly chores = new Set<Promise<void>>();
  /** The summary text written for each task and kind this run, keyed `<task> <kind>`. */
  private readonly summaryTexts = new Map<string, string>();
  /** The topics and occurrences given a task that asks the planner's question first, this run. */
  private readonly asked = new Set<string>();

  private constructor(settings: Settings, deps: Deps, release: () => void, plugin: string) {
    this.settings = settings;
    this.deps = deps;
    this.release = release;
    this.plugin = plugin;
    this.redact = redactor(deps.credential.secret);
    this.store = new StateStore(join(settings.home, "agg"), this.redact, () =>
      Math.floor(deps.nowMs() / 1000),
    );
    this.board = new BoardCommand(deps.run, settings.boardCommand, settings.home, deps.env);
    this.tagger = new Tagger(settings.home, this.board, deps.nowMs);
    this.git = new Git(deps.run, deps.env);
    this.watches = new Watches({
      agg: this.store.agg,
      save: (file) => this.store.writeWatches(file),
      log: (line) => this.log(line),
      now: () => isoTime(deps.nowMs()),
    });
    this.words = new PlanWords({
      home: settings.home,
      board: this.board,
      store: this.store,
      redact: this.redact,
      log: (line) => this.log(line),
      nowMs: deps.nowMs,
      current: (topic) => this.current(topic),
    });
    this.step = new ScheduleStep({
      board: this.board,
      store: this.store,
      log: (line) => this.log(line),
      nowMs: deps.nowMs,
      current: (topic) => this.current(topic),
      live: (topic) => this.liveTopic(topic),
      ids: () => [...this.tasks.keys(), ...this.queued.map((entry) => entry.id)],
      reported: (id) => hasSummary(settings.home, id, "report"),
    });
  }

  /**
   * Checks the settings and the plugin, takes the lock, sets the home up,
   * starts the board, and reconciles.
   */
  static async start(settings: Settings, deps: Deps): Promise<Supervisor> {
    if (deps.credential.secret === "") throw new Error("claude-agg: no credential; nothing starts");
    const checked = checkSettings(settings, deps.realPath, deps.env.HOME);
    const plugin = checkPlugin(deps.pluginDir);
    checkPluginPlace(plugin, [
      ["the board home", checked.home],
      ["the worktree root", checked.worktreeRoot],
      ...Object.entries(checked.repos).map(
        ([name, repo]) => [`repo ${name}`, deps.realPath(repo.path)] as const,
      ),
    ]);
    const release = takeLock(checked.worktreeRoot, deps.pid, deps.isAlive);
    const supervisor = new Supervisor(checked, deps, release, plugin);
    try {
      supervisor.store.setUp();
      mkdirSync(join(checked.worktreeRoot, PLANNER_DIR), { recursive: true, mode: 0o700 });
      const problem = await supervisor.board.ensureRunning();
      if (problem !== undefined) supervisor.log(`the board is not running: ${problem}`);
      await supervisor.reconcile();
    } catch (error) {
      release();
      throw error;
    }
    return supervisor;
  }

  /** The board home, as checkSettings resolved it. */
  get home(): string {
    return this.settings.home;
  }

  log(line: string): void {
    this.deps.log(this.redact(line));
  }

  /** Gives the lock back. Sessions still running keep running until they end. */
  close(): void {
    this.release();
  }

  /**
   * Stops for good: starts nothing more, aborts every running session and
   * waits for each to wind down, then gives the lock back. A task whose
   * worker was cut off stays working in tasks.json, so the next start finds
   * it paused (reconcile), its worktree and session kept.
   */
  async stop(): Promise<void> {
    this.stopping = true;
    for (const abort of this.aborts) abort.abort();
    await this.idle();
    this.release();
  }

  /** A new session's abort controller, aborted by stop(). */
  private sessionAbort(): AbortController {
    const abort = new AbortController();
    this.aborts.add(abort);
    if (this.stopping) abort.abort();
    return abort;
  }

  /** Resolves once no session runs and none is left to start. */
  async idle(): Promise<void> {
    while (this.live.size > 0 || this.chores.size > 0) {
      await Promise.all([...[...this.live.values()].map((entry) => entry.done), ...this.chores]);
    }
  }

  /** What the supervisor's state says now: for tests and the captain's view. */
  snapshot(): { tasks: Map<string, TaskEntry>; queued: PlannedTask[]; running: Slot[] } {
    const running = [...this.live].map(([id, entry]) => ({ id, topic: entry.topic }));
    return { tasks: new Map(this.tasks), queued: [...this.queued], running };
  }

  private saveTasks(): void {
    this.store.writeTasks(this.tasks);
  }

  private saveQueued(): void {
    this.store.writeQueued([...this.queued, ...this.watches.queued], this.unplanned.stored());
  }

  private task(id: string): TaskEntry {
    const task = this.tasks.get(id);
    if (task === undefined) throw new Error(`no task ${id} in tasks.json`);
    return task;
  }

  private setState(id: string, state: TaskEntry["state"], text: string): void {
    const task = this.task(id);
    task.state = state;
    task.detail = this.redact(text);
    this.saveTasks();
    this.store.appendLedger({ event: "task.status", task: id, state, text: task.detail });
  }

  // --- start -----------------------------------------------------------------

  private async reconcile(): Promise<void> {
    this.tasks = this.store.readTasks();
    this.holds = this.store.readHolds();
    const queued = this.watches.load(this.store.readQueued());
    this.queued = queued.filter((entry) => !this.tasks.has(entry.id));
    const waiting = new Set(this.store.readInbox().map(({ file }) => file));
    this.unplanned = new Unplanned(this.store.readUnplanned(), waiting);
    for (const [id, task] of this.tasks) {
      if (task.state === "working") this.setState(id, "paused", DETAIL.restarted);
    }
    await this.reconcileWorktrees();
    for (const [id, task] of this.tasks) {
      const ended = task.state === "failed" || (task.state === "done" && !task.pr_url);
      if (ended && task.worktree !== undefined) await this.cleanUp(id);
    }
    this.quota = this.openQuotaStop();
    await this.tellLostTries();
    this.saveTasks();
    this.saveQueued();
  }

  /** Puts right what the topics say of planners the last supervisor was killed under. */
  private async tellLostTries(): Promise<void> {
    try {
      const board = readBoard(this.settings.home);
      this.merged = board.topics.merged;
      const found = lostTries(this.readInboxItems(), this.unplanned, board, this.deps.nowMs());
      await tellLostTries(found, {
        unplanned: this.unplanned,
        words: this.words,
        log: (line) => this.log(line),
      });
    } catch (error) {
      this.log(
        `the topics are not told of planners cut off by a kill: ${(error as Error).message}`,
      );
    }
  }

  /** The quota stop an open quota hold of the last run still says, or null. */
  private openQuotaStop(): Quota | null {
    for (const [id, hold] of this.holds) {
      if (hold.state !== "open" || hold.title !== QUOTA_HOLD.title) continue;
      const until = Date.parse(hold.hold_until ?? "");
      return { untilMs: Number.isNaN(until) ? this.deps.nowMs() + QUOTA_WAIT_MS : until, hold: id };
    }
    return null;
  }

  /** Every worktree git lists in the settings' repositories, or undefined when a list fails. */
  private async listedWorktrees(): Promise<Set<string> | undefined> {
    const listed = new Set<string>();
    for (const repo of Object.values(this.settings.repos)) {
      const paths = await this.git.worktrees(repo.path);
      if (paths === undefined) {
        this.log(`git worktree list failed in ${repo.path}; worktrees are left as they are`);
        return undefined;
      }
      for (const path of paths) listed.add(path);
    }
    return listed;
  }

  private async reconcileWorktrees(): Promise<void> {
    const listed = await this.listedWorktrees();
    if (listed === undefined) return;
    const known = new Set<string>();
    for (const [id, task] of this.tasks) {
      if (task.worktree === undefined) continue;
      if (listed.has(task.worktree)) {
        known.add(task.worktree);
        continue;
      }
      this.log(`task ${id}: its worktree ${task.worktree} is gone`);
      delete task.worktree;
    }
    for (const path of listed) {
      if (path.startsWith(`${this.settings.worktreeRoot}/`) && !known.has(path)) {
        this.log(`worktree ${path} belongs to no task; it is left as it is`);
      }
    }
  }

  // --- each pass -------------------------------------------------------------

  /**
   * One pass: clears the quota stop when it is over, takes the captain's
   * actions from the inbox, then starts what may start.
   */
  tick(): void {
    if (this.stopping) return;
    this.clearQuota();
    let board: Board;
    try {
      board = readBoard(this.settings.home);
    } catch (error) {
      this.log(`cannot read the board's files: ${(error as Error).message}`);
      return;
    }
    this.merged = board.topics.merged;
    this.boardNow = board;
    this.schedules = board.schedules;
    this.takeInbox();
    this.makeUps = this.step.takeNotices(this.openNotices(), board.schedules);
    const work = this.scheduleWork();
    this.step.close(work.close);
    this.dropQueued(work.drop);
    const order = dispatchOrder(board, this.deps.nowMs());
    const entries = new Map(order.order.map((entry) => [entry.topic, entry]));
    this.nudgePass = this.takeNudges(entries);
    const candidates = this.candidates(order.order, (id) => followMerges(board.topics.merged, id));
    const decision = schedule({
      running: this.slots(),
      candidates,
      status: this.statusOf(board, entries),
      quotaUntil: this.quota === null ? null : isoTime(this.quota.untilMs),
      reserved: work.reserved,
    });
    for (const candidate of decision.start)
      this.launch(candidate, this.withEntries(board, entries));
    this.writeWaiting(decision.waiting);
  }

  /** The schedule notices to act on: none of a make-up that waits for its next try. */
  private openNotices(): Sorted["schedule"] {
    return this.sorted.schedule.filter((item) => this.mayPlan([item]));
  }

  /** Whether a planner may start now for these inbox files. */
  private mayPlan(items: readonly InboxItem[]): boolean {
    const files = items.map((item) => item.file);
    return this.unplanned.due(files, this.deps.nowMs());
  }

  private slots(): Slot[] {
    return [...this.live].map(([id, { topic, occurrence }]) =>
      occurrence === undefined ? { id, topic } : { id, topic, occurrence },
    );
  }

  /**
   * How each candidate stands: an occurrence's plan or fresh work by the
   * occurrence's phase; a make-up, or schedule work already started (held or
   * paused), while its topic is live; anything else by its topic's place.
   */
  private statusOf(
    board: Board,
    entries: ReadonlyMap<string, OrderEntry>,
  ): (candidate: Candidate) => TopicStatus {
    const later = new Set(board.topics.queues.later.map((id) => this.current(id)));
    const nowMs = this.deps.nowMs();
    const status: StatusRules = {
      phase: (key: string) => PHASE_STATUS[occurrencePhase(board.schedules, key, nowMs)],
      live: (topic: string): TopicStatus => (this.liveTopic(topic) ? "dispatchable" : "gone"),
      topic: (topic: string): TopicStatus => {
        if (entries.has(topic)) return "dispatchable";
        return later.has(topic) ? "later" : "gone";
      },
    };
    return (candidate) => this.candidateStatus(candidate, status);
  }

  private candidateStatus(candidate: Candidate, status: StatusRules): TopicStatus {
    if (candidate.id.startsWith(PLAN_PREFIX)) {
      if (candidate.occurrence !== undefined) return status.phase(candidate.occurrence);
      return this.makeUps.has(candidate.topic)
        ? status.live(candidate.topic)
        : status.topic(candidate.topic);
    }
    const work = this.workRef(candidate.id, candidate.topic);
    if (work === undefined) return status.topic(candidate.topic);
    const fresh = !work.makeUp && !this.tasks.has(candidate.id);
    return fresh ? status.phase(work.key) : status.live(candidate.topic);
  }

  /** The order's entries, plus one for each live topic of schedule work outside the order. */
  private withEntries(
    board: Board,
    entries: ReadonlyMap<string, OrderEntry>,
  ): ReadonlyMap<string, OrderEntry> {
    const all = new Map(entries);
    for (const topic of this.scheduleWorkTopics()) {
      if (all.has(topic)) continue;
      const entry = topicEntry(board, topic, "schedule work outside the order");
      if (entry !== undefined) all.set(topic, entry);
    }
    return all;
  }

  // --- schedules -----------------------------------------------------------------

  /** The topics of make-ups, running sessions, and the tasks and queued tasks of occurrences. */
  private scheduleWorkTopics(): string[] {
    const tags = this.store.readTags();
    const tasks = [...this.tasks.keys()]
      .filter((id) => workOf(id) !== undefined)
      .map((id) => this.current(tags.get(id) ?? ""));
    const queued = this.queued
      .filter((entry) => workOf(entry.id) !== undefined)
      .map((entry) => this.current(entry.topic_hint));
    const live = [...this.live.values()].map((entry) => entry.topic);
    return [...this.makeUps.keys(), ...live, ...tasks, ...queued];
  }

  /** Whether `topic` (merges followed) is live on the board as the last pass read it. */
  private liveTopic(topic: string): boolean {
    const now = this.current(topic);
    const board = this.boardNow;
    return board !== undefined && board.topics.topics.has(now) && !board.archived.has(now);
  }

  /**
   * The occurrence work the id names, when its schedule is in the file and
   * on that topic (merges followed); undefined for any other task, so a topic
   * that happens to be named like an occurrence is never taken for one.
   */
  private workRef(id: string, topic: string): WorkRef | undefined {
    const ref = workOf(id);
    if (ref === undefined) return undefined;
    const series = this.schedules.series.get(ref.key.split(":")[0] ?? "");
    return series !== undefined && this.current(series.topic) === topic ? ref : undefined;
  }

  /** The key of the occurrence a candidate works for, when it is an occurrence's own work. */
  private occurrenceOf(id: string, topic: string): { occurrence?: string } {
    const ref = this.workRef(id, topic);
    return ref === undefined || ref.makeUp ? {} : { occurrence: ref.key };
  }

  private scheduleWork(): ScheduleWork {
    const tags = this.store.readTags();
    const tasks = new Map(
      [...this.tasks]
        .filter(([id]) => this.workRef(id, this.current(tags.get(id) ?? "")) !== undefined)
        .map(([id, task]) => [id, task.state]),
    );
    const queued = this.queued
      .filter((entry) => this.workRef(entry.id, this.current(entry.topic_hint)) !== undefined)
      .map((entry) => entry.id);
    const live = new Set([...this.live.values()].flatMap((entry) => entry.occurrence ?? []));
    const prs = new Map(
      [...this.tasks].flatMap(([id, task]) =>
        task.pr_url == null ? [] : [[id, task.pr_url] as const],
      ),
    );
    return scheduleWork({
      schedules: this.schedules,
      nowMs: this.deps.nowMs(),
      tasks,
      prs,
      queued,
      live,
      planned: this.plannedFor,
      usable: (topic) => this.liveTopic(topic),
    });
  }

  /** Takes queued work off the queue whose occurrence ended before it started. */
  private dropQueued(ids: readonly string[]): void {
    if (ids.length === 0) return;
    const drop = new Set(ids);
    for (const id of ids)
      this.log(`${id}: its occurrence ended before it started; taken off the queue`);
    this.queued = this.queued.filter((entry) => !drop.has(entry.id));
    this.saveQueued();
  }

  /** Whether an occurrence still needs its planner: no work of it exists or was planned this run. */
  private needsPlan(key: string): boolean {
    if (this.plannedFor.has(key)) return false;
    const ids = [...this.tasks.keys(), ...this.queued.map((entry) => entry.id)];
    return !ids.some((id) => {
      const ref = workOf(id);
      return ref !== undefined && !ref.makeUp && ref.key === key;
    });
  }

  // --- the captain's actions ---------------------------------------------------

  private current(topic: string): string {
    return followMerges(this.merged, topic);
  }

  /** The topic a task is under now: its last tag, merges followed. */
  private topicOf(id: string): string {
    return this.current(this.store.readTags().get(id) ?? "");
  }

  private readInboxItems(): InboxItem[] {
    const items: InboxItem[] = [];
    for (const { file, text } of this.store.readInbox()) {
      const item = parseInboxFile(file, text);
      if (item !== undefined) items.push(item);
      else {
        this.log(`inbox/${file} is not an action deliver landed; moved to inbox/handled/`);
        this.store.retireInbox(file);
      }
    }
    return items;
  }

  private readTodoItems(): ReadonlyMap<string, TodoItem> {
    try {
      return readTodos(this.settings.home);
    } catch (error) {
      this.log(`cannot read the board's todos: ${(error as Error).message}`);
      return new Map();
    }
  }

  /** The running worker on `topic` whose session takes input now. */
  private liveWorkerOn(topic: string): string | undefined {
    for (const [id, entry] of this.live) {
      if (entry.topic === topic && this.streams.get(id)?.open === true) return id;
    }
    return undefined;
  }

  /** The inbox items still to sort: neither passed to a running session nor planned. */
  private openItems(): InboxItem[] {
    return this.readInboxItems().filter(
      (item) => !this.pushed.has(item.file) && !this.movePlanned(item.file),
    );
  }

  /** Moves `file` when its plan is taken already; whether it is. */
  private movePlanned(file: string): boolean {
    const planned = this.unplanned.isPlanned(file);
    if (planned && this.retireLogged(file)) this.unplanned.forget(file);
    return planned;
  }

  /** Sorts the inbox, and does now what needs no session: retire, close holds, push input. */
  private takeInbox(): void {
    this.todoItems = this.readTodoItems();
    this.sorted = sortInbox(this.openItems(), {
      tasks: this.tasks,
      holds: this.holds,
      current: (topic) => this.current(topic),
      liveWorkerOn: (topic) => this.liveWorkerOn(topic),
      takesInput: (task) => this.streams.get(task)?.open === true,
      quotaTitle: QUOTA_HOLD.title,
    });
    this.hideOffered();
    for (const { item, log } of this.sorted.retire) {
      if (log !== undefined) this.log(log);
      this.store.retireInbox(item.file);
    }
    for (const item of this.sorted.close) this.closeAnswered(item);
    for (const { task, item } of this.sorted.push) this.pushInput(task, item);
    for (const item of this.sorted.gaps) this.fillGap(item);
  }

  /** Leaves out the messages a planner running now was given. */
  private hideOffered(): void {
    for (const [topic, messages] of this.sorted.messages) {
      const fresh = messages.filter((item) => !this.offered.has(item.file));
      if (fresh.length === 0) this.sorted.messages.delete(topic);
      else this.sorted.messages.set(topic, fresh);
    }
  }

  // --- the board's nudges and missing summaries --------------------------------

  /** Judges the nudges' cards: logs those that need nothing, retires settled files. */
  private takeNudges(entries: ReadonlyMap<string, OrderEntry>): NudgePass {
    const pass = this.nudges.pass(this.sorted.nudges, {
      task: (id) => taskBlock(this.tasks.get(id), this.holds.get(id), this.live.has(id)),
      topic: (id) => this.topicBlock(this.current(id), entries),
    });
    for (const line of pass.logs) this.log(line);
    this.retireNudges(pass.retire);
    return pass;
  }

  /** Moves settled nudge files to inbox/handled/; one that does not move is tried next pass. */
  private retireNudges(files: readonly string[]): void {
    for (const file of files) {
      try {
        this.store.retireInbox(file);
        this.nudges.forget(file);
      } catch (error) {
        this.log(`inbox/${file} was handled but not moved: ${(error as Error).message}`);
      }
    }
  }

  /** Why a nudged topic is not handed to the planner, or undefined when it is. */
  private topicBlock(topic: string, entries: ReadonlyMap<string, OrderEntry>): string | undefined {
    const entry = entries.get(topic);
    if (entry === undefined) return NUDGE_WHY.notDispatchable;
    if (entry.occurrence !== null) return NUDGE_WHY.occurrence;
    if ([...this.live.values()].some((slot) => slot.topic === topic)) return NUDGE_WHY.busy;
    const messages = this.sorted.messages.get(topic);
    if (messages !== undefined && !this.mayPlan(messages)) return MESSAGES_WAIT;
    const tasks = this.topicTasks(topic);
    if (tasks.some((task) => !ENDED_STATES.has(task.state))) return NUDGE_WHY.openWork;
    return tasks.some((task) => couldNotStart(task.detail)) ? WAITS_FOR_USER : undefined;
  }

  /** Whether a nudge hands `topic` (merges followed) to the planner this pass. */
  private nudgedTopic(topic: string): boolean {
    return [...this.nudgePass.plan].some((id) => this.current(id) === topic);
  }

  /** Settles the nudges that named `topic`, now that its planner starts; whether there were any. */
  private settleTopicNudges(topic: string): boolean {
    const ids = [...this.nudgePass.plan].filter((id) => this.current(id) === topic);
    for (const id of ids) {
      this.retireNudges(this.nudges.settle({ kind: "topic", id }));
      this.log(`stall.nudge: topic ${id}: handed to the planner`);
    }
    return ids.length > 0;
  }

  /** Writes a summary the board says it never got, once per notice; then its file goes. */
  private fillGap(item: GapItem): void {
    if (this.gapsTaken.has(item.file)) return;
    this.gapsTaken.add(item.file);
    const work = this.writeGap(item.gap)
      .catch((error: unknown) =>
        this.log(`summary.missing: task ${item.gap.task}: ${(error as Error).message}`),
      )
      .then(() => void this.retireLogged(item.file));
    this.addChore(work);
  }

  /** Has idle() wait for `work`, which never rejects. */
  private addChore(work: Promise<void>): void {
    const chore = work.then(() => void this.chores.delete(chore));
    this.chores.add(chore);
  }

  private async writeGap({ task, kind }: SummaryGap): Promise<void> {
    const text = this.gapText(task, kind);
    if (typeof text !== "string") {
      this.log(`summary.missing: task ${task}: ${text.why}; not written`);
      return;
    }
    const problem = await this.board.summary(task, kind, this.redact(text));
    this.log(
      problem === undefined
        ? `summary.missing: task ${task}: its ${kind} summary was written again`
        : `summary.missing: task ${task}: the ${kind} summary was not stored: ${problem}`,
    );
  }

  /** The text the gap gets: the one written this run, else one built from tasks.json. */
  private gapText(task: string, kind: GapKind): string | { why: string } {
    const entry = this.tasks.get(task);
    if (entry === undefined) return { why: NUDGE_WHY.unknown };
    const written = this.summaryTexts.get(`${task} ${kind}`);
    if (written !== undefined) return written;
    const pr = entry.pr_url ?? "";
    if (pr === "") return { why: "no summary text this run and no PR in tasks.json" };
    return kind === "ready" ? `${TEXT.ready}：${pr}` : landedText(pr);
  }

  /** The captain answered a hold that was a question only: it closes, and nothing resumes. */
  private closeAnswered(item: InboxItem & { kind: "answer" }): void {
    const answer = this.currentAnswer(item.task);
    if (answer !== undefined) {
      this.closeHold(item.task, answer.id);
      this.log(`task ${item.task}: the user answered ${answer.label || answer.answer}`);
    }
    this.store.retireInbox(item.file);
    this.proposeClose(item.task).catch((error: unknown) =>
      this.log(`task ${item.task}: no close proposal: ${(error as Error).message}`),
    );
  }

  /** Hands a message or direct to the running session; the inbox file goes once it is taken. */
  private pushInput(task: string, item: InboxItem & { kind: "message" | "direct" }): void {
    const stream = this.streams.get(task);
    const taken = () => {
      this.pushed.delete(item.file);
      this.log(`task ${task}: passed the user's ${item.kind} on to its running session`);
      try {
        this.store.retireInbox(item.file);
      } catch (error) {
        this.log(`inbox/${item.file} was passed on but not moved: ${(error as Error).message}`);
      }
      if (this.unplanned.forget(item.file)) this.addChore(this.words.takeDown(this.topicOf(task)));
    };
    this.pushed.set(item.file, task);
    if (stream?.push(livePrompt(item.kind, item.text), taken) !== true)
      this.pushed.delete(item.file);
  }

  /**
   * Moves an inbox file to inbox/handled/, logging a failure once instead of throwing.
   *
   * Returns:
   *   Whether it moved.
   */
  private retireLogged(file: string): boolean {
    try {
      this.store.retireInbox(file);
      return true;
    } catch (error) {
      if (!this.unmoved.has(file))
        this.log(`inbox/${file} was handled but not moved: ${(error as Error).message}`);
      this.unmoved.add(file);
      return false;
    }
  }

  /** Forgets what was pushed into `task`'s session and not taken: it waits in the inbox. */
  private releasePushed(task: string): void {
    for (const [file, owner] of this.pushed) if (owner === task) this.pushed.delete(file);
  }

  /** What the captain did that resumes `id`'s session now, or undefined. */
  private resumeOf(id: string): Resume | undefined {
    const task = this.stopped(id);
    if (task === undefined) return undefined;
    const files = this.sorted.inputs.get(id) ?? [];
    const answer = this.answerOf(id, files);
    if (answer === undefined && this.waitsForAnswer(id)) return undefined;
    const directs = files.flatMap((item) => (item.kind === "direct" ? [item.text] : []));
    const input: ResumeInput = {
      quota: this.resumable(id),
      directs,
      nudged: this.nudgePass.resume.has(id),
    };
    const todos = this.todoInput(id, task, files);
    if (answer !== undefined) input.answer = answer.text;
    if (todos !== undefined) input.todos = todos;
    const detail = resumeDetail(input);
    if (detail === undefined) return undefined;
    const why = detail === DETAIL.nudged ? DETAIL.afterNudge : undefined;
    return { input, detail, why, files, answerId: answer?.id };
  }

  /**
   * Whether `id` waits on the answer to its worker's question: then only
   * the answer resumes it, and directs and todo notices wait with it.
   */
  private waitsForAnswer(id: string): boolean {
    const hold = this.holds.get(id);
    return (
      hold?.state === "open" && hold.on_answer === "release" && hold.title !== QUOTA_HOLD.title
    );
  }

  /** The task when it has a session that is not running and has not ended, else undefined. */
  private stopped(id: string): TaskEntry | undefined {
    const task = this.tasks.get(id);
    if (task === undefined || this.live.has(id)) return undefined;
    return task.state === "done" || task.state === "failed" ? undefined : task;
  }

  /**
   * The answer in answers/ to the question `id`'s open hold asks now. An
   * answer to another question (one the hold no longer asks) is moved to
   * answers/handled/ with a log line, so it can never answer the new one.
   */
  private currentAnswer(id: string) {
    const hold = this.holds.get(id);
    const answer = this.store.readAnswer(id);
    if (hold === undefined || answer === undefined) return undefined;
    const asked = createHash("sha256").update(hold.question).digest("hex");
    if (answer.questionSha256 === asked) return answer;
    this.log(`task ${id}: an answer to an earlier question was set aside`);
    this.store.retireAnswer(id, answer.id);
    return undefined;
  }

  /** The captain's answer to the task's open hold, when an answer among `files` is waiting. */
  private answerOf(id: string, files: readonly InboxItem[]) {
    const hold = this.holds.get(id);
    if (hold === undefined || !files.some((item) => item.kind === "answer")) return undefined;
    const answer = this.currentAnswer(id);
    if (answer === undefined) return undefined;
    const { title, question } = hold;
    return { id: answer.id, text: { title, question, answer: answer.answer, label: answer.label } };
  }

  /**
   * The 要你動手 items that resume a task waiting on them: once the captain
   * claimed or dropped one and none of its items is still to do.
   */
  private todoInput(id: string, task: TaskEntry, files: readonly InboxItem[]) {
    const notices = files.flatMap((item) => (item.kind === "notice" ? [item] : []));
    if (notices.length === 0 || !(task.detail ?? "").startsWith(TEXT_PREFIX.todos))
      return undefined;
    const mine = [...this.todoItems].filter(([, item]) => item.ref === id);
    if (mine.some(([, item]) => item.state === "open" || item.state === "rejected"))
      return undefined;
    const claimed = mine
      .filter(([, item]) => item.state === "claimed")
      .map(([itemId, item]) => ({ id: itemId, title: item.title }));
    const dropped = notices
      .filter((notice) => notice.event === "todo.closed" && notice.item !== null)
      .map((notice) => ({ id: notice.item?.id ?? "", title: notice.item?.title ?? "" }));
    return { claimed, dropped };
  }

  /**
   * Paused tasks to resume, then planned tasks by topic order, then topics to
   * plan: occurrences that are open first, then make-ups, then the rest.
   */
  private candidates(order: readonly OrderEntry[], current: (id: string) => string): Candidate[] {
    const tags = this.store.readTags();
    const rank = new Map(order.map((entry, index) => [entry.topic, index]));
    const resume = [...this.tasks]
      .filter(([id]) => this.resumeOf(id) !== undefined)
      .map(([id]) => ({ id, topic: current(tags.get(id) ?? "") }))
      .map((slot) => ({ ...slot, ...this.occurrenceOf(slot.id, slot.topic) }));
    const planned = this.queued
      .filter((entry) => !this.tasks.has(entry.id))
      .map((entry) => ({ id: entry.id, topic: current(entry.topic_hint) }))
      .map((slot) => ({ ...slot, ...this.occurrenceOf(slot.id, slot.topic) }))
      .toSorted(
        (a, b) => (rank.get(a.topic) ?? order.length) - (rank.get(b.topic) ?? order.length),
      );
    const busy = new Set([
      ...[...tags].filter(([id, topic]) => id !== planWordId(topic)).map(([, id]) => current(id)),
      ...planned.map((entry) => entry.topic),
      ...this.planned,
    ]);
    const ready = (topic: string) => {
      if (this.nudgedTopic(topic)) return true;
      const messages = this.sorted.messages.get(topic);
      return messages === undefined ? !busy.has(topic) : this.mayPlan(messages);
    };
    const due = order.flatMap((entry) =>
      entry.occurrence !== null && this.needsPlan(entry.occurrence.key)
        ? [{ id: planId(entry.topic), topic: entry.topic, occurrence: entry.occurrence.key }]
        : [],
    );
    const makeUps = [...this.makeUps.keys()].map((topic) => ({ id: planId(topic), topic }));
    const ordinary = order
      .filter((entry) => entry.occurrence === null)
      .filter((entry) => ready(entry.topic))
      .map((entry) => ({ id: planId(entry.topic), topic: entry.topic }));
    const toPlan = [...due, ...makeUps, ...ordinary].filter((entry) => !this.live.has(entry.id));
    return [...resume, ...planned, ...toPlan];
  }

  /** Whether `id` is a task the quota stopped, to resume once it clears. */
  private resumable(id: string): boolean {
    const task = this.tasks.get(id);
    return task?.state === "paused" && (task.detail ?? "").startsWith(TEXT.quota);
  }

  /**
   * Writes why each planned task waits. One that waits only for a free place
   * says `turn: true`: the supervisor starts it by itself once one frees, so
   * the board times it as ready to run (Q1), not as stopped.
   */
  private writeWaiting(waiting: ReadonlyMap<string, string>): void {
    let changed = false;
    for (const entry of this.queued) {
      const hold = waiting.get(entry.id) ?? null;
      const turn = hold === WAIT.full;
      if ((entry.hold ?? null) === hold && (entry.turn === true) === turn) continue;
      entry.hold = hold;
      if (turn) entry.turn = true;
      else delete entry.turn;
      changed = true;
    }
    if (changed) this.saveQueued();
  }

  /**
   * Starts one candidate. One whose topic has no entry in the dispatch order
   * is skipped, not started: starting it would end at once and start the next
   * pass, again and again.
   */
  private launch(candidate: Candidate, entries: ReadonlyMap<string, OrderEntry>): void {
    const entry = entries.get(candidate.topic);
    if (entry === undefined) {
      this.log(
        `${candidate.id}: its topic ${candidate.topic} is not in the dispatch order; not started`,
      );
      return;
    }
    let done: Promise<void>;
    const resume = this.resumeOf(candidate.id);
    if (candidate.id.startsWith(PLAN_PREFIX)) {
      done = this.startPlan(candidate, entry);
    } else if (resume !== undefined) {
      done = this.runTask(candidate.id, this.resume(candidate.id, resume));
    } else if (this.tasks.has(candidate.id)) {
      this.log(`${candidate.id} is already a task; not started again`);
      return;
    } else {
      done = this.runTask(candidate.id, this.dispatch(candidate.id, candidate.topic, entry));
    }
    const tracked = done
      .catch((error: unknown) => this.log(`${candidate.id}: ${(error as Error).message}`))
      .finally(() => {
        this.live.delete(candidate.id);
        try {
          this.tick();
        } catch (error) {
          this.log(`the pass after ${candidate.id} failed: ${(error as Error).message}`);
        }
      });
    const { occurrence } = candidate;
    this.live.set(
      candidate.id,
      occurrence === undefined
        ? { topic: candidate.topic, done: tracked }
        : { topic: candidate.topic, occurrence, done: tracked },
    );
  }

  /** Starts a planner; for an occurrence, takes it first if nothing took it yet. */
  private startPlan(candidate: Candidate, entry: OrderEntry): Promise<void> {
    const purpose = this.planFor(candidate);
    let nudged = false;
    if (purpose === undefined) {
      this.planned.add(candidate.topic);
      nudged = this.settleTopicNudges(candidate.topic);
    } else if (!purpose.ref.makeUp)
      this.step.takeIfOpen(purpose.ref.key, this.schedules, NOTE.takeDue);
    const messages = this.sorted.messages.get(candidate.topic) ?? [];
    return this.plan({ entry, messages, purpose, nudged, own: ownFiles(purpose, messages) });
  }

  /** What a plan candidate plans for: its occurrence, the topic's make-up, or undefined. */
  private planFor(candidate: Candidate): PlanFor | undefined {
    const key = candidate.occurrence;
    if (key !== undefined) {
      const at = this.schedules.occurrences.get(key)?.at ?? "";
      return { ref: { key, makeUp: false }, at, makeUp: undefined };
    }
    const makeUp = this.makeUps.get(candidate.topic);
    if (makeUp === undefined) return undefined;
    return { ref: { key: makeUp.key, makeUp: true }, at: makeUp.item.schedule.at, makeUp };
  }

  // --- the planner -------------------------------------------------------------

  /** The `apiKeySource` every session's start message must name. */
  private apiKeySource(): string {
    return AUTH_SOURCE[this.deps.credential.mode];
  }

  private sessionContext(
    defaultBranch: string | null,
    abort: AbortController,
    tmpdir: string,
  ): SessionContext {
    return {
      model: this.settings.model,
      env: this.deps.env,
      credential: this.deps.credential,
      credentialFile: this.settings.credentialFile,
      readPaths: this.settings.readPaths,
      plugin: this.plugin,
      tmpdir,
      platform: process.platform,
      abortController: abort,
      guard: {
        home: this.settings.home,
        port: this.settings.port,
        defaultBranch,
        realPath: this.deps.realPath,
        userHome: this.deps.env.HOME,
      },
    };
  }

  /** Removes a folder of a session that has ended; one that stays is logged. */
  private removeDir(dir: string): void {
    removeSessionDir(dir, (line) => this.log(line));
  }

  /** The topic's tasks and queued tasks, as the planner sees them. */
  private topicTasks(
    topic: string,
  ): { id: string; title: string; state: string; detail: string }[] {
    const tasks = [...this.tasks]
      .filter(([id]) => this.topicOf(id) === topic)
      .map(([id, task]) => ({
        id,
        title: task.title ?? "",
        state: task.state,
        detail: task.detail ?? "",
      }));
    const queued = this.queued
      .filter((entry) => this.current(entry.topic_hint) === topic)
      .map((entry) => ({
        id: entry.id,
        title: entry.title,
        state: "queued",
        detail: entry.hold ?? "",
      }));
    return [...tasks, ...queued];
  }

  /** Runs one planner and takes what came of it: its plan, or its failure. */
  private async plan(job: PlanJob): Promise<void> {
    for (const item of job.messages) this.offered.add(item.file);
    const undo = this.unplanned.mark(job.own);
    const tries = this.unplanned.begin(job.own, this.deps.nowMs());
    const end = await this.planEnd(job);
    for (const item of job.messages) this.offered.delete(item.file);
    if (end.kind === "planned") await this.planTaken(job, end);
    else if (end.kind === "failed") await this.planFailed(job, tries, end.why);
    else {
      undo();
      this.saveQueuedLogged();
    }
  }

  /**
   * How `job`'s session ended. Its try is written down before it starts, and
   * none starts when that fails. Whatever throws on the way is a failure.
   */
  private async planEnd(job: PlanJob): Promise<PlanEnd> {
    try {
      this.saveQueued();
      const report = await this.runPlanner(job);
      return this.stopping ? { kind: "cutOff" } : this.takePlan(job, report);
    } catch (error) {
      return { kind: "failed", why: whyThrew(error) };
    }
  }

  private async runPlanner(job: PlanJob): Promise<SessionReport> {
    const tmpdir = sessionTmpdir(this.deps.tmpRoot);
    const abort = this.sessionAbort();
    try {
      const brief = this.plannerBrief(job.entry, job.messages, job);
      const prompt = new PromptStream(plannerPrompt(brief));
      const repos = Object.values(this.settings.repos).map((repo) => repo.path);
      const cwd = join(this.settings.worktreeRoot, PLANNER_DIR);
      const options = plannerOptions(cwd, repos, this.sessionContext(null, abort, tmpdir));
      const run = this.deps.query({ prompt, options });
      return await followSession(run, prompt, abort, {
        mode: SESSION_MODE,
        apiKeySource: this.apiKeySource(),
        tools: PLANNER_TOOLS,
        onStart: () => {},
      });
    } finally {
      this.removeDir(tmpdir);
      this.aborts.delete(abort);
    }
  }

  /** The plan is in the queue: its files move, the topic's word is put right, its hashtags go. */
  private async planTaken(job: PlanJob, end: PlanEnd & { kind: "planned" }): Promise<void> {
    for (const file of givenFiles(job)) this.movePlanned(file);
    const topic = this.current(job.entry.topic);
    if (end.queued === 0 && job.messages.length > 0) await this.words.say(topic, "report", NO_WORK);
    else await this.words.takeDown(topic);
    await this.retag(job.entry.topic, end.hashtags);
  }

  /** No plan came: what has another try waits in the inbox, and the topic says so. */
  private async planFailed(job: PlanJob, tries: number, why: PlanWhyNot): Promise<void> {
    const { entry, purpose } = job;
    this.notePlanned(purpose?.ref, "failed");
    const what = this.failedFor(job, tries);
    if (what.kind === "makeUp" && what.attempt.nextMs === null) this.unplanned.planned(job.own);
    this.saveQueuedLogged();
    for (const file of job.own) this.movePlanned(file);
    this.log(`planner for ${entry.topic} gave no usable plan (${why.log}); ${failedLog(what)}`);
    const word = failedWord(what, why.word, job.messages.length > 0);
    await this.words.say(this.current(entry.topic), "failed", word);
  }

  /** What the failed `job` was to plan, with its next try when it has one. */
  private failedFor({ entry, purpose, own }: PlanJob, tries: number): PlannedFor {
    const nowMs = this.deps.nowMs();
    if (purpose === undefined) {
      if (own.length === 0) return { kind: "topic" };
      return { kind: "messages", attempt: this.unplanned.failed(own, tries, nowMs, null) };
    }
    const { key } = purpose.ref;
    if (purpose.makeUp === undefined) return { kind: "occurrence", key };
    const { expiresAtMs } = purpose.makeUp.item.schedule;
    const attempt = this.unplanned.failed(own, tries, nowMs, expiresAtMs);
    return { kind: "makeUp", key, attempt, later: entry.queue === "later" };
  }

  private saveQueuedLogged(): void {
    try {
      this.saveQueued();
    } catch (error) {
      this.log(`queued.json was not written: ${(error as Error).message}`);
    }
  }

  private plannerBrief(
    entry: OrderEntry,
    messages: readonly (InboxItem & { kind: "message" })[],
    { purpose, nudged }: PlanWhy,
  ): PlannerBrief {
    const brief: PlannerBrief = {
      topic: { id: entry.topic, name: entry.name, goal: entry.goal, hashtags: entry.hashtags },
      repos: Object.keys(this.settings.repos),
      messages: messages.map((item) => item.text),
      tasks: this.topicTasks(entry.topic),
      vocabulary: hashtagList(this.boardNow ?? readBoard(this.settings.home)),
    };
    if (purpose !== undefined) {
      const { key, makeUp } = purpose.ref;
      brief.occurrence = { key, at: purpose.at, makeUp, ...noteOf(this.schedules, key) };
    }
    if (nudged) brief.nudged = true;
    return brief;
  }

  /** Takes a planner's plan into the queue, or says why there is none. */
  private takePlan(job: PlanJob, { end }: SessionReport): PlanEnd {
    const { entry, purpose } = job;
    if (end.kind === "quota") {
      this.planned.delete(entry.topic);
      this.stopForQuota(null, end.resetsAtMs);
      return { kind: "cutOff" };
    }
    const output = end.kind === "output" ? parsePlannerOutput(end.output) : undefined;
    if (output === undefined) return { kind: "failed", why: whyNoPlan(end) };
    const ref = purpose?.ref;
    const tasks = this.withAsk(entry, output, ref);
    const queued = this.queuePlanned(entry.topic, tasks, givenFiles(job), ref);
    if (output.question !== null) this.asked.add(askKey(entry, ref));
    if (queued === 0) this.notePlanned(ref, "nothing");
    return { kind: "planned", queued, hashtags: output.hashtags };
  }

  /**
   * The planner's tasks, one of them asking its question first, if it asked
   * one (ask-first.ts): once per topic, or per occurrence, this run.
   */
  private withAsk(
    entry: OrderEntry,
    output: PlannerOutput,
    ref: WorkRef | undefined,
  ): readonly AskedWork[] {
    const { question } = output;
    if (question === null) return output.tasks;
    if (this.asked.has(askKey(entry, ref))) {
      const why = "a task that asks first was planned this run";
      this.log(`planner for ${entry.topic} asked again: ${question.title}; ${why}`);
      return output.tasks;
    }
    return askFirst(question, output.tasks, entry, Object.keys(this.settings.repos));
  }

  /**
   * Sends the planner's hashtag changes for `planned`, the supervisor's own
   * topic id, with the merges the board has now followed (it may have been
   * merged while its planner ran), one at a time, in the planner's order, as
   * pickHashtags and the Tagger allow them; nothing more once stopping. What
   * is dropped or refused is logged, never tried again or spelled another way.
   */
  private async retag(planned: string, asks: readonly HashtagAsk[]): Promise<void> {
    if (asks.length === 0) return;
    let send: HashtagSend[];
    let topic = planned;
    try {
      const board = readBoard(this.settings.home);
      const { merged } = board.topics;
      topic = followMerges(merged, planned);
      const reverted = revertedChanges(this.settings.home, merged);
      const picked = pickHashtags(asks, { hashtags: board.hashtags, topic, merged, reverted });
      for (const line of picked.dropped) this.log(`planner for ${topic}: hashtag dropped: ${line}`);
      send = picked.send;
    } catch (error) {
      this.log(`planner for ${topic}: no hashtag sent: ${quoted((error as Error).message)}`);
      return;
    }
    for (const change of send) {
      if (this.stopping) return;
      await this.sendHashtag(topic, change);
    }
  }

  private async sendHashtag(topic: string, { change, name, opening }: HashtagSend): Promise<void> {
    const what = `${change === "add" ? "+" : "-"}${quoted(name)}${opening ? " (new)" : ""}`;
    try {
      const outcome = await this.tagger.change(topic, change, name, opening);
      if (outcome.sent) this.log(`planner for ${topic}: hashtag ${what} sent`);
      else this.log(`planner for ${topic}: hashtag ${what} not sent: ${quoted(outcome.reason)}`);
    } catch (error) {
      this.log(
        `planner for ${topic}: hashtag ${what} not sent: ${quoted((error as Error).message)}`,
      );
    }
  }

  /** Remembers, for this run, that an occurrence's planner gave no work. */
  private notePlanned(ref: WorkRef | undefined, how: "nothing" | "failed"): void {
    if (ref !== undefined && !ref.makeUp) this.plannedFor.set(ref.key, how);
  }

  /**
   * Puts the planner's tasks in the queue and notes, in the same write, that
   * `files` are planned, so they never are twice. When the write fails, the
   * queue and the notes are as they were.
   *
   * Returns:
   *   How many it queued.
   */
  private queuePlanned(
    topic: string,
    tasks: readonly AskedWork[],
    files: readonly string[],
    ref: WorkRef | undefined,
  ): number {
    const before = [...this.queued];
    const undo = this.unplanned.mark(files);
    try {
      const queued = this.addPlanned(topic, tasks, ref);
      this.unplanned.planned(files);
      this.saveQueued();
      return queued;
    } catch (error) {
      this.queued = before;
      undo();
      throw error;
    }
  }

  /**
   * Adds the planner's tasks for `topic` at the end of the queue, those for
   * known repositories, named after the occurrence when they are its work.
   *
   * Returns:
   *   How many it added.
   */
  private addPlanned(topic: string, tasks: readonly AskedWork[], ref: WorkRef | undefined): number {
    let queued = 0;
    for (const work of tasks) {
      if (this.settings.repos[work.repo] === undefined) {
        this.log(
          `planner for ${topic} named repo ${work.repo}, which is not in the settings; skipped`,
        );
        continue;
      }
      queued += 1;
      const id = ref === undefined ? this.nextId(topic) : this.nextWorkId(ref);
      if (work.ask !== undefined)
        this.log(`planner for ${topic} asked: ${work.ask.title}; ${id} asks it first`);
      this.queued.push({
        id,
        kind: work.kind,
        title: work.title,
        hold: null,
        captain: false,
        blockers: [],
        topic_hint: topic,
        repo: work.repo,
        prompt: work.prompt,
        ...(work.ask === undefined ? {} : { ask: work.ask }),
      });
    }
    return queued;
  }

  private nextId(topic: string): string {
    return this.firstUnused((n) => `${topic}-${n}`);
  }

  private nextWorkId(ref: WorkRef): string {
    return this.firstUnused((n) => workId(ref, n));
  }

  private firstUnused(name: (n: number) => string): string {
    const used = new Set([...this.tasks.keys(), ...this.queued.map((entry) => entry.id)]);
    for (const id of this.store.readTags().keys()) used.add(id);
    let n = 1;
    while (used.has(name(n))) n += 1;
    return name(n);
  }

  // --- a worker ----------------------------------------------------------------

  private repoOf(task: TaskEntry): RepoSetting {
    const repo = this.settings.repos[task.repo ?? ""];
    if (repo === undefined) throw new Error(`repo ${String(task.repo)} is not in the settings`);
    return repo;
  }

  /**
   * Waits for `id`'s worker and ends the task with what came of it. Whatever
   * throws before that came on the way to the session, which did not start;
   * it is not tried again. A supervisor that is stopping leaves the task as
   * it is, for its next start.
   */
  private async runTask(id: string, worker: Promise<TaskEnd | undefined>): Promise<void> {
    let end: TaskEnd | undefined;
    try {
      end = await worker;
    } catch (error) {
      this.log(`task ${id}: its session did not start: ${quoted((error as Error).message)}`);
      if (!this.stopping) end = endedAs(notStarted(error));
    }
    if (end !== undefined) await this.end(id, end.ending, end.costUsd);
  }

  /**
   * Claims a planned task: here first, so nothing that fails leaves it queued
   * too, then its tag, tasks.json and queued.json, then the worktree.
   */
  private async dispatch(
    id: string,
    topic: string,
    entry: OrderEntry,
  ): Promise<TaskEnd | undefined> {
    const planned = this.queued.find((item) => item.id === id);
    if (planned === undefined) return undefined;
    const repo = this.settings.repos[planned.repo];
    if (repo === undefined) {
      this.log(`task ${id}: repo ${planned.repo} is not in the settings; taken off the queue`);
      this.queued = this.queued.filter((item) => item.id !== id);
      this.saveQueued();
      return undefined;
    }
    const worktree = join(this.settings.worktreeRoot, id);
    const branch = `agg/${id}`;
    const task: TaskEntry = {
      kind: planned.kind,
      state: "working",
      detail: DETAIL.preparing,
      unstarted: true,
      title: planned.title,
      repo: planned.repo,
      branch,
      pr_url: null,
    };
    this.tasks.set(id, task);
    this.queued = this.queued.filter((item) => item.id !== id);
    this.store.appendTag(id, topic, isoTime(this.deps.nowMs()));
    this.saveTasks();
    this.saveQueued();
    this.store.appendLedger({ event: "task.dispatched", task: id, kind: planned.kind });
    task.worktree = worktree;
    this.saveTasks();
    const problem = await this.git.addWorktree(repo.path, worktree, branch, repo.base);
    if (problem !== undefined) {
      delete task.worktree;
      return endedAs(endingFailed(DETAIL.noWorktree(problem)));
    }
    const brief = {
      task: id,
      branch,
      scout: planned.kind === "scout",
      topic: { id: topic, name: entry.name, goal: entry.goal },
    };
    const ask = planned.ask === undefined ? {} : { ask: planned.ask };
    return this.work(
      id,
      workerPrompt({ ...brief, ...ask, title: planned.title, prompt: planned.prompt }),
    );
  }

  /**
   * Resumes `id`'s session with what the captain did. The task is marked
   * working first, then the answer and inbox files it consumes are retired,
   * then the session runs: a crash in between leaves the task paused at the
   * next start, never resumed twice with the same input.
   */
  private async resume(id: string, resume: Resume): Promise<TaskEnd | undefined> {
    const task = this.task(id);
    const session = task.worktree === undefined ? undefined : task.session_id;
    if (session !== undefined) this.setState(id, "working", resume.detail);
    if (resume.input.answer !== undefined)
      this.watches.settle(this.holds.get(id)?.watch, resume.input.answer.answer);
    if (resume.answerId !== undefined) this.closeHold(id, resume.answerId);
    for (const item of resume.files) this.store.retireInbox(item.file);
    if (resume.input.nudged === true) {
      this.retireNudges(this.nudges.settle({ kind: "task", id }));
      this.log(`stall.nudge: main/${id}: its session resumes`);
    }
    if (session === undefined) return endedAs(endingFailed(DETAIL.noSession));
    return this.work(id, resumePrompt(resume.input), session, resume.why);
  }

  /**
   * The forge tools of one worker session of `id`, bound to its branch and
   * repository; null for a scout. A push repository that cannot be made is a
   * reason, and the session does not start.
   */
  private async forgeFor(id: string, task: TaskEntry): Promise<Forge | null | string> {
    if (task.kind === "scout") return null;
    const repo = this.repoOf(task);
    const pushRepo = join(this.settings.worktreeRoot, PUSH_DIR, `${task.repo ?? ""}.git`);
    const problem = await ensurePushRepo(this.git, pushRepo);
    if (problem !== undefined) return problem;
    const target = {
      task: id,
      branch: task.branch ?? `agg/${id}`,
      mainCheckout: repo.path,
      defaultBranch: repo.defaultBranch,
      pushRepo,
    };
    return new Forge(this.git, this.deps.run, this.deps.env, target, this.watches);
  }

  /**
   * Runs one worker session of `id`.
   *
   * Returns:
   *   How the task ends, or undefined when the supervisor's stop cut it off.
   */
  private async work(
    id: string,
    text: string,
    resume?: string,
    why?: string,
  ): Promise<TaskEnd | undefined> {
    const task = this.task(id);
    const repo = this.repoOf(task);
    const problem =
      projectSandboxProblem(repo.path, readIfThere) ??
      identityPathProblem(join(this.settings.worktreeRoot, IDENTITY_ROOT));
    if (problem !== undefined) return endedAs(endingFailed(problem));
    const forge = await this.forgeFor(id, task);
    if (typeof forge === "string") return endedAs(endingFailed(DETAIL.noPushRepo(forge)));
    const report = await this.runWorker(id, { text, resume, why, forge });
    this.noteReport(id, task, report);
    if (this.stopping) return undefined;
    return { ending: withForge(endingOf(report.end), forge), costUsd: report.costUsd };
  }

  /** Runs the session in folders of its own, which go when it ends or does not start. */
  private async runWorker(
    id: string,
    { text, resume, why, forge }: WorkerJob,
  ): Promise<SessionReport> {
    const task = this.task(id);
    const repo = this.repoOf(task);
    const abort = this.sessionAbort();
    const prompt = new PromptStream(text);
    const dirs: string[] = [];
    try {
      const tmpdir = sessionTmpdir(this.deps.tmpRoot);
      dirs.push(tmpdir);
      const identityDir = makeIdentityDir(this.settings.worktreeRoot);
      dirs.push(identityDir);
      const identityFile = writeGitConfig(identityDir, this.deps.gitIdentity);
      const options = workerOptions(
        { worktree: task.worktree ?? "", mainCheckout: repo.path, resume, forge, identityFile },
        this.sessionContext(repo.defaultBranch, abort, tmpdir),
      );
      const run = this.deps.query({ prompt, options });
      this.streams.set(id, prompt);
      return await followSession(run, prompt, abort, {
        mode: SESSION_MODE,
        apiKeySource: this.apiKeySource(),
        plugin: this.plugin,
        tools: workerTools(forge),
        onStart: (init) => {
          task.session_id = init.session_id;
          if (init.model !== undefined) task.model = init.model;
          task.unstarted = false;
          this.setState(id, "working", DETAIL.started(init.model ?? "沒寫", why));
        },
      });
    } finally {
      for (const dir of dirs) this.removeDir(dir);
      this.aborts.delete(abort);
      this.streams.delete(id);
      this.releasePushed(id);
    }
  }

  /** Keeps a worker session's id and model, and logs why its start was refused. */
  private noteReport(id: string, task: TaskEntry, report: SessionReport): void {
    if (report.sessionId !== undefined) task.session_id = report.sessionId;
    if (report.model !== undefined) task.model = report.model;
    if (report.end.kind === "refused") this.log(`task ${id}: ${report.end.reason}`);
  }

  private async end(id: string, ending: Ending, costUsd: number): Promise<void> {
    const task = this.task(id);
    task.unstarted = false;
    if (costUsd > 0) task.cost_usd_estimate = costUsd;
    if (ending.prReady !== null) {
      task.pr_url = ending.prReady;
      this.store.appendLedger({ event: "task.pr_ready", task: id, pr: ending.prReady });
    }
    const cost =
      task.cost_usd_estimate === undefined
        ? ""
        : `（估計花費 ${task.cost_usd_estimate.toFixed(2)} 美元）`;
    this.setState(id, ending.state, `${ending.text}${cost}`);
    if (ending.summary !== null) await this.summary(id, ending.summary.kind, ending.summary.text);
    if (ending.hold !== null) this.openHold(id, ending.hold);
    await this.syncTodos(id, ending.todos);
    if (ending.quota !== null) this.stopForQuota(id, ending.quota.resetsAtMs);
    if (ending.cleanUp) await this.cleanUp(id);
    await this.proposeClose(id);
  }

  /** Opens the hold a worker's question asks for, keyed by its task (plan section 4.4). */
  private openHold(id: string, request: HoldRequest): void {
    const reserved = request.title === QUOTA_HOLD.title;
    this.holds.set(id, {
      state: "open",
      title: reserved ? `${request.title}（worker 的問題）` : request.title,
      question: request.question,
      on_answer: request.onAnswer,
      hold_set: isoTime(this.deps.nowMs()),
      origin: "",
      hold_bucket: "live",
      hold_until: null,
      unresolved_blocker_ids: [],
      ...(request.watch === undefined ? {} : { watch: request.watch }),
    });
    this.store.writeHolds(this.holds);
  }

  /** Brings the task's 要你動手 items on the board in line with how its session ended. */
  private async syncTodos(id: string, todos: EndTodos): Promise<void> {
    if (todos.kind === "keep") return;
    const items = new Map([...this.readTodoItems()].filter(([, item]) => item.ref === id));
    const ops =
      todos.kind === "drop"
        ? todoOps(items, todos)
        : todoOps(items, {
            kind: "sync",
            wanted: boardTodos(
              id,
              this.topicOf(id),
              todos.todos.map((todo) => this.redactTodo(todo)),
            ),
            summary: todos.summary,
          });
    for (const op of ops) await this.runTodo(id, op);
  }

  private redactTodo(todo: Todo): Todo {
    const { redact } = this;
    return {
      id: redact(todo.id),
      title: redact(todo.title),
      do: redact(todo.do),
      cmds: todo.cmds.map(redact),
    };
  }

  private async runTodo(id: string, op: TodoOp): Promise<void> {
    let problem: string | undefined;
    if (op.op === "add") problem = await this.board.todoAdd(op.item);
    else if (op.op === "done") problem = await this.board.todoDone(op.id);
    else if (op.op === "failed")
      problem = await this.board.todoFailed(op.id, this.redact(op.reason));
    else problem = await this.board.todoObsolete(op.id, op.reason);
    const item = op.op === "add" ? op.item.id : op.id;
    if (problem !== undefined)
      this.log(`task ${id}: todo ${op.op} ${item} was not taken: ${problem}`);
  }

  /** Proposes closing the task's topic when all of its tasks have landed. */
  private async proposeClose(id: string): Promise<void> {
    const topic = this.topicOf(id);
    let board: Board;
    try {
      board = readBoard(this.settings.home);
    } catch (error) {
      this.log(`cannot read the board's files: ${(error as Error).message}`);
      return;
    }
    if (isRecurring(board, topic)) return;
    const tags = this.store.readTags();
    const tasks = new Map(
      [...this.tasks].filter(
        ([task]) => followMerges(board.topics.merged, tags.get(task) ?? "") === topic,
      ),
    );
    const reason = closeReason({
      live: board.topics.topics.has(topic),
      proposed: board.topics.proposed.has(topic),
      tasks,
      held: new Set(
        [...this.holds].filter(([, hold]) => hold.state === "open").map(([task]) => task),
      ),
      pending: this.pendingOn(topic, id),
      closedDetail: DETAIL.closed,
    });
    if (reason === undefined) return;
    const problem = await this.board.closePropose(topic, reason);
    if (problem === undefined) this.log(`proposed closing topic ${topic}: ${reason}`);
    else this.log(`topic ${topic}: the close proposal was not taken: ${problem}`);
  }

  /** Whether anything but `id` still runs, is queued or waits for its planner on `topic`. */
  private pendingOn(topic: string, id: string): boolean {
    const others = [...this.live].some(([live, entry]) => live !== id && entry.topic === topic);
    const queued = [...this.queued, ...this.watches.queued].some(
      (entry) => this.current(entry.topic_hint ?? "") === topic,
    );
    return others || queued || this.sorted.messages.has(topic);
  }

  private async summary(id: string, kind: SummaryKind, text: string): Promise<void> {
    this.summaryTexts.set(`${id} ${kind}`, text);
    const problem = await this.board.summary(id, kind, this.redact(text));
    if (problem !== undefined) this.log(`task ${id}: the summary was not stored: ${problem}`);
  }

  /** Removes the task's worktree, unless it holds commits no remote has or changes. */
  private async cleanUp(id: string): Promise<void> {
    const task = this.task(id);
    if (task.worktree === undefined) return;
    const unpushed = await this.git.unpushedCommits(this.repoOf(task).path, task.branch ?? "");
    if (unpushed !== 0) {
      this.setState(id, "blocked", DETAIL.unpushed);
      return;
    }
    const problem = await this.git.removeWorktree(this.repoOf(task).path, task.worktree);
    if (problem !== undefined) {
      this.setState(id, "blocked", DETAIL.dirty(problem));
      return;
    }
    delete task.worktree;
    this.saveTasks();
    this.store.appendLedger({ event: "task.cleaned_up", task: id });
  }

  // --- pull requests -------------------------------------------------------------

  /** Looks at each ready task's PR: merged or closed, its worktree goes. */
  async pollPullRequests(): Promise<void> {
    for (const [id, task] of this.tasks) {
      if (task.state !== "done" || !task.pr_url || task.worktree === undefined) continue;
      const state = await pullRequestState(this.deps.run, this.deps.env, task.pr_url);
      if (state === "MERGED") {
        this.store.appendLedger({ event: "task.merged", task: id, pr: task.pr_url });
        this.setState(id, "done", DETAIL.merged);
        await this.summary(id, "landed", landedText(task.pr_url));
        await this.cleanUp(id);
        await this.proposeClose(id);
      } else if (state === "CLOSED") {
        this.setState(id, "done", DETAIL.closed);
        await this.cleanUp(id);
      }
    }
  }

  // --- the quota stop ----------------------------------------------------------

  private stopForQuota(id: string | null, resetsAtMs: number | null): void {
    const untilMs = quotaUntil(resetsAtMs, this.deps.nowMs());
    const quota = this.quota ?? { untilMs, hold: null };
    quota.untilMs = Math.max(quota.untilMs, untilMs);
    this.quota = quota;
    this.log(`dispatching stops for the quota or rate limit until ${isoTime(quota.untilMs)}`);
    if (quota.hold === null && id !== null && this.holds.get(id)?.state !== "open") {
      quota.hold = id;
    }
    if (quota.hold !== null) this.writeQuotaHold(quota.hold, quota.untilMs);
  }

  /** Opens or updates the hold on `id` that says dispatching stopped until `untilMs`. */
  private writeQuotaHold(id: string, untilMs: number): void {
    this.holds.set(id, {
      state: "open",
      title: QUOTA_HOLD.title,
      question: QUOTA_HOLD.question(isoTime(untilMs)),
      on_answer: "release",
      hold_set: this.holds.get(id)?.hold_set ?? isoTime(this.deps.nowMs()),
      hold_bucket: "live",
      hold_until: isoTime(untilMs),
    });
    this.store.writeHolds(this.holds);
  }

  /** Ends the quota stop once its time has come or the captain answered 現在恢復. */
  private clearQuota(): void {
    const quota = this.quota;
    if (quota === null) return;
    const now = this.takeQuotaAnswer(quota);
    if (!now && this.deps.nowMs() < quota.untilMs) return;
    if (quota.hold !== null) this.closeHold(quota.hold, undefined);
    this.quota = null;
    this.log("dispatching resumes after the quota stop");
  }

  /**
   * Closes the quota hold the captain answered, if they did.
   *
   * Returns:
   *   Whether the answer was 現在恢復.
   */
  private takeQuotaAnswer(quota: Quota): boolean {
    if (quota.hold === null) return false;
    const answer = this.store.readAnswer(quota.hold);
    if (answer === undefined) return false;
    this.closeHold(quota.hold, answer.id);
    quota.hold = null;
    return [answer.answer, answer.label].includes(QUOTA_HOLD.resumeNow);
  }

  private closeHold(id: string, answerId: string | undefined): void {
    const hold = this.holds.get(id);
    if (hold !== undefined) hold.state = "closed";
    this.store.writeHolds(this.holds);
    if (answerId !== undefined) this.store.retireAnswer(id, answerId);
  }
}

/** The inbox files whose tries a planner counts as (PlanJob's `own`). */
function ownFiles(purpose: PlanFor | undefined, messages: readonly InboxItem[]): string[] {
  if (purpose === undefined) return messages.map((item) => item.file);
  return purpose.makeUp === undefined ? [] : [purpose.makeUp.item.file];
}

/** Every inbox file a plan of `job` answers. */
function givenFiles({ messages, own }: PlanJob): string[] {
  return [...own, ...messages.map((item) => item.file)];
}

/** What a planner's question is asked once for: its occurrence, or its topic. */
function askKey(entry: OrderEntry, ref: WorkRef | undefined): string {
  return ref === undefined ? `topic ${entry.topic}` : `occurrence ${ref.key}`;
}

/** The detail of a task resumed with `input`, or undefined when nothing resumes it. */
function resumeDetail(input: ResumeInput): string | undefined {
  if (input.answer !== undefined) return DETAIL.answered(input.answer.label || input.answer.answer);
  if (input.directs.length > 0) return DETAIL.directed;
  if (input.todos !== undefined) return DETAIL.verifying;
  if (input.nudged === true) return DETAIL.nudged;
  return input.quota ? DETAIL.resumed : undefined;
}

/** A file's text, or undefined when there is no such file; any other failure is thrown. */
function readIfThere(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/**
 * A new temporary directory for one session alone (mode 0700, a fresh name
 * under `root`, SESSION_TMP_ROOT in production, with its links resolved), removed when the session
 * ends (removeSessionDir). Its sandboxed commands may read and write there and nowhere else
 * temporary.
 */
export function sessionTmpdir(root: string): string {
  return mkdtempSync(join(realpathSync(root), "cagg-"));
}

/**
 * The tools a worker's start message may list: the built-in tools its
 * session options give it, and the forge tools for a ship (non-null `forge`),
 * as workerOptions gives its forge server.
 */
function workerTools(forge: Forge | null): readonly string[] {
  return forge === null ? WORKER_TOOLS : [...WORKER_TOOLS, ...FORGE_TOOLS];
}

/**
 * The ending with what the session's forge tools did: a refused push is the
 * task's summary, whatever the worker wrote, and no PR is ready; a PR open_pr
 * opened is the one named, from gh's output, over the worker's pr_url. A push a
 * watch stopped leaves the task waiting for the user's answer instead.
 */
export function withForge(ending: Ending, forge: Forge | null): Ending {
  if (forge === null) return ending;
  if (forge.question !== undefined) return askedFirst(ending, forge.question);
  if (forge.refusal !== undefined) {
    const failed = ending.state === "done" ? { state: "failed" as const, text: forge.refusal } : {};
    return {
      ...ending,
      ...failed,
      summary: { kind: "failed", text: forge.refusal },
      prReady: null,
    };
  }
  if (forge.prUrl !== undefined && ending.prReady !== null) {
    return { ...ending, prReady: forge.prUrl };
  }
  return ending;
}

/** The end of a task whose session did not run, so it cost nothing. */
function endedAs(ending: Ending): TaskEnd {
  return { ending, costUsd: 0 };
}

function endingFailed(text: string): Ending {
  return endingOf({ kind: "refused", reason: text });
}
