// The topic board service. It runs in the main home, is the only writer of the
// topic files, and answers myshape.sh over a Unix socket (a named pipe on
// Windows).
//
// Started by board-client.js with the flags parseConfigArgs reads. Binding the
// TCP port decides which process is the board: only the process that holds the
// port may clear a stale socket file and bind the socket.
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  appendLine,
  fileSize,
  isAlive,
  isRecord,
  readJsonFile,
  readPidFile,
  removeStaleTemps,
  stringField,
  writeFileAtomic,
} from "./files.js";
import * as actions from "./actions.js";
import { createApi } from "./api.js";
import { ConfirmStore } from "./confirm.js";
import { serveBoard } from "./http.js";
import type { ActionContext, ActionResult } from "./actions.js";
import { ROLES, checkRole, readBinding, roleReason } from "./binding.js";
import type { CheckInput, Role, RoleCheck } from "./binding.js";
import { TASK_ID, commandRunner } from "./commands.js";
import type { ProgramGate } from "./commands.js";
import { isConfirmed } from "./confirmations.js";
import { Journal, MAIN_HOME, Offsets, SUMMARY_KINDS, SUMMARY_MAX, Summaries } from "./journal.js";
import type { Summary } from "./journal.js";
import {
  boardPaths,
  endpointOf,
  newPipeKey,
  parseConfigArgs,
  removePipeKey,
  socketIsFile,
} from "./layout.js";
import type { BoardConfig, BoardPaths } from "./layout.js";
import { newNonce, proofFor, provesKey } from "./pipe-proof.js";
import { MAX_REQUEST_BYTES, REQUEST_TIMEOUT_MS } from "./protocol.js";
import { takeRequestLine } from "./request-line.js";
import type { BoardRequest, BoardResponse, HealthData } from "./protocol.js";
import { DispatchNotifier, fileStore } from "./notifier.js";
import type { Dispatchable } from "./notifier.js";
import { DEFAULT_TIMINGS, Poller } from "./poller.js";
import type { PollTimings } from "./poller.js";
import { parseAggregator } from "./report.js";
import type { Aggregator, HomeReport } from "./report.js";
import { remoteAccess } from "./remote.js";
import { DecisionStore, decisionStep } from "./decisions.js";
import type { PageAnswer } from "./decisions.js";
import { applyOperation, operationOf } from "./ops.js";
import type { PageNotice } from "./ops.js";
import type { Draft } from "./records.js";
import { localLabel, machineTimeZone } from "./schedule-time.js";
import { TICK_MS, endedNotices, tick } from "./schedule-clock.js";
import type { ScheduleNotice } from "./schedule-notices.js";
import { commitChange, loadBoard } from "./store.js";
import type { CommitTarget, LeftoverProposal, StoredBoard } from "./store.js";
import * as topics from "./topics.js";
import { boardMetrics, metricFlags } from "./metrics.js";
import type { TodoNotice } from "./todos.js";
import { gapNotice, loadGoLive, summaryGaps, summaryRefusalLine } from "./summary-gaps.js";
import type { SummaryGap, SummaryRefusal } from "./summary-gaps.js";
import { buildView, evaluateBoard, isFresh, placeTask } from "./view.js";
import type { AskMessage } from "./stalls.js";
import type { ViewInput } from "./view.js";
import { scheduleLines } from "./lifecycle.js";
import { ASK_LABEL, DEFAULT_DEADLINES, STATE_LABEL, TIMED_STATES } from "./lifecycle-settings.js";
import type { LifecycleContext } from "./lifecycle.js";
import { findLines } from "./lineage.js";
import type { TaggedTopics } from "./lineage.js";
import { checkName, hashtagView, nameOfKey, topicsWith } from "./hashtags.js";
import type { HashtagRecord } from "./hashtags.js";
import { openKeys, scheduleView } from "./schedule-view.js";
import { scheduleOfTopic } from "./schedules.js";
import { pageSnoozes, pressSnooze, readSnoozes, snoozableCards } from "./snoozes.js";
import type { Snoozes } from "./snoozes.js";
import {
  beforeDeadline,
  findTasks,
  freshTags,
  knowHomes,
  lookupDeadline,
  reminderPrefix,
} from "./lookup.js";
import type { LookupHost } from "./lookup.js";
import { DEFAULT_WRITE_TIMINGS, WriteEngine } from "./writes.js";
import { deliveryRecord } from "./writes.js";
import { expiresAt } from "./writes.js";
import type { Action, FixedId, TopicRef, WriteRecord, WriteState, WriteTimings } from "./writes.js";

const PRIVATE_FILE = 0o600;
const HEALTH_PROBE_MS = 3000;
const NOTIFY_DELAY_MS = 30_000;
const WRITE_HISTORY_MS = 24 * 60 * 60 * 1000;
const TEST_MODE = process.env["MYSHAPE_TEST"] === "1";
/** What the page and the board's texts call the agent side when its report names none. */
const DEFAULT_LABEL = "aggregator";
/** The account the service runs as, which must own every program it runs. */
const UID = process.getuid?.() ?? -1;
// sizeof(sun_path) minus the terminating NUL. Node silently truncates a longer
// path instead of failing, so the length is checked before listening.
const SOCKET_PATH_MAX = os.platform() === "darwin" ? 103 : 107;

/** What exists as soon as the process starts, before it has won the port. */
interface Boot {
  config: BoardConfig;
  paths: BoardPaths;
  bootId: string;
  startedAt: string;
  web: http.Server;
}

interface Service extends Boot {
  /** The topics, the hands-on items (data/myshape/todos.json), and their last commits' records. */
  board: StoredBoard;
  journal: Journal;
  /** How many records this process has stamped, for the next record id. */
  records: number;
  summaries: Summaries;
  poller: Poller;
  writes: WriteEngine;
  notifier: DispatchNotifier;
  confirm: ConfirmStore;
  timings: PollTimings;
  /** Bumped whenever anything a viewer could see changes. */
  version: number;
  ipc: net.Server | null;
  /**
   * Windows only: the pipe key this run made and listens under. A health
   * request's nonce is answered with its HMAC, so the client can tell this
   * board from anyone else on the pipe's name (pipe-proof.ts).
   */
  pipeKey: string | null;
  /** The last root report's aggregator block, kept across starts. */
  aggregator: Aggregator | null;
  /** What the last read of each home showed of its decisions (data/myshape/decisions.json). */
  decisions: DecisionStore;
  /** The schedule clock's 30-second timer (schedule-clock.ts). */
  clock: NodeJS.Timeout | null;
  /** What the last lifecycle look put in front of the captain, to tell the page when it changes. */
  lifecycleShown: string;
  /** Go-live of the missing-summary check, epoch seconds; null leaves it off (summary-gaps.ts). */
  goLive: number | null;
  /** The missing summaries the page was last told of, to tell it when they change. */
  gapsShown: string;
  /** The captain's 延後 (data/myshape/snoozes.json): in GET /api/state, never sent to the aggregator. */
  snoozes: Snoozes;
}

function log(message: string): void {
  process.stdout.write(`${new Date().toISOString()} ${process.pid} ${message}\n`);
}

function epochSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

function now(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** Records why startup failed where the client can read it, then exits. */
function failStartup(paths: BoardPaths, reason: string, fix: string): never {
  log(`startup failed: ${reason}`);
  if (readPidFile(paths.pid) === process.pid) fs.rmSync(paths.pid, { force: true });
  try {
    writeFileAtomic(paths.startupError, `${JSON.stringify({ reason, fix })}\n`, PRIVATE_FILE);
  } catch (error) {
    log(`could not record the startup failure: ${(error as Error).message}`);
  }
  process.exit(1);
}

function refused(line: string): BoardResponse {
  return { ok: false, code: "refused", line };
}

function usage(line: string): BoardResponse {
  return { ok: false, code: "usage", line };
}

/** Where this service's commits go: its files and its journal. */
function commitTarget(
  service: Pick<Service, "paths" | "journal" | "bootId" | "records">,
): CommitTarget {
  return {
    paths: service.paths,
    sink: {
      has: (rid) => service.journal.hasRecord(rid),
      append: (record) => service.journal.appendRecord(record),
    },
    nextRid: () => {
      service.records += 1;
      return `r-${service.bootId}-${service.records}`;
    },
    nowSeconds: epochSeconds,
  };
}

/** Hands the aggregator one notice about a hands-on item. */
function submitTodoNotice(service: Service, notice: TodoNotice): void {
  const doc = service.board.topics.doc;
  const topic = notice.topic === null ? null : topics.resolveTopicId(doc, notice.topic);
  submitNotice(
    service,
    {
      kind: "notice",
      event: notice.event,
      text: notice.text,
      ...(topic === null ? {} : { topic: topicRef(service, topic) }),
      item: { id: notice.id, title: notice.title, ref: notice.ref },
      ...(notice.by === undefined ? {} : { by: notice.by }),
      ...(notice.words === undefined ? {} : { words: notice.words }),
    },
    topic,
  );
}

function healthData(service: Service): HealthData {
  return {
    pid: process.pid,
    port: service.config.port,
    code_commit: service.config.commit,
    binding_sha256: service.config.binding,
    root: service.config.root,
    boot_id: service.bootId,
    started_at: service.startedAt,
  };
}

function statusData(service: Service): Record<string, unknown> {
  return {
    ...healthData(service),
    polling: service.poller.active,
    aggregator: aggregatorView(service),
    homes: service.poller.snapshots().map((home) => ({ id: home.id, version: home.version })),
    events_bytes: fileSize(service.paths.events),
    summaries_bytes: fileSize(service.paths.summaries),
    audit_bytes: fileSize(service.paths.audit),
  };
}

function resetToken(service: Service): BoardResponse {
  writeFileAtomic(service.paths.token, `${crypto.randomBytes(32).toString("hex")}\n`, PRIVATE_FILE);
  return { ok: true, line: "ok reset-token 已重置，請重新跑 open" };
}

/**
 * The home a `--home` argument names, or a refusal when it is not a registered
 * secondmate. Its read of the root home counts against the request's `deadline`.
 */
async function homeArg(
  service: Service,
  args: Record<string, unknown>,
  deadline: number,
): Promise<string | BoardResponse> {
  const home = args["home"];
  if (home === undefined) return MAIN_HOME;
  if (typeof home !== "string") return usage("--home 要是 home 的 id。");
  // A board started just now has never read the root home, so it does not know the further homes yet.
  await knowHomes(service.poller, deadline);
  return service.poller.knows(home) && home !== MAIN_HOME
    ? home
    : refused(`--home ${home} 不是看板讀的 home。`);
}

function lookupHost(service: Service): LookupHost {
  return { poller: service.poller, topics: () => service.board.topics };
}

function taskArg(args: Record<string, unknown>): string | null {
  const task = stringField(args, "task");
  return task !== null && TASK_ID.test(task) ? task : null;
}

/** The text of a summary, or a refusal when it is empty or too long. */
function summaryText(args: Record<string, unknown>): string | BoardResponse {
  const text = stringField(args, "text")?.trim() ?? "";
  const length = [...text].length;
  return length === 0 || length > SUMMARY_MAX
    ? refused(`摘要要有內容，而且最多 ${SUMMARY_MAX} 個字（這次是 ${length} 個）。`)
    : text;
}

type SummaryOp = "summary" | "retract";

/** Turns a `summary` or `retract` request down, with a service.log line that never has its text. */
function turnDown(
  op: SummaryOp,
  args: Record<string, unknown>,
  reason: SummaryRefusal,
  response: BoardResponse,
): BoardResponse {
  log(summaryRefusalLine(op, args, reason));
  return response;
}

/** The summary a `summary` or `retract` request describes, or the response that turns it down. */
async function summaryArg(
  service: Service,
  op: SummaryOp,
  args: Record<string, unknown>,
  deadline: number,
): Promise<Summary | BoardResponse> {
  const task = taskArg(args);
  const kind = SUMMARY_KINDS.find((name) => name === args["kind"]);
  if (task === null || kind === undefined)
    return turnDown(
      op,
      args,
      "usage",
      usage(`${op} 需要 task id 與 ready、report、failed、landed 其中一種。`),
    );
  const text = summaryText(args);
  if (typeof text !== "string") return turnDown(op, args, "text", text);
  const home = await homeArg(service, args, deadline);
  if (typeof home !== "string") return turnDown(op, args, "home", home);
  return { ts: epochSeconds(), home, task, kind, text };
}

/** A `summary` or `retract` handler whose failure, too, leaves its service.log line. */
function logged(op: SummaryOp, handler: AsyncHandler): AsyncHandler {
  return async (service, args) => {
    try {
      return await handler(service, args);
    } catch (error) {
      log(summaryRefusalLine(op, args, "error"));
      throw error;
    }
  };
}

async function summary(service: Service, args: Record<string, unknown>): Promise<BoardResponse> {
  const deadline = lookupDeadline();
  const wanted = await summaryArg(service, "summary", args, deadline);
  if ("ok" in wanted) return wanted;
  if (service.summaries.add(wanted)) service.version += 1;
  const line = await reminderPrefix(lookupHost(service), wanted.home, wanted.task, deadline);
  return { ok: true, line };
}

/** Takes a summary that turned out wrong off the board; the request's text is the reason. */
async function retract(service: Service, args: Record<string, unknown>): Promise<BoardResponse> {
  const wanted = await summaryArg(service, "retract", args, lookupDeadline());
  if ("ok" in wanted) return wanted;
  const gone = service.summaries.retract(wanted);
  if (gone === null)
    return turnDown(
      "retract",
      args,
      "nothing",
      refused(`${wanted.task} 沒有可以撤回的 ${wanted.kind} 摘要。`),
    );
  service.version += 1;
  return { ok: true, line: `ok 已撤回 ${wanted.task} 的 ${wanted.kind} 摘要：${gone.text}` };
}

async function which(service: Service, args: Record<string, unknown>): Promise<BoardResponse> {
  const task = taskArg(args);
  if (task === null) return usage("which 需要 task id。");
  const deadline = lookupDeadline();
  const home = await homeArg(service, args, deadline);
  if (typeof home !== "string") return home;
  return { ok: true, line: await reminderPrefix(lookupHost(service), home, task, deadline) };
}

/**
 * Where a topic or task is now and how it got there. The main home is read
 * afresh first, like `which`; other homes answer from their last read.
 */
/** The hashtag `query` names, with the topics that carry it, or null when the board has none such. */
function taggedBy(service: Service, query: string): TaggedTopics | null {
  const checked = checkName(query);
  if (typeof checked === "string") return null;
  const name = nameOfKey(service.board.hashtags, checked.key);
  return name === undefined ? null : { name, topics: topicsWith(service.board.hashtags, name) };
}

/** The topics that carry the hashtag `name`; none when the board has no such hashtag. */
function hashtagTopics(service: Service, name: string): string[] {
  return taggedBy(service, name)?.topics ?? [];
}

/**
 * Where a topic, hashtag or task is now and how it got there. The main home is
 * read afresh first, like `which`; other homes answer from their last read. A
 * keyword that is a hashtag the board has is not looked up as a task: that
 * lookup can fall back to reading the whole home when the topics call fails.
 */
async function find(service: Service, args: Record<string, unknown>): Promise<BoardResponse> {
  const query = topics.oneLine(stringField(args, "query") ?? "", topics.NAME_MAX);
  if (query === null) return usage(`find 需要一行關鍵字，最多 ${topics.NAME_MAX} 個字。`);
  const tagged = taggedBy(service, query);
  const isTask = tagged === null && taskArg({ task: query }) !== null;
  const tasks = isTask ? await findTasks(service.poller, query, lookupDeadline()) : [];
  const everything = args["all"] === true;
  const lines = findLines(service.board.topics, query, tasks, everything, tagged);
  return { ok: true, line: lines.join("\n") };
}

function writeView(record: WriteRecord): Record<string, unknown> {
  return {
    id: record.id,
    kind: record.action.kind,
    home: record.home,
    task: record.task,
    topic: record.topic,
    text: record.text,
    state: record.state,
    error: record.error,
    attempt: record.attempt,
    next_at: record.nextAt,
    created_at: record.createdAt,
  };
}

/** Writes worth showing: everything from the last day, plus anything still unsettled. */
function visibleWrites(service: Service): Record<string, unknown>[] {
  const settled = ["delivered", "handled_elsewhere", "ignored", "expired"];
  const cutoff = Date.now() - WRITE_HISTORY_MS;
  return [...service.writes.records.values()]
    .filter((record) => record.createdAt >= cutoff || !settled.includes(record.state))
    .map(writeView);
}

function actionContext(service: Service): ActionContext {
  return {
    topics: service.board.topics,
    homes: service.poller.snapshots(),
    writes: service.writes,
  };
}

/**
 * What a viewer compares to learn that the board changed. A home going stale is
 * a change no read announces, so each home's staleness is part of the version.
 */
function viewVersion(service: Service): string {
  const nowMs = Date.now();
  const stale = service.poller
    .snapshots()
    .map((home) =>
      home.lastOkAt === null || nowMs - home.lastOkAt > service.timings.staleMs ? "1" : "0",
    );
  // A program changing on disk is a change no write announces either, and an
  // occurrence passing its closes_by is one even when the clock saves nothing;
  // nor does a metric's crossing its stale limit or its reset time.
  const open = openKeys(service.board.schedules, nowMs);
  const metrics = metricFlags(
    boardMetrics(
      service.poller.snapshots().map((home) => ({
        id: home.id,
        metrics: home.report === null ? null : home.report.metrics,
      })),
      nowMs,
    ),
  );
  const reach = crypto
    .createHash("sha256")
    .update(JSON.stringify([blockedReasons(service), programsToConfirm(service), open, metrics]))
    .digest("hex")
    .slice(0, 12);
  return `${service.version}-${stale.join("")}-${reach}`;
}

/** The name the board's texts use for the agent side. */
function labelOf(service: Service): string {
  return service.aggregator?.label ?? DEFAULT_LABEL;
}

/**
 * What the binding and the program allow for one role right now. The binding
 * and the program are read again on every call, so a change to either takes
 * effect at the next run.
 */
function roleCheck(service: Pick<Service, "config" | "paths" | "board">, role: Role): RoleCheck {
  const read = readBinding(service.paths.binding, UID);
  const input: CheckInput = {
    root: service.config.root,
    uid: UID,
    exempt: (written) =>
      read.kind === "ok" &&
      read.sha256 === service.config.binding &&
      service.config.exempt.includes(written),
    confirmed: (program, sha256) =>
      read.kind === "ok" && isConfirmed(service.board.confirmations, program, sha256, read.sha256),
  };
  return checkRole(read, role, input);
}

/** The gate the runner asks right before every run. */
function programGate(service: Service): ProgramGate {
  return (role) => {
    const check = roleCheck(service, role);
    const reason = roleReason(check);
    if (reason !== null || check.kind !== "program") return { blocked: reason ?? "" };
    return { program: check.check.path };
  };
}

/** A program the page may confirm: its path, the bytes' and the binding's SHA-256, its roles. */
interface ToConfirm {
  path: string;
  sha256: string;
  binding_sha256: string;
  roles: Role[];
}

/** The programs waiting for the captain's confirmation, one entry per program. */
function programsToConfirm(service: Service): ToConfirm[] {
  const read = readBinding(service.paths.binding, UID);
  if (read.kind !== "ok") return [];
  const found = new Map<string, ToConfirm>();
  for (const role of ROLES) {
    const check = roleCheck(service, role);
    if (check.kind !== "program" || check.check.ok || check.check.confirm === null) continue;
    const { path: program, confirm } = check.check;
    const entry = found.get(program) ?? {
      path: program,
      sha256: confirm.sha256,
      binding_sha256: read.sha256,
      roles: [],
    };
    entry.roles.push(role);
    found.set(program, entry);
  }
  return [...found.values()];
}

/** Why the board cannot reach the aggregator now, one reason per problem; empty when it can. */
function blockedReasons(service: Service): string[] {
  const reasons = ROLES.map((role) => roleReason(roleCheck(service, role)));
  return [...new Set(reasons.filter((reason): reason is string => reason !== null))];
}

function aggregatorView(service: Service): Record<string, unknown> {
  const reasons = blockedReasons(service);
  const read = readBinding(service.paths.binding, UID);
  return {
    connected: reasons.length === 0,
    unavailable: reasons.length === 0 ? null : reasons.join("；"),
    binding: read.kind === "ok" ? read.binding : null,
    confirm: programsToConfirm(service).map(({ path: program, sha256, roles }) => ({
      path: program,
      sha256,
      roles,
    })),
    name: service.aggregator?.name ?? null,
    label: labelOf(service),
    update_hint: service.aggregator?.update_hint ?? null,
  };
}

/** The board's saved records, oldest first, as the hashtag rails and the page read them. */
function boardRecords(service: Service): (HashtagRecord & { text: string })[] {
  return service.journal.events.flatMap((event) => (event.src === "board" ? [event] : []));
}

function boardView(service: Service): Record<string, unknown> {
  const view = buildView(viewInput(service));
  return {
    hashtags: hashtagView(service.board.hashtags, boardRecords(service)),
    schedules: scheduleView(
      service.board.schedules,
      service.board.topics,
      boardRecords(service),
      Date.now(),
    ),
    boot_id: service.bootId,
    code_commit: service.config.commit,
    aggregator: aggregatorView(service),
    version: viewVersion(service),
    polling: service.poller.active,
    writes: visibleWrites(service),
    lifecycle: lifecycleView(service),
    ...view,
    snoozes: pageSnoozes(service.snoozes, snoozableCards(view), Date.now()),
  };
}

/**
 * The captain's 延後 or 取消延後 on one card of 待辦: checked against the
 * cards in front of the captain now and kept in snoozes.json alone. No
 * record, notice or write: nothing the aggregator reads changes.
 */
function snoozeCard(service: Service, args: Record<string, unknown>): BoardResponse {
  const cards = snoozableCards(buildView(viewInput(service)));
  const result = pressSnooze(service.paths.snoozes, service.snoozes, args, cards, Date.now());
  if (!result.ok) return { ok: false, code: result.code, line: result.line };
  if (result.changed) {
    service.snoozes = result.snoozes;
    service.version += 1;
  }
  return { ok: true, line: result.line };
}

/**
 * The deadline settings as the page's 期限設定 panel shows them, each with its
 * default; N3's reminder is null: it does not apply.
 */
function lifecycleView(service: Service): Record<string, unknown> {
  const { settings } = service.board.lifecycle;
  return {
    settings: [
      ...TIMED_STATES.map((state) => ({
        state,
        label: STATE_LABEL[state],
        unit: state === "S6" ? "連續第幾場" : "分鐘",
        remind: settings[state].remind,
        raise: settings[state].raise,
        default_remind: DEFAULT_DEADLINES[state].remind,
        default_raise: DEFAULT_DEADLINES[state].raise,
      })),
      {
        state: "N3",
        label: ASK_LABEL,
        unit: "分鐘",
        remind: null,
        raise: settings.N3.raise,
        default_remind: null,
        default_raise: DEFAULT_DEADLINES.N3.raise,
      },
    ],
  };
}

function viewInput(service: Service): ViewInput {
  return {
    topics: service.board.topics,
    todos: service.board.todos,
    homes: service.poller.snapshots(),
    events: service.journal.events,
    summaries: service.summaries.all,
    nowMs: Date.now(),
    staleMs: service.timings.staleMs,
    label: labelOf(service),
    lifecycle: lifecycleContext(service),
    gaps: currentGaps(service),
  };
}

/** The summaries still missing now (summary-gaps.ts). */
function currentGaps(service: Service): SummaryGap[] {
  return summaryGaps({
    events: service.journal.events,
    summaries: service.summaries.all,
    retractions: service.summaries.retractions,
    goLive: service.goLive,
    nowMs: Date.now(),
  });
}

/**
 * One look for missing summaries: tells the page when they changed, and hands
 * the aggregator one summary.missing notice per gap under its fixed id, so a
 * gap already handed over, before a restart too, is not handed over again. A
 * gap of a home the board does not read now waits: its summary could not be
 * written yet. A failure is logged and the next clock check looks again.
 */
function summaryGapTick(service: Service): void {
  try {
    const gaps = currentGaps(service);
    const shown = JSON.stringify(gaps);
    if (shown !== service.gapsShown) service.version += 1;
    service.gapsShown = shown;
    for (const gap of gaps) {
      if (gap.home !== MAIN_HOME && !service.poller.knows(gap.home)) continue;
      const { id, text } = gapNotice(gap);
      submitNotice(service, { kind: "notice", event: "summary.missing", text }, null, { id });
    }
  } catch (error) {
    log(`summary gap look failed: ${(error as Error).stack ?? String(error)}`);
  }
}

function sha256Hex(text: string): string {
  return crypto.createHash("sha256").update(text).digest("hex");
}

/** What every card's lifecycle reads besides the view: the board's files, its writes and its reads. */
function lifecycleContext(service: Service): LifecycleContext {
  const nowMs = Date.now();
  const homes = service.poller.snapshots();
  const fresh = homes.filter((home) => isFresh(home, nowMs, service.timings.staleMs));
  const resolve = (id: string): string => topics.resolveTopicId(service.board.topics.doc, id);
  const writes = [...service.writes.records.values()].map((write) => ({
    kind: write.action.kind,
    home: write.home,
    task: write.task,
    topic: write.topic === null ? null : resolve(write.topic),
    state: write.state,
    question_sha256: write.action.kind === "answer" ? write.action.question_sha256 : null,
    settledAt: service.writes.settledAt(write.id),
  }));
  const questions = homes.flatMap((home) =>
    (home.report?.holds ?? []).map((hold): [string, string] => [
      `${home.id}\t${hold.id}`,
      sha256Hex(hold.question),
    ]),
  );
  return {
    store: service.board.lifecycle,
    schedules: scheduleLines(service.board.schedules, resolve, boardRecords(service)),
    allPaused: service.board.schedules.settings.all_paused,
    writes,
    fresh: new Set(fresh.map((home) => home.id)),
    present: new Set(homes.map((home) => home.id)),
    questions: new Map(questions),
    readFrom: service.poller.goodReadsFrom(),
    label: labelOf(service),
    nowMs,
  };
}

/**
 * One lifecycle look (lifecycle.ts evaluate): saves what the board saw and the
 * transitions it made, by the board, through commitChange, then hands the
 * aggregator the look's reminder (stall.nudge) under its fixed id, and tells
 * the page when what is in front of the captain changed. It waits for a good
 * read of the root home. A failure is logged; the next read or clock check
 * looks again, and a reminder whose save failed is made again then.
 */
function lifecycleTick(service: Service): void {
  try {
    const input = viewInput(service);
    // Before the root home's first good read the board knows no home's cards: nothing to save.
    if (input.lifecycle?.fresh.has(MAIN_HOME) !== true) return;
    const { view, evaluation } = evaluateBoard(input);
    const { clocks, homes, stalls, idle } = service.board.lifecycle;
    const same =
      JSON.stringify({ clocks, homes, stalls, idle }) === JSON.stringify(evaluation.memory);
    if (!same || evaluation.records.length > 0) {
      const change = {
        file: "memory" as const,
        memory: evaluation.memory,
        records: evaluation.records,
      };
      const saved = commitChange(commitTarget(service), service.board, change, {
        by: "board",
        label: labelOf(service),
      });
      if (!saved.ok) return log(`lifecycle could not save: ${saved.line}`);
      service.board = saved.board;
      if (saved.appendError !== null) log(`records wait in the outbox: ${saved.appendError}`);
    }
    const { nudge } = evaluation;
    if (nudge !== null)
      submitNotice(service, { kind: "notice", event: "stall.nudge", text: nudge.text }, null, {
        id: nudge.id,
      });
    const shown = JSON.stringify([view.turns, view.stalls, view.idle]);
    if (shown !== service.lifecycleShown || evaluation.records.length > 0) service.version += 1;
    service.lifecycleShown = shown;
  } catch (error) {
    log(`lifecycle look failed: ${(error as Error).stack ?? String(error)}`);
  }
}

/** Test-only: the whole board state, as the page will get it. Counts as a viewer. */
async function dump(service: Service, args: Record<string, unknown>): Promise<BoardResponse> {
  service.poller.touch();
  if (args["refresh"] === true) await service.poller.refreshAll();
  return { ok: true, line: "ok", data: boardView(service) };
}

function actionResponse(result: ActionResult): BoardResponse {
  return result.ok
    ? { ok: true, line: `ok ${result.write.id}`, data: { write_id: result.write.id } }
    : refused(result.line);
}

/** Test-only: submit a write the way the browser API will. */
async function testWrite(service: Service, args: Record<string, unknown>): Promise<BoardResponse> {
  const context = actionContext(service);
  const field = (name: string): string => stringField(args, name) ?? "";
  switch (args["kind"]) {
    case "message":
      return actionResponse(actions.message(context, field("topic"), field("text"), "socket"));
    case "direct":
      return actionResponse(
        actions.direct(context, field("home"), field("task"), field("text"), "socket"),
      );
    case "tag":
      return actionResponse(
        actions.tagAgent(context, field("home"), field("task"), field("topic"), "socket"),
      );
    case "answer": {
      const input = {
        home: field("home"),
        task: field("task"),
        answer: field("answer"),
        label: field("label"),
      };
      return actionResponse(actions.answer(context, input, "socket"));
    }
    default:
      return usage("不認得的寫入種類。");
  }
}

async function testResend(service: Service, args: Record<string, unknown>): Promise<BoardResponse> {
  const problem = service.writes.resend(
    stringField(args, "write_id") ?? "",
    args["confirmed"] === true,
  );
  return problem === null ? { ok: true, line: "ok" } : refused(problem);
}

async function testIgnore(service: Service, args: Record<string, unknown>): Promise<BoardResponse> {
  const problem = service.writes.ignore(stringField(args, "write_id") ?? "");
  return problem === null ? { ok: true, line: "ok" } : refused(problem);
}

type AsyncHandler = (service: Service, args: Record<string, unknown>) => Promise<BoardResponse>;

const SERVICE_HANDLERS: Record<string, AsyncHandler> = {
  health: async (service, args) => {
    const proof = proofFor(service.pipeKey, args["nonce"]);
    return {
      ok: true,
      line: "ok",
      data: { ...healthData(service), ...(proof === null ? {} : { proof }) },
    };
  },
  status: async (service) => ({ ok: true, line: "ok", data: statusData(service) }),
  stop: async () => ({ ok: true, line: "ok stop 看板服務已停止" }),
  "reset-token": async (service) => resetToken(service),
  summary: logged("summary", summary),
  retract: logged("retract", retract),
  which,
  find,
  "schedule-tick": async (service) => runClock(service),
  ...(TEST_MODE
    ? { dump, "test-write": testWrite, "test-resend": testResend, "test-ignore": testIgnore }
    : {}),
};

async function handle(service: Service, request: BoardRequest): Promise<BoardResponse> {
  const serviceHandler = Object.hasOwn(SERVICE_HANDLERS, request.op)
    ? SERVICE_HANDLERS[request.op]
    : undefined;
  if (serviceHandler !== undefined) return serviceHandler(service, request.args);
  // The records a command writes name the agent side; a board that never read
  // the root home asks it once, so they do not say "aggregator" for Firstmate.
  // A hands-on op never waits for a read: the aggregator may be asking from inside one.
  const commitFile = operationOf(request.op)?.commitFile;
  const reads = commitFile === "topics" || commitFile === "hashtags" || commitFile === "schedules";
  if (service.aggregator === null && reads)
    await beforeDeadline(lookupDeadline(), false, () => service.poller.readNow(MAIN_HOME));
  return topicOp(service, request.op, request.args);
}

function parseRequest(line: string): BoardRequest | null {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isRecord(raw) || raw["v"] !== 1) return null;
  const { op, args } = raw;
  if (typeof op !== "string" || !isRecord(args)) return null;
  return { v: 1, op, args };
}

function shutdown(
  service: Boot & Partial<Pick<Service, "ipc" | "poller" | "writes" | "notifier" | "clock">>,
): void {
  log("stopping");
  if (service.clock !== undefined && service.clock !== null) clearInterval(service.clock);
  service.poller?.stop();
  service.writes?.stop();
  service.notifier?.stop();
  service.ipc?.close();
  service.web.close();
  // A named pipe goes away with the process; only a Unix socket leaves a file.
  if (socketIsFile(service.paths.socket)) fs.rmSync(service.paths.socket, { force: true });
  fs.rmSync(service.paths.pid, { force: true });
  // Only the board that listened owns the key; a run that never bound leaves it.
  if (process.platform === "win32" && service.ipc !== undefined) {
    removePipeKey(service.paths.pipeKey);
  }
  process.exit(0);
}

async function respond(service: Service, connection: net.Socket, line: string): Promise<void> {
  const request = parseRequest(line);
  let response: BoardResponse;
  try {
    response = request === null ? usage("要求不是合法的 JSON。") : await handle(service, request);
  } catch (error) {
    log(`request failed: ${(error as Error).stack ?? String(error)}`);
    response = refused(`看板服務處理這個要求時出錯：${(error as Error).message}`);
  }
  connection.end(`${JSON.stringify(response)}\n`, () => {
    if (request?.op === "stop" && response.ok) shutdown(service);
  });
}

/**
 * Answers one request line. A connection that sends no whole line within
 * REQUEST_TIMEOUT_MS is closed (request-line.ts), so nobody who can open the
 * pipe can hold connections open.
 */
function serveConnection(service: Service, connection: net.Socket): void {
  connection.on("error", (error) => log(`connection error: ${error.message}`));
  takeRequestLine(connection, REQUEST_TIMEOUT_MS, MAX_REQUEST_BYTES, (request) => {
    if (request.kind === "too-large") connection.end(`${JSON.stringify(usage("要求太大。"))}\n`);
    else void respond(service, connection, request.line);
  });
}

/** A positive MYSHAPE_<name>_MS from the environment, else `fallback`. */
function override(name: string, fallback: number): number {
  const value = Number(process.env[`MYSHAPE_${name}_MS`]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

/** Test runs may shorten the poll timings through MYSHAPE_*_MS variables. */
function pollTimings(): PollTimings {
  if (!TEST_MODE) return DEFAULT_TIMINGS;
  return {
    ...DEFAULT_TIMINGS,
    readMs: override("READ", DEFAULT_TIMINGS.readMs),
    idleMs: override("IDLE", DEFAULT_TIMINGS.idleMs),
    staleMs: override("STALE", DEFAULT_TIMINGS.staleMs),
    slowMs: override("SLOW", DEFAULT_TIMINGS.slowMs),
  };
}

/** Test runs may shorten the write timings through MYSHAPE_RETRY_MS and _RESUME_MS. */
function writeTimings(): WriteTimings {
  if (!TEST_MODE) return DEFAULT_WRITE_TIMINGS;
  const delays = (process.env["MYSHAPE_RETRY_MS"] ?? "").split(",").map(Number);
  const resume = Number(process.env["MYSHAPE_RESUME_MS"]);
  return {
    ...DEFAULT_WRITE_TIMINGS,
    ...(delays.every((delay) => Number.isFinite(delay) && delay > 0)
      ? { retryDelaysMs: delays }
      : {}),
    ...(Number.isFinite(resume) && resume > 0 ? { resumeWindowMs: resume } : {}),
  };
}

function notifyDelay(): number {
  const configured = Number(process.env["MYSHAPE_NOTIFY_MS"]);
  return TEST_MODE && Number.isFinite(configured) && configured > 0 ? configured : NOTIFY_DELAY_MS;
}

/**
 * Hands the aggregator one notice about something that happened on the
 * board; under a fixed id, handing it in again does nothing.
 */
function submitNotice(
  service: Service,
  notice: Extract<Action, { kind: "notice" }>,
  topic: string | null,
  fixed?: FixedId,
): void {
  service.writes.submit(
    { channel: "auto", home: MAIN_HOME, task: null, topic, text: notice.text, action: notice },
    fixed,
  );
}

function submitScheduleNotice(service: Service, notice: ScheduleNotice): void {
  submitNotice(service, notice.action, notice.topic, notice.fixed);
}

/** Gives up on the not yet handed over notices of occurrences that have ended. */
function voidEndedNotices(service: Service): void {
  for (const id of endedNotices(service.board.schedules))
    service.writes.expire(id, "沒送：這一場已經結束");
}

/**
 * One check of the schedule clock (schedule-clock.ts): saves what it changed
 * with records by the board, then hands over its notices. When the change
 * cannot be saved nothing is handed over, and the next check tries again.
 * It never reads a home.
 */
function runClock(service: Service): BoardResponse {
  const result = tick(service.board.schedules, {
    topics: service.board.topics,
    nowMs: Date.now(),
  });
  if (result.change !== null) {
    const change = {
      file: "schedules" as const,
      next: result.change.store,
      records: result.change.records,
    };
    const saved = commitChange(commitTarget(service), service.board, change, {
      by: "board",
      label: labelOf(service),
    });
    if (!saved.ok) {
      log(`schedule clock could not save: ${saved.line}`);
      return refused(saved.line);
    }
    service.board = saved.board;
    service.version += 1;
    if (saved.appendError !== null) log(`records wait in the outbox: ${saved.appendError}`);
  }
  lifecycleTick(service);
  summaryGapTick(service);
  voidEndedNotices(service);
  service.writes.expireOverdue();
  for (const notice of result.notices) submitScheduleNotice(service, notice);
  return { ok: true, line: result.line };
}

/** Runs the clock every 30 seconds; a failed check is logged and the next one runs as usual. */
function startClock(service: Service): void {
  const check = (): void => {
    try {
      runClock(service);
    } catch (error) {
      log(`schedule clock failed: ${(error as Error).stack ?? String(error)}`);
    }
  };
  check();
  service.clock = setInterval(check, TICK_MS);
}

/** Records that a notice expired unsent, under its topic. */
function recordExpired(service: Service, record: WriteRecord): void {
  const at = expiresAt(record.action);
  const until = at === null ? "" : `（期限 ${localLabel(machineTimeZone(), at)}）`;
  const text = `${record.error ?? "沒送"}${until}：${record.text}`;
  saveRecords(service, [{ kind: "writes.expired", topic: record.topic, text }], "board");
}

function topicRef(service: Service, id: string): TopicRef {
  const name =
    service.board.topics.doc.topics[id]?.name ?? service.board.topics.archive.topics[id]?.name;
  return { id, name: name ?? id };
}

/**
 * Says which topics just became dispatchable and where they now stand, one
 * notice each. It reports what happened, never what to run.
 */
function notifyDispatchable(service: Service, ready: Dispatchable[]): void {
  for (const { id, reason } of ready) {
    const queue = topics.QUEUES.find((name) => service.board.topics.doc.queues[name].includes(id));
    if (queue === undefined || queue === "later") continue;
    const list = service.board.topics.doc.queues[queue];
    const index = list.indexOf(id);
    const place = index === list.length - 1 ? "最後" : `第 ${index + 1}`;
    const ref = topicRef(service, id);
    const what = reason === "reopened" ? "重開" : `離開「${topics.QUEUE_LABEL.later}」`;
    const text = `議題「${ref.name}」${what}，排在「${topics.QUEUE_LABEL[queue]}」${place}，現在可派`;
    submitNotice(service, { kind: "notice", event: "topic.dispatchable", text, topic: ref }, id);
  }
}

/**
 * Saves records only, through the same commit as every change; a failure is
 * logged, not thrown. Returns whether they were saved.
 */
function saveRecords(
  service: Service,
  records: [Draft, ...Draft[]],
  by: "captain" | "board",
): boolean {
  const change = { file: "topics" as const, next: service.board.topics, records };
  const saved = commitChange(commitTarget(service), service.board, change, {
    by,
    label: labelOf(service),
  });
  if (!saved.ok) {
    log(`could not save a record: ${saved.line}`);
    return false;
  }
  service.board = saved.board;
  if (saved.appendError !== null) log(`records wait in the outbox: ${saved.appendError}`);
  service.version += 1;
  return true;
}

/** The record of handing the waiting writes over, oldest first, saved before they go. */
function recordRelease(service: Service, ids: string[]): boolean {
  const name = readBinding(service.paths.binding, UID);
  const who = name.kind === "ok" ? name.binding.name : labelOf(service);
  const text = `接上 ${who}，依序送出等著的 ${ids.length} 筆：${ids.join("、")}`;
  return saveRecords(service, [{ kind: "writes.released", topic: null, text }], "board");
}

/** After the captain confirmed a program: waiting writes go, and reading starts again. */
function programConfirmed(service: Service): void {
  service.writes.releaseWaiting();
  service.poller.touch();
  void service.poller.readNow(MAIN_HOME);
  service.version += 1;
}

/** The states of a page write that is still being sent. */
const SENDING: readonly WriteState[] = ["waiting", "sending", "retrying"];

/**
 * What the board knows of its own answer to `home`/`task`: its hold.answered
 * record (whose outcome is the answer or its label), a write still being
 * sent, or neither.
 */
function pageAnswerState(
  service: Service,
  home: string,
  task: string,
  answers: string[],
): PageAnswer {
  const recorded = service.journal.events.some(
    (event) =>
      event.src === "board" &&
      event.kind === "hold.answered" &&
      event.home === home &&
      event.task === task &&
      answers.includes(event.outcome ?? ""),
  );
  if (recorded) return "recorded";
  const sending = [...service.writes.records.values()].some(
    (write) =>
      write.action.kind === "answer" &&
      write.home === home &&
      write.task === task &&
      SENDING.includes(write.state),
  );
  return sending ? "pending" : "none";
}

/**
 * Records the decisions one good read of `home` opened or closed, then
 * remembers what the read showed. Records first, memory second: a crash in
 * between reads the same piece again, and the records' keys keep it once.
 */
function recordDecisions(
  service: Service,
  home: string,
  report: HomeReport,
  readStartedAt: number,
): void {
  const homes = service.poller.snapshots();
  const step = decisionStep({
    home,
    previous: service.decisions.get(home),
    report,
    readAt: epochSeconds(),
    readStartedAt,
    saved: (key) => service.journal.hasKey(key),
    topicOf: (task, origin) => {
      const own = placeTask(service.board.topics, homes, home, task).topic;
      if (own !== null || origin === "") return own;
      return placeTask(service.board.topics, homes, home, origin).topic;
    },
    pageAnswer: (task, answers) => pageAnswerState(service, home, task, answers),
  });
  const [first, ...rest] = step.drafts;
  if (first !== undefined) {
    const before = service.board;
    saveRecords(service, [first, ...rest], "board");
    // A record that could not be saved is read again next time, so nothing is remembered yet.
    if (service.board === before) return;
  }
  service.decisions.set(home, step.next);
}

/** Records how a page write that changes another home ended, and re-reads that home. */
function recordFinished(service: Service, record: WriteRecord): void {
  const draft = deliveryRecord(record);
  if (draft === null) return;
  saveRecords(service, [draft], record.state === "delivered" ? "captain" : "board");
  void service.poller.readNow(record.home);
}

/**
 * Returns `task`'s tag text in `home` from a read that starts now ("" when it
 * has none), or null when the read failed. A board that has not read the root
 * home since it started does not know the further homes yet, so it reads the
 * root home first.
 */
async function readTags(service: Service, home: string, task: string): Promise<string | null> {
  if (!service.poller.knows(home)) await service.poller.readNow(MAIN_HOME);
  const tags = await freshTags(service.poller, home, task);
  if (tags === null) return null;
  return Object.hasOwn(tags, task) ? (tags[task] as string) : "";
}

/** The aggregator block kept from an earlier start, or null. */
function loadAggregator(file: string): Aggregator | null {
  let raw: unknown = null;
  try {
    raw = readJsonFile(file);
  } catch {
    return null;
  }
  return parseAggregator(raw);
}

/** Keeps the root report's aggregator block, so texts written before the next read can use it. */
function rememberAggregator(service: Service, aggregator: Aggregator | null): void {
  if (JSON.stringify(aggregator) === JSON.stringify(service.aggregator)) return;
  service.aggregator = aggregator;
  if (aggregator === null) fs.rmSync(service.paths.aggregator, { force: true });
  else writeFileAtomic(service.paths.aggregator, `${JSON.stringify(aggregator)}\n`, 0o644);
  service.version += 1;
}

/** Loads everything the board keeps on disk and returns the running service's state. */
function loadService(boot: Boot): Service {
  const { paths } = boot;
  fs.mkdirSync(paths.boardDataDir, { recursive: true });
  for (const dir of [paths.runtimeDir, paths.dataDir, paths.boardDataDir]) {
    for (const name of removeStaleTemps(dir)) log(`removed stale temp file ${name} in ${dir}`);
  }
  const timings = pollTimings();
  const journal = new Journal(paths.events);
  const aggregator = loadAggregator(paths.aggregator);
  const starting = { ...boot, journal, records: 0 };
  const loaded = loadBoard(commitTarget(starting), aggregator?.label ?? DEFAULT_LABEL);
  for (const problem of loaded.appendErrors) log(`records wait in the outbox: ${problem}`);
  const run = commandRunner(boot.config, (role) => programGate(service)(role));
  const bump = (): void => {
    service.version += 1;
  };
  const decisions = new DecisionStore(paths.decisions);
  const goLive = loadGoLive(paths.summaryGaps, Date.now());
  if (goLive.problem !== null) log(goLive.problem);
  const snoozes = readSnoozes(paths.snoozes);
  if (snoozes.problem !== null) log(snoozes.problem);
  const service: Service = {
    ...boot,
    board: loaded.board,
    decisions,
    journal,
    records: starting.records,
    summaries: new Summaries(paths.summaries),
    timings,
    version: 1,
    ipc: null,
    pipeKey: null,
    clock: null,
    lifecycleShown: "",
    goLive: goLive.since,
    gapsShown: "",
    snoozes: snoozes.snoozes,
    aggregator,
    poller: new Poller(
      run,
      journal,
      new Offsets(paths),
      timings,
      {
        onChange: bump,
        onAggregator: (reported) => rememberAggregator(service, reported),
        closedCursor: (home) => decisions.get(home)?.cursor ?? null,
        onReport: (home, report, startedAt) => {
          recordDecisions(service, home, report, startedAt);
          lifecycleTick(service);
          // A deliverer that may run again without a start or a confirmation
          // (a binding put back as it was) hands its waiting writes over here.
          if (home === MAIN_HOME) service.writes.releaseWaiting();
        },
        onCursorRefused: (home) => decisions.forget(home),
      },
      () => roleReason(roleCheck(service, "feed")),
    ),
    confirm: new ConfirmStore(),
    notifier: new DispatchNotifier(notifyDelay(), fileStore(paths.notifyPending), (ready) =>
      notifyDispatchable(service, ready),
    ),
    writes: new WriteEngine(
      paths.audit,
      {
        run,
        blocked: () => roleReason(roleCheck(service, "deliver")),
        onRelease: (ids) => recordRelease(service, ids),
        readTags: (home, task) => readTags(service, home, task),
        onChange: bump,
        onFinished: (record) => recordFinished(service, record),
        onExpired: (record) => recordExpired(service, record),
      },
      writeTimings(),
    ),
  };
  const reasons = blockedReasons(service);
  if (reasons.length > 0) log(`not connected to an aggregator: ${reasons.join("; ")}`);
  service.writes.resumeUnfinished();
  announceConfirmed(service, loaded.confirmed);
  service.notifier.start(service.board.topics);
  startClock(service);
  service.poller.start();
  return service;
}

/**
 * Tells the agent side which leftover proposals this start confirmed (their
 * records were saved with the change); it may still be waiting for the
 * captain to confirm them.
 */
function announceConfirmed(service: Service, confirmed: LeftoverProposal[]): void {
  if (confirmed.length === 0) return;
  const lines = confirmed.map(
    (proposal) =>
      `議題「${proposal.name}」已確認，排在「${topics.QUEUE_LABEL[proposal.queue]}」最後（id：${proposal.id}）`,
  );
  const text = `看板不再等確認，還在提議中的議題已確認：${lines.join("；")}`;
  submitNotice(service, { kind: "notice", event: "topic.confirmed", text }, null);
}

/**
 * Tells the agent side what the captain decided on the page. The agent
 * proposes closings and then waits; without this it would learn the outcome
 * only by asking.
 */
function notifyDecision(service: Service, notices: PageNotice[]): void {
  for (const notice of notices) {
    const text = `使用者在看板上：${notice.line}`;
    submitNotice(
      service,
      {
        kind: "notice",
        event: notice.event,
        text,
        ...(notice.topic === null ? {} : { topic: topicRef(service, notice.topic) }),
      },
      notice.topic,
    );
  }
}

/**
 * Runs one operation from the table (ops.ts). `fromPage` is true for the
 * browser API: only then is the agent side told what the captain decided,
 * since over the socket it is the agent itself asking. Once a change is
 * saved it is in effect, so its notices go out even when its records could
 * not be appended yet.
 */
function topicOp(
  service: Service,
  op: string,
  args: Record<string, unknown>,
  fromPage = false,
): BoardResponse {
  const before = service.board;
  const who = {
    label: labelOf(service),
    agent: service.aggregator?.name ?? DEFAULT_LABEL,
    now: now(),
    records: boardRecords(service),
    zone: machineTimeZone(),
    stalls: () => evaluateBoard(viewInput(service)).view.stalls,
  };
  const applied = applyOperation(commitTarget(service), before, { op, args, fromPage }, who);
  if (applied.committed !== null) {
    if (applied.committed === "topics")
      service.notifier.observe(before.topics, applied.board.topics, applied.dispatchable);
    service.board = applied.board;
    service.version += 1;
    if (applied.appendError !== null) log(`records wait in the outbox: ${applied.appendError}`);
  }
  notifyDecision(service, applied.decisions);
  for (const notice of applied.notices) submitTodoNotice(service, notice);
  for (const notice of applied.scheduleNotices) submitScheduleNotice(service, notice);
  for (const ask of applied.messages) submitAsk(service, ask);
  if (applied.committed !== null) voidEndedNotices(service);
  return applied.response;
}

/** Hands the aggregator the captain's 請 <aggregator> 處理 as a message under its topic, once by its fixed id. */
function submitAsk(service: Service, ask: AskMessage): void {
  service.writes.submit(
    {
      channel: "browser",
      home: MAIN_HOME,
      task: null,
      topic: ask.topic,
      text: ask.text,
      action: { kind: "message", topic: topicRef(service, ask.topic), text: ask.text },
    },
    { id: ask.id },
  );
}

/** Starts answering browser requests on the port this process already holds. */
function serveBrowser(service: Service): void {
  const dist = path.dirname(fileURLToPath(import.meta.url));
  const publicDir = path.join(dist, "..", "public");
  serveBoard(service.web, {
    port: service.config.port,
    tokenFile: service.paths.token,
    assetDirs: [publicDir, path.join(dist, "page")],
    indexFile: path.join(publicDir, "index.html"),
    remote: remoteAccess(service.paths.remote, log),
    api: createApi({
      bootId: service.bootId,
      version: () => viewVersion(service),
      view: () => boardView(service),
      touch: () => service.poller.touch(),
      refresh: () => service.poller.refreshAll(),
      topicOp: (op, args) => topicOp(service, op, args, true),
      actionContext: () => actionContext(service),
      writes: service.writes,
      confirm: service.confirm,
      programToConfirm: (role) => {
        const found = programsToConfirm(service).find((entry) => entry.roles.includes(role));
        return found ?? roleReason(roleCheck(service, role)) ?? "這支程式不需要確認。";
      },
      programConfirmed: () => programConfirmed(service),
      hashtagTopics: (name) => hashtagTopics(service, name),
      scheduleOf: (topic) =>
        scheduleOfTopic(service.board.schedules, service.board.topics, topic)?.id ?? null,
      snoozeCard: (body) => snoozeCard(service, body),
    }),
    // Only the path is recorded: a query string could carry a token someone pasted into the URL.
    onRejected: (reason, request) => {
      const entry = {
        ts: new Date().toISOString(),
        rejected: reason,
        host: request.headers.host ?? null,
        origin: request.headers.origin ?? null,
        path: (request.url ?? "").split("?")[0] ?? null,
      };
      appendLine(service.paths.audit, JSON.stringify(entry), PRIVATE_FILE);
    },
  });
}

/** Listens for myshape.sh on `socket`, the one name this run worked out (a path, or a pipe). */
function bindSocket(service: Service, socket: string): void {
  const { paths } = service;
  const isFile = socketIsFile(socket);
  if (isFile) fs.rmSync(socket, { force: true });
  const ipc = net.createServer((connection) => serveConnection(service, connection));
  ipc.on("error", (error) =>
    failStartup(
      paths,
      `${isFile ? "socket" : "named pipe"} 綁不起來（${error.message}）`,
      "檢查 state/myshape 的權限",
    ),
  );
  const previousMask = process.umask(0o177);
  ipc.listen(socket, () => {
    process.umask(previousMask);
    service.ipc = ipc;
    serveBrowser(service);
    fs.rmSync(paths.startupError, { force: true });
    log(`ready on port ${service.config.port}, commit ${service.config.commit}`);
  });
}

function becomeTheBoard(boot: Boot): void {
  const { paths, config } = boot;
  // Claim the pid file before the slow part of startup: a second board started
  // meanwhile reads it to learn the port is held by a board, not a stranger.
  writeFileAtomic(paths.pid, `${process.pid}\n`, PRIVATE_FILE);
  let service: Service;
  try {
    service = loadService(boot);
  } catch (error) {
    failStartup(paths, (error as Error).message, "修好或移開那個檔之後再試");
  }
  if (!fs.existsSync(paths.token)) {
    writeFileAtomic(paths.token, `${crypto.randomBytes(32).toString("hex")}\n`, PRIVATE_FILE);
  }
  writeFileAtomic(paths.port, `${config.port}\n`, PRIVATE_FILE);
  process.removeAllListeners("SIGTERM").on("SIGTERM", () => shutdown(service));
  process.removeAllListeners("SIGINT").on("SIGINT", () => shutdown(service));
  let socket = paths.socket;
  if (process.platform === "win32") {
    // This run holds the port, so it is the board: give its pipe a fresh name,
    // and listen on exactly that name, whatever the key file says later.
    try {
      const made = newPipeKey(paths.pipeKey);
      socket = made.pipe;
      service.pipeKey = made.key;
    } catch (error) {
      failStartup(
        paths,
        `pipe-key 寫不進去（${(error as Error).message}）`,
        "檢查 state/myshape 的權限",
      );
    }
  }
  bindSocket(service, socket);
}

/** The proof in a health answer's first line, if it has one. */
function proofIn(answer: string): unknown {
  try {
    const response = JSON.parse(answer.split("\n")[0] ?? "") as unknown;
    const data = isRecord(response) ? response["data"] : undefined;
    return isRecord(data) ? data["proof"] : undefined;
  } catch {
    return undefined;
  }
}

/** The port is taken: exit quietly if a board already answers, else report who holds it. */
function yieldOrFail(boot: Boot): void {
  const { paths, config } = boot;
  const holderIsNotBoard = (): never =>
    failStartup(paths, `埠 ${config.port} 被別的程式佔用`, "在 config/myshape-port 寫另一個埠號");
  const holder = readPidFile(paths.pid);
  if (holder !== null && holder !== process.pid && isAlive(holder)) {
    log(`board ${holder} already holds the port; exiting`);
    process.exit(0);
  }
  // On Windows the pipe is this home's board only if it proves the key
  // (pipe-proof.ts): the name of a key left behind may be held by another account.
  const { socket, key } = endpointOf(paths.runtimeDir);
  const nonce = key === null ? null : newNonce();
  const probe = net.connect(socket);
  const timer = setTimeout(holderIsNotBoard, HEALTH_PROBE_MS);
  let answer = "";
  probe.setEncoding("utf8");
  probe.on("connect", () =>
    probe.write(
      `${JSON.stringify({ v: 1, op: "health", args: nonce === null ? {} : { nonce } })}\n`,
    ),
  );
  probe.on("data", (chunk: string) => {
    answer += chunk;
    if (nonce !== null && !answer.includes("\n")) return;
    clearTimeout(timer);
    probe.destroy();
    if (key !== null && nonce !== null && !provesKey(key, nonce, proofIn(answer))) {
      log("the pipe answered without proving this home's pipe key");
      holderIsNotBoard();
    }
    log("another board already holds the port; exiting");
    process.exit(0);
  });
  probe.on("error", () => {
    clearTimeout(timer);
    holderIsNotBoard();
  });
}

function main(): void {
  const { config } = parseConfigArgs(process.argv.slice(2));
  const paths = boardPaths(config);
  const socket = paths.socket;
  const socketBytes = Buffer.byteLength(socket);
  if (socketIsFile(socket) && socketBytes > SOCKET_PATH_MAX) {
    failStartup(
      paths,
      `socket 路徑太長（${socketBytes} 位元組，上限 ${SOCKET_PATH_MAX}）`,
      "home 的路徑太深，請把 home 搬到較短的路徑",
    );
  }
  const web = http.createServer((_request, response) => {
    response.writeHead(404, { "Content-Type": "text/plain" });
    response.end("not found\n");
  });
  const boot: Boot = {
    config,
    paths,
    bootId: crypto.randomBytes(8).toString("hex"),
    startedAt: now(),
    web,
  };
  web.once("error", (error: NodeJS.ErrnoException) => {
    if (error.code === "EADDRINUSE") yieldOrFail(boot);
    else
      failStartup(
        paths,
        `埠 ${config.port} 綁不起來（${error.message}）`,
        "在 config/myshape-port 寫另一個埠號",
      );
  });
  web.listen(config.port, "127.0.0.1", () => becomeTheBoard(boot));
  process.on("SIGTERM", () => shutdown(boot));
  process.on("SIGINT", () => shutdown(boot));
}

main();
