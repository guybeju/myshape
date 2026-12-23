// The browser API: what each /api/ route does once a request has passed the
// checks in http.ts. Topic operations are the same ones myshape.sh uses.
import * as actions from "./actions.js";
import { ROLES } from "./binding.js";
import type { Role } from "./binding.js";
import type { ActionContext, ActionResult } from "./actions.js";
import { bindingOf } from "./confirm.js";
import type { ConfirmStore } from "./confirm.js";
import { textField } from "./files.js";
import type { ApiHandler, ApiReply } from "./http.js";
import type { BoardResponse } from "./protocol.js";
import type { Report, ReportProblem } from "./report-file.js";
import type { WriteEngine } from "./writes.js";

/** What the API needs from the running service. */
export interface ApiHost {
  bootId: string;
  version: () => string;
  view: () => Record<string, unknown>;
  /** Records that a viewer is present, which keeps polling going. */
  touch: () => void;
  refresh: () => Promise<void>;
  topicOp: (op: string, args: Record<string, unknown>) => BoardResponse;
  actionContext: () => ActionContext;
  writes: WriteEngine;
  confirm: ConfirmStore;
  /** The program of a role waiting for the captain's confirmation, or why there is none to confirm. */
  programToConfirm: (role: Role) => ProgramToConfirm | string;
  /** Called after a confirmation is saved. */
  programConfirmed: () => void;
  /** The ids of the topics that carry the hashtag spelled `name` (any case or width), sorted. */
  hashtagTopics: (name: string) => string[];
  /** The id of the schedule on `topic` (merges followed), or null when it has none. */
  scheduleOf: (topic: string) => string | null;
  /**
   * The report ended occurrence `key` linked, or its part number `part` did
   * (from 1); why it cannot be opened; null when there is no such link.
   */
  resultReport: (key: string, part: number | null) => Report | ReportProblem | null;
  /** The captain's 延後 or 取消延後 on one card of 待辦, kept in its own file and nowhere else (snoozes.ts). */
  snoozeCard: (body: Record<string, unknown>) => BoardResponse;
}

/** What the captain confirms: computed by the service at both steps, never taken from the request. */
export interface ProgramToConfirm {
  path: string;
  sha256: string;
  binding_sha256: string;
  roles: Role[];
}

type Body = Record<string, unknown>;
type Route = (host: ApiHost, body: Body, query: URLSearchParams) => ApiReply | Promise<ApiReply>;

function ok(body: Record<string, unknown> = {}): ApiReply {
  return { status: 200, body: { ok: true, ...body } };
}

function fail(status: number, error: string, message: string): ApiReply {
  return { status, body: { error, message } };
}

function field(body: Body, name: string): string {
  return textField(body, name);
}

function fromTopicOp(response: BoardResponse): ApiReply {
  if (response.ok) return ok({ line: response.line });
  return response.code === "usage"
    ? fail(400, "usage", response.line)
    : fail(409, "refused", response.line);
}

function fromAction(result: ActionResult): ApiReply {
  return result.ok ? ok({ write_id: result.write.id }) : fail(409, "refused", result.line);
}

function fromProblem(problem: string | null): ApiReply {
  return problem === null ? ok() : fail(409, "refused", problem);
}

/** A topic route: the body goes to the topic operation of the same name. */
function topicRoute(op: string): Route {
  return (host, body) => fromTopicOp(host.topicOp(op, body));
}

/**
 * The view a state reply carries. Without `topic` it is the whole view. With
 * `topic` (the page asks so; empty on the home page) `updates` holds only that
 * topic's, the only ones a page shows (page/topic.ts updateRows): most of a
 * busy board's view is updates of topics nobody has open.
 */
export function stateView(
  view: Record<string, unknown>,
  topic: string | null,
): Record<string, unknown> {
  const updates = view["updates"];
  if (topic === null || !Array.isArray(updates)) return view;
  return {
    ...view,
    updates: updates.filter(
      (update: { topic?: unknown }) => topic !== "" && update.topic === topic,
    ),
  };
}

const state: Route = (host, _body, query) => {
  host.touch();
  const current = `${host.bootId}:${host.version()}`;
  return query.get("v") === current
    ? ok({ changed: false })
    : ok({ changed: true, ...stateView(host.view(), query.get("topic")) });
};

const refresh: Route = async (host) => {
  host.touch();
  await host.refresh();
  return ok();
};

/** A drop with neither "before" nor "after" lands at the end of the queue. */
const move: Route = (host, body) => {
  const anchored = body["before"] !== undefined || body["after"] !== undefined;
  return fromTopicOp(host.topicOp("move", anchored ? body : { ...body, last: true }));
};

/**
 * Runs `act` only on the second of two requests. The first request, without a
 * code, gets one bound to `binding`, with what the step `shows` of it; the
 * second must return it for the same binding.
 */
function twoStep(
  host: ApiHost,
  body: Body,
  binding: string,
  act: () => ApiReply,
  shows: Record<string, unknown> = {},
): ApiReply {
  const code = body["confirm"];
  if (code === undefined) return ok({ ...shows, ...host.confirm.issue(binding) });
  if (typeof code !== "string" || !host.confirm.redeem(code, binding)) {
    return fail(409, "confirm", "確認已失效或對象變了，請重新操作一次。");
  }
  return act();
}

const merge: Route = (host, body) => {
  const from = field(body, "from");
  const into = field(body, "into");
  return twoStep(host, body, bindingOf("merge", from, into), () =>
    fromTopicOp(host.topicOp("merge", { from, into })),
  );
};

/**
 * The day a deferral comes back. The board works it out once, when it issues
 * the code; the second step names the day the page showed, which the code is
 * bound to, so the day shown is the day sent whatever the time is then.
 */
function returnDay(days: number, body: Body): string {
  return body["confirm"] === undefined ? actions.daysLater(Date.now(), days) : field(body, "until");
}

/**
 * Answering closes, releases or defers the hold, as the hold recorded for the
 * option picked, and cannot be taken back, so it always takes two steps. The
 * code is bound to the question and that outcome, with the day a deferral
 * comes back, so a hold rewritten between the steps is refused.
 */
const answer: Route = (host, body) => {
  const context = host.actionContext();
  const home = field(body, "home");
  const task = field(body, "task");
  const text = field(body, "answer");
  const hold = actions.findHold(context, home, task);
  if (hold === undefined)
    return fail(409, "refused", "這個待決事項已經不在了（可能已經有人答了）。");
  const label = field(body, "label");
  const plan = actions.answerPlan(hold, label);
  const day = plan.mode === "defer" ? { until: returnDay(plan.days, body) } : {};
  const does = plan.mode === "defer" ? `defer:${String(plan.days)}:${day.until}` : plan.mode;
  const binding = bindingOf("answer", home, task, hold.question, text, does);
  const input = { home, task, answer: text, label, ...day };
  return twoStep(
    host,
    body,
    binding,
    () => fromAction(actions.answer(context, input, "browser")),
    day,
  );
};

/**
 * The captain's 不做了 and 好，撤下: the item leaves the page and cannot be put
 * back by the captain, so both take two steps, bound to the item.
 */
function todoClose(op: string): Route {
  return (host, body) => {
    const task = field(body, "task");
    return twoStep(host, body, bindingOf(op, task), () => fromTopicOp(host.topicOp(op, { task })));
  };
}

/** Resending a write whose outcome is unknown may duplicate it, so that case takes two steps. */
const resend: Route = (host, body) => {
  const id = field(body, "write_id");
  const record = host.writes.records.get(id);
  const unknown = record !== undefined && record.state === "unknown";
  const act = (): ApiReply => fromProblem(host.writes.resend(id, unknown));
  return unknown ? twoStep(host, body, bindingOf("resend", id), act) : act();
};

/**
 * Lets the board run a program it cannot vouch for, in two steps. The request
 * names only the role; the program's path and the SHA-256 of its bytes and of
 * the binding are read by the service at both steps, so a program or binding
 * that changed in between is refused.
 */
const confirmProgram: Route = (host, body) => {
  const role = ROLES.find((name) => name === body["role"]);
  if (role === undefined) return fail(400, "usage", "role 要是 feed 或 deliver。");
  const program = host.programToConfirm(role);
  if (typeof program === "string") return fail(409, "refused", program);
  const binding = bindingOf(
    "program-confirm",
    program.path,
    program.sha256,
    program.binding_sha256,
  );
  return twoStep(host, body, binding, () => {
    const reply = fromTopicOp(host.topicOp("program-confirm", { ...program }));
    if (reply.status === 200) host.programConfirmed();
    return reply;
  });
};

/**
 * Renaming, merging or deleting a whole hashtag changes every topic that
 * carries it, so it takes two steps. The first answers which topics, as the
 * service reads them; the code is bound to that list, so a topic that gained
 * or lost the hashtag in between makes the second step refuse.
 */
function wholeHashtag(op: string, second: string | null): Route {
  return (host, body) => {
    const name = field(body, "name");
    const other = second === null ? "" : field(body, second);
    const topics = host.hashtagTopics(name);
    const into = op === "hashtag-merge" ? host.hashtagTopics(other) : [];
    const binding = bindingOf(op, name, other, topics.join(","), into.join(","));
    const args = second === null ? { name } : { name, [second]: other };
    // The first step also names the topics, for the captain to see before confirming.
    if (body["confirm"] === undefined) return ok({ topics, ...host.confirm.issue(binding) });
    return twoStep(host, body, binding, () => fromTopicOp(host.topicOp(op, args)));
  };
}

/**
 * The captain deleting a schedule: the page cannot take that back (undo is
 * only for the aggregator's changes), so it takes two steps. The code is
 * bound to the topic and the schedule on it, so a schedule deleted and made
 * again in between makes the second step refuse.
 */
const scheduleDelete: Route = (host, body) => {
  const topic = field(body, "topic");
  const id = host.scheduleOf(topic);
  if (id === null) return fail(409, "refused", `議題 ${topic} 沒有排程。`);
  return twoStep(host, body, bindingOf("schedule-delete", topic, id), () =>
    fromTopicOp(host.topicOp("schedule-delete", { topic })),
  );
};

/** What the page's 這一場結束 sends; `schedule close` itself takes more. */
const CLOSE_FIELDS = ["key", "outcome"];

/**
 * The captain ending an open occurrence. Only the fields the page sends go
 * on, and any other refuses the request: a field the command has or gets
 * (a link, parts) stays closed to a browser.
 */
const scheduleClose: Route = (host, body) => {
  const other = Object.keys(body).find((name) => !CLOSE_FIELDS.includes(name));
  if (other !== undefined) return fail(400, "usage", `頁面結束一場不收 ${other} 這個欄位。`);
  const { key, outcome } = body;
  return fromTopicOp(host.topicOp("schedule-close", { key, outcome }));
};

/** A part's number as the page was given it; an occurrence has at most 20 (schedule-result.ts). */
const PART_NUMBER = /^[1-9]\d?$/;

/**
 * A report an ended occurrence linked. The request names the occurrence and,
 * for a sub-item, its number; the board looks up the link it stored itself.
 */
const scheduleResult: Route = (host, _body, query) => {
  const part = query.get("part");
  if (part !== null && !PART_NUMBER.test(part))
    return fail(400, "usage", "part 要是子項目的號碼。");
  const found = host.resultReport(query.get("key") ?? "", part === null ? null : Number(part));
  if (found === null) return fail(404, "not-found", "這一場的結果已經不在看板上了。");
  if ("text" in found) return ok({ report: found });
  return found.gone
    ? fail(404, "gone", `${found.problem}。`)
    : fail(409, "refused", `這個檔案看板不能打開：${found.problem}。`);
};

/** Every browser API route, as "<method> <path>". */
export const ROUTES: Record<string, Route> = {
  "GET state": state,
  "GET schedules/result": scheduleResult,
  "POST refresh": refresh,
  "POST topics/move": move,
  "POST topics/rename": topicRoute("rename"),
  "POST topics/goal": topicRoute("goal"),
  "POST topics/archive": topicRoute("archive"),
  "POST topics/reopen": topicRoute("reopen"),
  "POST topics/keep": topicRoute("keep"),
  "POST topics/merge": merge,
  "POST agents/tag": (host, body) =>
    fromAction(
      actions.tagAgent(
        host.actionContext(),
        field(body, "home"),
        field(body, "task"),
        field(body, "topic"),
        "browser",
      ),
    ),
  "POST messages": (host, body) =>
    fromAction(
      actions.message(host.actionContext(), field(body, "topic"), field(body, "text"), "browser"),
    ),
  "POST cards/snooze": (host, body) => fromTopicOp(host.snoozeCard(body)),
  "POST direct": (host, body) =>
    fromAction(
      actions.direct(
        host.actionContext(),
        field(body, "home"),
        field(body, "task"),
        field(body, "text"),
        "browser",
      ),
    ),
  "POST holds/answer": answer,
  "POST todos/claim": (host, body) =>
    fromTopicOp(host.topicOp("todo-claim", { task: field(body, "task") })),
  "POST todos/drop": todoClose("todo-drop"),
  "POST todos/takedown": todoClose("todo-takedown"),
  "POST lifecycle/answer": topicRoute("lifecycle-answer"),
  "POST lifecycle/settings": topicRoute("lifecycle-settings"),
  "POST writes/resend": resend,
  "POST writes/ignore": (host, body) => fromProblem(host.writes.ignore(field(body, "write_id"))),
  "POST programs/confirm": confirmProgram,
  "POST hashtags/add": topicRoute("hashtag-add"),
  "POST hashtags/remove": topicRoute("hashtag-remove"),
  "POST hashtags/rename": wholeHashtag("hashtag-rename", "to"),
  "POST hashtags/merge": wholeHashtag("hashtag-merge", "into"),
  "POST hashtags/delete": wholeHashtag("hashtag-delete", null),
  "POST hashtags/lock": topicRoute("hashtag-lock"),
  "POST hashtags/color": topicRoute("hashtag-color"),
  "POST hashtags/settings": topicRoute("hashtag-settings"),
  "POST hashtags/revert": topicRoute("hashtag-revert"),
  "POST hashtags/seen": topicRoute("hashtag-seen"),
  "POST views/save": topicRoute("view-save"),
  "POST views/delete": topicRoute("view-delete"),
  "POST schedules/add": topicRoute("schedule-add"),
  "POST schedules/edit": topicRoute("schedule-edit"),
  "POST schedules/pause": topicRoute("schedule-pause"),
  "POST schedules/resume": topicRoute("schedule-resume"),
  "POST schedules/skip": topicRoute("schedule-skip"),
  "POST schedules/run": topicRoute("schedule-run"),
  "POST schedules/rt": topicRoute("schedule-rt"),
  "POST schedules/delete": scheduleDelete,
  "POST schedules/close": scheduleClose,
  "POST schedules/settings": topicRoute("schedule-settings"),
  "POST schedules/lock": topicRoute("schedule-lock"),
  "POST schedules/pause-all": topicRoute("schedule-pause-all"),
  "POST schedules/revert": topicRoute("schedule-revert"),
  "POST schedules/seen": topicRoute("schedule-seen"),
};

export function createApi(host: ApiHost): ApiHandler {
  return async (method, route, query, body) => {
    const handler = ROUTES[`${method} ${route}`];
    return handler === undefined
      ? fail(404, "not-found", "沒有這個 API。")
      : handler(host, body, query);
  };
}
