// The page's controller (controller.ts and the modules it wires): its polls,
// the two steps of a confirmation, the changes it shows before the board
// answers, the URL, and the controls that change only the page.
// The board is a fake that answers each request only when the test says so.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Queue } from "#board/topics.js";
import { createController } from "./controller.js";
import type { Controller } from "./controller.js";
import { NO_FILTER, filterHash } from "./filter.js";
import type { Filter } from "./filter.js";
import { withMove } from "./optimistic.js";
import { ORDER_KEY } from "./sort.js";
import type { View, WriteView } from "./state.js";

interface Request {
  method: string;
  path: string;
  body: Record<string, unknown>;
  answer: (status: number, data?: Record<string, unknown>) => void;
  fail: () => void;
}

/** The requests the page sent that the board has not answered yet, oldest first. */
let open: Request[] = [];
/** Every request the page sent, as "<method> <path> <body>". */
let sent: string[] = [];
/** The query of every state request the page sent. */
let polls: string[] = [];
/** The query of every report the page asked for. */
let reportsAsked: string[] = [];
let toasts: string[] = [];
/** The countdown each toast had, in the order of `toasts`. */
let countdowns: (number | undefined)[] = [];
let draws = 0;

const HOLD = {
  home: "main",
  task: "t1",
  topic: "a",
  question: "要合併嗎？",
  on_answer: "release",
  on_answer_recorded: true,
};
const PROGRAM = { path: "/agg/feed.mjs", sha256: "a".repeat(64), roles: ["feed"] };

function board(changes: Record<string, unknown> = {}): View {
  return {
    boot_id: "boot",
    version: "1",
    code_commit: "c",
    aggregator: { label: "agg", connected: true, confirm: [PROGRAM] },
    hashtags: { views: [], settings: { default_view: null }, topics: {}, hashtags: [] },
    topics: { a: { name: "A" }, b: { name: "B" } },
    queues: { high: ["a"], normal: ["b"], later: [] },
    agents: [{ home: "main", task: "t2", topic: null, unsorted_reason: "沒有標記" }],
    holds: [HOLD],
    snoozes: [],
    schedules: { series: [{ id: "s1", topic: "a" }] },
    updates: [],
    ...changes,
  } as unknown as View;
}

function stubBrowser(hash: string): void {
  open = [];
  sent = [];
  polls = [];
  reportsAsked = [];
  toasts = [];
  countdowns = [];
  draws = 0;
  vi.stubGlobal("location", { hash, pathname: "/", hostname: "127.0.0.1", reload: vi.fn() });
  vi.stubGlobal("history", { replaceState: vi.fn() });
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: vi.fn() });
  vi.stubGlobal("window", { scrollTo: vi.fn() });
  vi.stubGlobal("document", { hidden: false });
  vi.stubGlobal(
    "fetch",
    vi.fn(
      (url: string, init: RequestInit) =>
        new Promise((resolve, reject) => {
          const method = init.method ?? "GET";
          const path = url.replace(/^\/api\//, "").replace(/\?.*$/, "");
          const body = init.body === undefined ? {} : (JSON.parse(String(init.body)) as object);
          sent.push(`${method} ${path} ${JSON.stringify(body)}`);
          if (path === "state") polls.push(url.replace(/^[^?]*\?/, ""));
          if (path === "schedules/result") reportsAsked.push(url.replace(/^[^?]*\?/, ""));
          const request: Request = {
            method,
            path,
            body: body as Record<string, unknown>,
            answer: (status, data = {}) => {
              open = open.filter((entry) => entry !== request);
              resolve({ status, json: () => Promise.resolve(data) });
            },
            fail: () => {
              open = open.filter((entry) => entry !== request);
              reject(new TypeError("Failed to fetch"));
            },
          };
          open.push(request);
          init.signal?.addEventListener("abort", () => {
            open = open.filter((entry) => entry !== request);
            reject(new DOMException("aborted", "AbortError"));
          });
        }),
    ),
  );
}

/** A page that holds `view`, as after its first poll, opened at `hash`. */
function start(view: View | null = board(), hash = ""): Controller {
  stubBrowser(hash);
  const control = createController("token", {
    draw: () => {
      draws += 1;
    },
    toast: (text, countdownUntil) => {
      toasts.push(text);
      countdowns.push(countdownUntil);
    },
  });
  Object.assign(control.page, { view, updatesOf: "" });
  return control;
}

/** Lets every reply the board gave run its course through the page. */
async function settle(): Promise<void> {
  if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(0);
  else await new Promise((resolve) => setTimeout(resolve, 0));
}

/** The oldest unanswered request to `path`; fails the test when there is none. */
function waiting(path: string): Request {
  const request = open.find((entry) => entry.path === path);
  if (request === undefined)
    throw new Error(`no request to ${path} waits; sent: ${sent.join(" | ")}`);
  return request;
}

/** Answers the oldest unanswered request to `path`, then lets the page take the reply in. */
async function reply(path: string, status: number, data: Record<string, unknown> = {}) {
  waiting(path).answer(status, data);
  await settle();
}

/** Answers the page's waiting state request with `view`, or with nothing new. */
function state(view: View | null): Promise<void> {
  return reply("state", 200, view === null ? { changed: false } : { changed: true, ...view });
}

function code(name = "code"): Record<string, unknown> {
  return { ok: true, confirm: name, expires_at: Date.now() + 60_000 };
}

/** The board after a change of its own: topic a renamed. */
function renamed(): View {
  return board({ version: "2", topics: { a: { name: "A2" }, b: { name: "B" } } });
}

/** Answers the page's state requests that wait, newest first, with `views` in that order. */
async function newestFirst(...views: View[]): Promise<void> {
  const waits = open.filter((entry) => entry.path === "state").toReversed();
  for (const [index, view] of views.entries()) {
    waits[index]?.answer(200, { changed: true, ...view });
    await settle();
  }
}

/** The second steps sent with a code. */
function confirmed(): string[] {
  return sent.filter((line) => line.includes('"confirm"'));
}

describe("the page's polls", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("ask for the open topic's updates, with no version until the page holds them", async () => {
    const control = start();
    location.hash = "#/topic/a";
    void control.poll();
    expect(polls).toEqual(["v=&topic=a"]);
    await state(board());
    expect(control.page.updatesOf).toBe("a");
    void control.poll();
    expect(polls.at(-1)).toBe("v=boot%3A1&topic=a");
    location.hash = "";
    void control.poll();
    expect(polls.at(-1)).toBe("v=&topic=");
  });

  it("open a topic page at once and ask for its updates only when the page lacks them", async () => {
    const control = start();
    location.hash = "#/topic/a";
    control.hashChanged();
    expect(draws).toBe(1);
    expect(polls).toEqual(["v=&topic=a"]);
    await state(board());
    control.hashChanged();
    location.hash = "";
    control.hashChanged();
    expect(polls).toEqual(["v=&topic=a"]);
  });

  it("send nothing while the page is hidden or after the board refused its token", async () => {
    const control = start();
    vi.stubGlobal("document", { hidden: true });
    expect(await control.poll()).toBe(false);
    vi.stubGlobal("document", { hidden: false });
    control.page.tokenBad = true;
    expect(await control.poll()).toBe(false);
    expect(polls).toEqual([]);
  });

  /** Polls once and lets the request fail; returns whether the page redrew. */
  async function failedPoll(control: Controller): Promise<boolean> {
    const polled = control.poll();
    waiting("state").fail();
    return polled;
  }

  /** Polls once, answered with nothing new; returns whether the page redrew. */
  async function quietPoll(control: Controller, status = 200): Promise<boolean> {
    const polled = control.poll();
    waiting("state").answer(status, { changed: false });
    return polled;
  }

  it("say the board is down after three failed polls in a row, and up at its next answer", async () => {
    const control = start();
    expect([await failedPoll(control), await failedPoll(control)]).toEqual([false, false]);
    expect(control.page.down).toBe(false);
    expect(await failedPoll(control)).toBe(true);
    expect(control.page.down).toBe(true);
    expect(await failedPoll(control)).toBe(false);
    expect(await quietPoll(control)).toBe(true);
    expect(control.page.down).toBe(false);
  });

  it("keep the view of a later poll when an earlier one answers after it", async () => {
    const control = start();
    const earlier = control.poll();
    const later = control.poll();
    await newestFirst(board({ version: "3" }), board({ version: "2" }));
    expect(control.page.view?.version).toBe("3");
    expect([await later, await earlier]).toEqual([true, false]);
    void control.poll();
    expect(polls.at(-1)).toBe("v=boot%3A3&topic=");
  });

  it("keep a topic page's updates when the poll from before it opened answers last", async () => {
    const control = start();
    void control.poll();
    location.hash = "#/topic/a";
    control.hashChanged();
    expect(polls).toEqual(["v=boot%3A1&topic=", "v=&topic=a"]);
    const update = { topic: "a", text: "A 的更新" };
    await newestFirst(board({ version: "2", updates: [update] }), board({ version: "2" }));
    expect(control.page.updatesOf).toBe("a");
    expect(control.page.view?.updates).toEqual([update]);
  });

  it("count failures again from an answer, and redraw for nothing new only on a refused token", async () => {
    const control = start();
    await failedPoll(control);
    await failedPoll(control);
    expect(await quietPoll(control)).toBe(false);
    await failedPoll(control);
    await failedPoll(control);
    expect(control.page.down).toBe(false);
    expect(await quietPoll(control, 401)).toBe(true);
    expect(control.page.tokenBad).toBe(true);
  });
});

interface BoundCase {
  name: string;
  key: string;
  path: string;
  body: Record<string, unknown>;
  /** The board as it is once the code is issued, differing in what the step showed. */
  after: View;
}

/** Steps whose code binds what the board reads itself, not only what the request names (api.ts). */
const BOUND: BoundCase[] = [
  {
    name: "a program's confirmation, its SHA-256 changed",
    key: `program:${PROGRAM.path}`,
    path: "programs/confirm",
    body: { role: "feed" },
    after: board({
      aggregator: {
        label: "agg",
        connected: true,
        confirm: [{ ...PROGRAM, sha256: "b".repeat(64) }],
      },
    }),
  },
  {
    name: "a program's confirmation, the binding naming another program",
    key: `program:${PROGRAM.path}`,
    path: "programs/confirm",
    body: { role: "feed" },
    after: board({
      aggregator: {
        label: "agg",
        connected: true,
        confirm: [{ ...PROGRAM, path: "/agg/other.mjs" }],
      },
    }),
  },
  {
    name: "an answer, the question rewritten",
    key: "answer:main/t1",
    path: "holds/answer",
    body: { home: "main", task: "t1", answer: "好", label: "好" },
    after: board({ holds: [{ ...HOLD, question: "要捨棄嗎？" }] }),
  },
  {
    name: "an answer, what answering does changed",
    key: "answer:main/t1",
    path: "holds/answer",
    body: { home: "main", task: "t1", answer: "好", label: "好" },
    after: board({ holds: [{ ...HOLD, on_answer: "close" }] }),
  },
  {
    name: "an answer, what its option does changed",
    key: "answer:main/t1",
    path: "holds/answer",
    body: { home: "main", task: "t1", answer: "好", label: "好" },
    after: board({
      holds: [{ ...HOLD, option_results: [{ option: "好", result: { kind: "close" } }] }],
    }),
  },
  {
    name: "a schedule's deletion, the schedule made anew",
    key: "schedule-delete:a",
    path: "schedules/delete",
    body: { topic: "a" },
    after: board({ schedules: { series: [{ id: "s2", topic: "a" }] } }),
  },
];

describe("a confirmation step whose code binds what the board reads itself", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each(BOUND)(
    "$name: sends nothing when the board shows another once the code is here",
    async ({ key, path, body, after }) => {
      const control = start();
      control.actions.ask(key, path, body);
      await reply(path, 200, code());
      control.actions.confirm(key);
      await settle();
      await state(after);
      expect(confirmed()).toEqual([]);
      expect(control.page.notice).toMatch(/變了/);
      expect(control.page.sending).toBe(0);
    },
  );

  it.each(BOUND)(
    "$name: pressed before the code comes, sends nothing when the board shows another",
    async ({ key, path, body, after }) => {
      const control = start();
      control.actions.ask(key, path, body);
      control.actions.confirm(key);
      await reply(path, 200, code());
      await state(after);
      expect(confirmed()).toEqual([]);
      expect(control.page.notice).toMatch(/變了/);
    },
  );

  it.each(BOUND)(
    "$name: sends the code when the board still shows what the step showed",
    async ({ key, path, body }) => {
      const control = start();
      control.actions.ask(key, path, body);
      control.actions.confirm(key);
      await reply(path, 200, code());
      await state(null);
      expect(confirmed()).toEqual([`POST ${path} ${JSON.stringify({ ...body, confirm: "code" })}`]);
    },
  );

  it("draws the day the board bound for an answer as it comes, and sends that day back", async () => {
    const control = start();
    const body = { home: "main", task: "t1", answer: "先不要", label: "先不要" };
    control.actions.ask("answer:main/t1", "holds/answer", body);
    const drawn = draws;
    await reply("holds/answer", 200, { ...code(), until: "2026-12-30" });
    expect(draws).toBe(drawn + 1);
    control.actions.confirm("answer:main/t1");
    await settle();
    await state(null);
    expect(confirmed()).toEqual([
      `POST holds/answer ${JSON.stringify({ ...body, until: "2026-12-30", confirm: "code" })}`,
    ]);
  });

  it("sends no day with an answer confirmed before the step could show one", async () => {
    const control = start();
    const body = { home: "main", task: "t1", answer: "先不要", label: "先不要" };
    control.actions.ask("answer:main/t1", "holds/answer", body);
    control.actions.confirm("answer:main/t1");
    await reply("holds/answer", 200, { ...code(), until: "2026-12-30" });
    await state(null);
    expect(confirmed()).toEqual([
      `POST holds/answer ${JSON.stringify({ ...body, confirm: "code" })}`,
    ]);
  });

  it("sends nothing when a poll sent after its own read shows the item changed", async () => {
    const control = start();
    control.actions.ask("answer:main/t1", "holds/answer", {
      home: "main",
      task: "t1",
      answer: "好",
    });
    control.actions.confirm("answer:main/t1");
    await reply("holds/answer", 200, code());
    void control.poll();
    const asked = board({ version: "3", holds: [{ ...HOLD, question: "要捨棄嗎？" }] });
    await newestFirst(asked, board({ version: "2" }));
    expect(confirmed()).toEqual([]);
    expect(control.page.notice).toMatch(/變了/);
  });

  it("sends nothing when the board cannot be read once the code is here", async () => {
    const control = start();
    control.actions.ask("answer:main/t1", "holds/answer", {
      home: "main",
      task: "t1",
      answer: "好",
    });
    control.actions.confirm("answer:main/t1");
    await reply("holds/answer", 200, code());
    waiting("state").fail();
    await settle();
    expect(confirmed()).toEqual([]);
    expect(control.page.notice).toMatch(/連不上/);
    expect(control.page.sending).toBe(0);
  });

  it("sends a step whose code binds only what the request names without reading the board first", async () => {
    const control = start();
    control.actions.ask("merge:a", "topics/merge", { from: "a", into: "b" });
    await reply("topics/merge", 200, code());
    control.actions.confirm("merge:a");
    await settle();
    expect(confirmed()).toEqual(['POST topics/merge {"from":"a","into":"b","confirm":"code"}']);
  });
});

describe("the two steps of a confirmation", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const DROP = { task: "t9", answer: "不做了" };

  it("shows the step at once and takes in its code when it comes", async () => {
    const control = start();
    control.actions.ask("todo:t9", "todos/drop", DROP);
    expect(control.page.pending.get("todo:t9")?.confirm).toBeNull();
    const expiresAt = Date.now() + 60_000;
    await reply("todos/drop", 200, { ok: true, confirm: "code", expires_at: expiresAt });
    expect(control.page.pending.get("todo:t9")).toMatchObject({ confirm: "code", expiresAt });
  });

  it("takes the step off and says why when the board refuses the first step", async () => {
    const control = start();
    control.actions.ask("todo:t9", "todos/drop", DROP);
    await reply("todos/drop", 409, { message: "這一項已經不在了。" });
    expect(control.page.pending.has("todo:t9")).toBe(false);
    expect(control.page.notice).toBe("這一項已經不在了。");
  });

  it("says the board could not be reached when the first step does not get there", async () => {
    const control = start();
    control.actions.ask("todo:t9", "todos/drop", DROP);
    waiting("todos/drop").fail();
    await settle();
    expect(control.page.pending.has("todo:t9")).toBe(false);
    expect(control.page.notice).toBe("連不上看板服務，這次沒有送出。");
  });

  it("takes the step off without a word when the board acted on the first step at once", async () => {
    const control = start();
    control.actions.ask("resend:w1", "writes/resend", { write_id: "w1" });
    await reply("writes/resend", 200, { ok: true });
    expect(control.page.pending.has("resend:w1")).toBe(false);
    expect(control.page.notice).toBeNull();
  });

  it("sends nothing when the code is refused after the step was confirmed", async () => {
    const control = start();
    control.actions.ask("todo:t9", "todos/drop", DROP);
    control.actions.confirm("todo:t9");
    expect(control.page.sending).toBe(1);
    await reply("todos/drop", 409, { message: "這一項已經不在了。" });
    expect(confirmed()).toEqual([]);
    expect(control.page.sending).toBe(0);
    expect(control.page.notice).toBe("這一項已經不在了。");
  });

  it("sends the code a step confirmed before it came, once it comes", async () => {
    const control = start();
    control.actions.ask("todo:t9", "todos/drop", DROP);
    control.actions.confirm("todo:t9");
    expect(control.page.pending.has("todo:t9")).toBe(false);
    await reply("todos/drop", 200, code());
    expect(confirmed()).toEqual([
      'POST todos/drop {"task":"t9","answer":"不做了","confirm":"code"}',
    ]);
  });

  it("sends a step asked again on the same card while the first one waited for its code", async () => {
    const control = start();
    control.actions.ask("todo:t9", "todos/drop", DROP);
    control.actions.confirm("todo:t9");
    control.actions.ask("todo:t9", "todos/drop", { ...DROP, answer: "撤下" });
    await reply("todos/drop", 200, code("first"));
    control.actions.confirm("todo:t9");
    await reply("todos/drop", 200, code("second"));
    expect(confirmed()).toEqual([
      'POST todos/drop {"task":"t9","answer":"不做了","confirm":"first"}',
      'POST todos/drop {"task":"t9","answer":"撤下","confirm":"second"}',
    ]);
  });

  it("drops a whole-hashtag step the captain cancelled before the board answered", async () => {
    const control = start();
    control.actions.ask("tag-rename:x", "hashtags/rename", { name: "x", to: "y" });
    expect(control.page.pending.has("tag-rename:x")).toBe(false);
    control.actions.cancel("tag-rename:x");
    await reply("hashtags/rename", 200, { ...code(), topics: ["a"] });
    expect(control.page.pending.has("tag-rename:x")).toBe(false);
  });

  it("shows the whole-hashtag step last asked for, whatever order the board answers in", async () => {
    const control = start();
    control.actions.ask("tag-rename:x", "hashtags/rename", { name: "x", to: "y" });
    control.actions.ask("tag-rename:x", "hashtags/rename", { name: "x", to: "z" });
    const [first, second] = open;
    second?.answer(200, { ...code("z"), topics: ["a"] });
    await settle();
    first?.answer(200, { ...code("y"), topics: ["a"] });
    await settle();
    expect(control.page.pending.get("tag-rename:x")?.body).toEqual({ name: "x", to: "z" });
  });

  it("drops a step whose code ran out, and keeps one whose code is on its way", async () => {
    const control = start();
    const drawn = draws;
    control.expirePending();
    expect(draws).toBe(drawn);
    vi.spyOn(Date, "now").mockReturnValue(1_000);
    control.actions.ask("todo:t9", "todos/drop", DROP);
    await reply("todos/drop", 200, { ok: true, confirm: "code", expires_at: 1_000 });
    control.actions.ask("merge:a", "topics/merge", { from: "a", into: "b" });
    control.expirePending();
    expect([...control.page.pending.keys()]).toEqual(["merge:a"]);
  });

  it("takes the notice off the page when a code comes, and draws nothing more otherwise", async () => {
    const control = start();
    control.page.notice = "上一次的通知";
    control.actions.ask("todo:t9", "todos/drop", DROP);
    let drawn = draws;
    await reply("todos/drop", 200, code());
    expect(control.page.notice).toBeNull();
    expect(draws).toBe(drawn + 1);
    control.actions.ask("todo:t8", "todos/drop", { ...DROP, task: "t8" });
    drawn = draws;
    await reply("todos/drop", 200, code());
    expect(draws).toBe(drawn);
  });

  it("closes the notice on its own button only", () => {
    const control = start();
    control.page.notice = "通知";
    control.actions.cancel("todo:t9");
    expect(control.page.notice).toBe("通知");
    control.actions.cancel("notice");
    expect(control.page.notice).toBeNull();
  });

  it("asks to confirm resending only a write whose fate is unknown", () => {
    const control = start();
    control.actions.resend({ id: "w1", state: "unknown" } as WriteView);
    control.actions.resend({ id: "w2", state: "failed" } as WriteView);
    expect([...control.page.pending.keys()]).toEqual(["resend:w1"]);
    expect(sent).toEqual([
      'POST writes/resend {"write_id":"w1"}',
      'POST writes/resend {"write_id":"w2"}',
    ]);
  });

  /** Answers main/t1 with 好 from its box, confirms it, and lets the board answer the second step with `status`. */
  async function answerFromBox(status: number): Promise<Controller> {
    const control = start();
    control.page.drafts.set("answer-text:main/t1", "好");
    control.actions.ask("answer:main/t1", "holds/answer", {
      home: "main",
      task: "t1",
      answer: "好",
    });
    control.actions.confirm("answer:main/t1");
    await reply("holds/answer", 200, code());
    await state(null);
    await reply("holds/answer", status, status === 200 ? { ok: true } : { message: "不在了。" });
    await state(null);
    return control;
  }

  it("empties an answer's box once the board took the answer, and keeps it when refused", async () => {
    expect((await answerFromBox(200)).page.drafts.has("answer-text:main/t1")).toBe(false);
    expect((await answerFromBox(409)).page.drafts.get("answer-text:main/t1")).toBe("好");
  });

  it("drops every step when the board restarted, and says so", async () => {
    const control = start();
    control.actions.ask("todo:t9", "todos/drop", DROP);
    await reply("todos/drop", 200, code());
    void control.poll();
    await state(board({ boot_id: "boot2" }));
    expect(control.page.pending.size).toBe(0);
    expect(control.page.notice).toMatch(/重啟/);
  });
});

interface ShownCase {
  name: string;
  path: string;
  use: (control: Controller) => void;
  /** What the change shows on the page before the board answers. */
  shows: (view: View) => unknown;
}

const SHOWN: ShownCase[] = [
  {
    name: "moving a topic",
    path: "topics/move",
    use: (control) => control.actions.move("a", "normal", { last: true }),
    shows: (view) => view.queues,
  },
  {
    name: "filing work under a topic",
    path: "agents/tag",
    use: (control) => control.actions.tag("main", "t2", "a"),
    shows: (view) => view.agents,
  },
  {
    name: "putting a card off",
    path: "cards/snooze",
    use: (control) => control.actions.send("cards/snooze", { kind: "hold", key: "k", days: 1 }),
    shows: (view) => view.snoozes,
  },
];

describe("a change the page shows before the board answers", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each(SHOWN)("$name shows at once", ({ use, shows }) => {
    const control = start();
    const before = shows(board());
    use(control);
    expect(shows(control.page.view as View)).not.toEqual(before);
    expect(control.page.sending).toBe(1);
  });

  it.each(SHOWN)(
    "$name leaves the page as the board has it when the board refuses",
    async (entry) => {
      const control = start();
      entry.use(control);
      await reply(entry.path, 409, { message: "看板拒絕了。" });
      await state(null);
      expect(entry.shows(control.page.view as View)).toEqual(entry.shows(board()));
      expect(control.page.notice).toBe("看板拒絕了。");
    },
  );

  it.each(SHOWN)(
    "$name leaves the page as the board has it when the board cannot be reached",
    async (entry) => {
      const control = start();
      entry.use(control);
      waiting(entry.path).fail();
      await settle();
      await state(null);
      expect(entry.shows(control.page.view as View)).toEqual(entry.shows(board()));
      expect(toasts).toEqual(["連不上看板服務，這次沒有送出。"]);
    },
  );

  it.each(SHOWN)("$name changes nothing and sends nothing while the board is down", (entry) => {
    const control = start();
    control.page.down = true;
    entry.use(control);
    expect(entry.shows(control.page.view as View)).toEqual(entry.shows(board()));
    expect(sent).toEqual([]);
    expect(toasts).toEqual(["看板服務沒有回應，這次沒有送出。"]);
  });

  it("redraws a refused or unsent change with its word when the board has nothing new", async () => {
    const control = start();
    control.actions.claim("t9");
    let drawn = draws;
    await reply("todos/claim", 409, { message: "看板拒絕了。" });
    await state(null);
    expect(draws).toBe(drawn + 1);
    control.actions.claim("t9");
    drawn = draws;
    waiting("todos/claim").fail();
    await settle();
    await state(null);
    expect(draws).toBe(drawn + 1);
  });

  it("keeps a change the board took until the board's reply takes its place", async () => {
    const control = start();
    control.actions.move("a", "normal", { last: true });
    await reply("topics/move", 200, { ok: true });
    expect(control.page.view?.queues).toEqual({ high: [], normal: ["b", "a"], later: [] });
    const answered = board({ version: "2", queues: { high: [], normal: ["a", "b"], later: [] } });
    await state(answered);
    expect(control.page.view?.queues).toEqual(answered.queues);
    expect(control.page.sending).toBe(0);
  });

  it("keeps a second change on the page while the board answers the first", async () => {
    const control = start();
    control.actions.move("a", "later", { last: true });
    control.actions.move("b", "later", { last: true });
    const both = { high: [], normal: [], later: ["a", "b"] };
    expect(control.page.view?.queues).toEqual(both);
    await reply("topics/move", 200, { ok: true });
    await state(board({ version: "2", queues: { high: [], normal: ["b"], later: ["a"] } }));
    expect(control.page.view?.queues).toEqual(both);
    await reply("topics/move", 200, { ok: true });
    await state(board({ version: "3", queues: both }));
    expect(control.page.view?.queues).toEqual(both);
    expect(control.page.sending).toBe(0);
  });

  it("takes only the refused one of two changes off the page", async () => {
    const control = start();
    control.actions.move("a", "later", { last: true });
    control.actions.move("b", "later", { last: true });
    await reply("topics/move", 409, { message: "看板拒絕了。" });
    expect(control.page.view?.queues).toEqual({ high: ["a"], normal: [], later: ["b"] });
  });

  it.each(SHOWN)(
    "$name stays on the page over a reply the board sent before it took the change",
    async (entry) => {
      const control = start();
      void control.poll();
      entry.use(control);
      const shown = entry.shows(control.page.view as View);
      await state(renamed());
      expect(entry.shows(control.page.view as View)).toEqual(shown);
      expect(control.page.view?.topics["a"]?.name).toBe("A2");
      await reply(entry.path, 200, { ok: true });
      await state(null);
      expect(entry.shows(control.page.view as View)).toEqual(shown);
    },
  );

  it("gives a change's place to the board's view only from a request sent after the board took it", async () => {
    const control = start();
    void control.poll();
    control.actions.move("a", "normal", { last: true });
    await reply("topics/move", 200, { ok: true });
    await state(renamed());
    expect(control.page.view?.queues).toEqual({ high: [], normal: ["b", "a"], later: [] });
    const answered = board({ version: "3", queues: { high: [], normal: ["a", "b"], later: [] } });
    await state(answered);
    expect(control.page.view?.queues).toEqual(answered.queues);
  });

  it("keeps the board's view of a change it took over a reply to a poll sent before", async () => {
    const control = start();
    void control.poll();
    control.actions.move("a", "normal", { last: true });
    await reply("topics/move", 200, { ok: true });
    const taken = board({ version: "3", queues: { high: [], normal: ["a", "b"], later: [] } });
    await newestFirst(taken, board({ version: "2" }));
    expect(control.page.view?.queues).toEqual(taken.queues);
  });

  it("takes a change off the page when the board refuses it after a reply came in between", async () => {
    const control = start();
    void control.poll();
    control.actions.move("a", "later", { last: true });
    await state(renamed());
    await reply("topics/move", 409, { message: "看板拒絕了。" });
    await state(null);
    expect(control.page.view?.queues).toEqual(board().queues);
    expect(control.page.view?.topics["a"]?.name).toBe("A2");
  });

  it("sends no bound step whose item changed while a change is on its way", async () => {
    const control = start();
    control.actions.move("a", "later", { last: true });
    control.actions.ask("answer:main/t1", "holds/answer", {
      home: "main",
      task: "t1",
      answer: "好",
    });
    control.actions.confirm("answer:main/t1");
    await reply("holds/answer", 200, code());
    await state(board({ version: "2", holds: [{ ...HOLD, question: "要捨棄嗎？" }] }));
    expect(confirmed()).toEqual([]);
    expect(control.page.notice).toMatch(/變了/);
    expect(control.page.view?.queues.later).toEqual(["a"]);
  });

  it("empties a sent message's box at once and puts the text back when the board refuses it", async () => {
    const control = start();
    control.page.drafts.set("msg:a", "請先做 A");
    control.actions.message("a", "msg:a");
    expect(control.page.drafts.has("msg:a")).toBe(false);
    expect(sent).toEqual(['POST messages {"topic":"a","text":"請先做 A"}']);
    await reply("messages", 409, { message: "看板拒絕了。" });
    await state(null);
    expect(control.page.drafts.get("msg:a")).toBe("請先做 A");
  });

  it("sends a card's note in its card's words, and puts back only what the captain typed", async () => {
    const control = start();
    control.page.drafts.set("note:a", "先等");
    control.actions.message("a", "note:a", (text) => `關於這張卡：${text}`);
    expect(sent).toEqual(['POST messages {"topic":"a","text":"關於這張卡：先等"}']);
    await reply("messages", 409, { message: "看板拒絕了。" });
    await state(null);
    expect(control.page.drafts.get("note:a")).toBe("先等");
  });

  it("sends nothing for a card's note left empty", () => {
    const control = start();
    control.page.drafts.set("note:a", "  ");
    control.actions.message("a", "note:a", (text) => `關於這張卡：${text}`);
    expect(sent).toEqual([]);
  });

  it("keeps what the captain typed since over the text of a refused message", async () => {
    const control = start();
    control.page.drafts.set("msg:a", "請先做 A");
    control.actions.message("a", "msg:a");
    control.actions.draft("msg:a", "改成 B");
    await reply("messages", 409, { message: "看板拒絕了。" });
    await state(null);
    expect(control.page.drafts.get("msg:a")).toBe("改成 B");
  });
});

const SAVED = {
  id: "v1",
  name: "我的",
  any: ["x"],
  none: ["y"],
  text: "字",
  untagged: false,
  order: "priority",
};
const SAVED_FILTER: Filter = { any: ["x"], none: ["y"], untagged: false, text: "字", view: "v1" };
const OTHER_FILTER: Filter = { ...NO_FILTER, any: ["z"] };

/** The board with the saved view SAVED, named as its default view or not. */
function withDefault(defaultView: string | null, version = "2"): View {
  const hashtags = { views: [SAVED], settings: { default_view: defaultView }, topics: {} };
  return board({ version, hashtags: { ...hashtags, hashtags: [] } });
}

/** The board's `view` once it took the move `request` asks for. */
function afterMove(view: View, request: Request): View {
  const { id, queue, before } = request.body as { id: string; queue: Queue; before?: string };
  return withMove(view, id, queue, before === undefined ? { last: true } : { before });
}

describe("changes made one after the other", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("leave the board with the last drag of a card, even when the board is slow with the first", async () => {
    const control = start();
    control.actions.move("a", "normal", { last: true });
    control.actions.move("a", "normal", { before: "b" });
    // Of the moves on their way, the board takes the one sent last first.
    let kept = board({ version: "2" });
    for (let taken = 0; taken < 2; taken += 1) {
      const move = open.findLast((entry) => entry.path === "topics/move");
      if (move === undefined) throw new Error(`no move waits; sent: ${sent.join(" | ")}`);
      kept = afterMove(kept, move);
      move.answer(200, { ok: true });
      await settle();
    }
    expect(kept.queues).toEqual({ high: [], normal: ["a", "b"], later: [] });
    for (const poll of open.filter((entry) => entry.path === "state"))
      poll.answer(200, { changed: true, ...kept });
    await settle();
    expect(control.page.view?.queues).toEqual(kept.queues);
  });

  /** The changes the page sent, without its reads of the board's state. */
  function changesSent(): string[] {
    return sent.filter((line) => line.startsWith("POST ")).map((line) => line.split(" ")[1] ?? "");
  }

  it("send the second only once the board answered the first, with both shown and 送出中", async () => {
    const control = start();
    control.actions.move("a", "later", { last: true });
    control.actions.move("b", "later", { last: true });
    expect(control.page.view?.queues.later).toEqual(["a", "b"]);
    expect(control.page.sending).toBe(2);
    expect(changesSent()).toEqual(["topics/move"]);
    await reply("topics/move", 200, { ok: true });
    expect(control.page.sending).toBe(1);
    expect(changesSent()).toEqual(["topics/move", "topics/move"]);
    // A third waits for the second, though the first is over.
    control.actions.topic("archive", { id: "a" });
    expect(changesSent()).toEqual(["topics/move", "topics/move"]);
    await reply("topics/move", 200, { ok: true });
    expect(changesSent().at(-1)).toBe("topics/archive");
    await reply("topics/archive", 200, { ok: true });
    // With the line empty again, a change goes with the click.
    control.actions.topic("reopen", { id: "a" });
    expect(changesSent().at(-1)).toBe("topics/reopen");
  });

  it("do not hold up the answer to a decision, whose second step goes while a change waits", async () => {
    const control = start();
    control.actions.move("a", "later", { last: true });
    control.actions.move("b", "later", { last: true });
    const body = { home: "main", task: "t1", answer: "先不要", label: "先不要" };
    control.actions.ask("answer:main/t1", "holds/answer", body);
    await reply("holds/answer", 200, { ...code(), until: "2026-12-30" });
    control.actions.confirm("answer:main/t1");
    await settle();
    await state(null);
    expect(changesSent()).toEqual(["topics/move", "holds/answer", "holds/answer"]);
    expect(confirmed()).toHaveLength(1);
  });

  it("send the next when the board refuses one, and keep its reason when the next is taken", async () => {
    const control = start();
    control.actions.move("a", "later", { last: true });
    control.actions.move("b", "later", { last: true });
    await reply("topics/move", 409, { message: "不行。" });
    expect(control.page.view?.queues).toEqual({ high: ["a"], normal: [], later: ["b"] });
    await reply("topics/move", 200, { ok: true });
    expect(control.page.notice).toBe("不行。");
    control.actions.move("a", "normal", { last: true });
    expect(control.page.notice).toBeNull();
  });

  it("keep the reason of each refused one, and say the same reason once", async () => {
    const control = start();
    for (const id of ["a", "b", "c"]) control.actions.topic("archive", { id });
    await reply("topics/archive", 409, { message: "不行。" });
    await reply("topics/archive", 409, { message: "不行。" });
    expect(control.page.notice).toBe("不行。");
    await reply("topics/archive", 409, { message: "也不行。" });
    expect(control.page.notice).toBe("不行。 也不行。");
  });

  it("send the next when the board cannot be reached for one, and keep saying so", async () => {
    const control = start();
    control.actions.move("a", "later", { last: true });
    control.actions.move("b", "later", { last: true });
    waiting("topics/move").fail();
    await settle();
    expect(control.page.view?.queues).toEqual({ high: ["a"], normal: [], later: ["b"] });
    await reply("topics/move", 200, { ok: true });
    await state(null);
    await state(null);
    expect(control.page.notice).toBe("連不上看板服務，這次沒有送出。");
    expect(toasts).toEqual([expect.stringMatching(/^已移到「暫緩」/)]);
  });

  describe("when the board never answers", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it("give one up 15 seconds after it was sent, read the board, then send the next", async () => {
      vi.useFakeTimers();
      const control = start();
      control.actions.move("a", "later", { last: true });
      control.actions.move("b", "later", { last: true });
      await vi.advanceTimersByTimeAsync(14_999);
      expect(changesSent()).toEqual(["topics/move"]);
      expect(control.page.view?.queues.later).toEqual(["a", "b"]);
      const drawn = draws;
      await vi.advanceTimersByTimeAsync(1);
      expect(sent.map((line) => line.split(" ")[1])).toEqual([
        "topics/move",
        "state",
        "topics/move",
      ]);
      expect(control.page.view?.queues).toEqual({ high: ["a"], normal: [], later: ["b"] });
      expect(control.page.notice).toMatch(/不知道它有沒有收到/);
      expect(draws).toBe(drawn + 1);
      expect(toasts).toEqual([]);
      // The second has its own 15 seconds, which its wait did not use up.
      await vi.advanceTimersByTimeAsync(14_999);
      expect(control.page.view?.queues.later).toEqual(["b"]);
      await vi.advanceTimersByTimeAsync(1);
      expect(control.page.view?.queues).toEqual(board().queues);
      expect(control.page.sending).toBe(0);
    });

    it("leave no timer behind once the board answered", async () => {
      vi.useFakeTimers();
      const control = start();
      control.actions.claim("t9");
      expect(vi.getTimerCount()).toBe(0);
      control.actions.move("a", "later", { last: true });
      expect(vi.getTimerCount()).toBe(1);
      await reply("topics/move", 200, { ok: true });
      expect(vi.getTimerCount()).toBe(0);
    });

    it("send a message, a claim and a refresh at once, and wait for them as long as it takes", async () => {
      vi.useFakeTimers();
      const control = start();
      control.actions.move("a", "later", { last: true });
      control.page.drafts.set("msg:a", "請先做 A");
      control.actions.message("a", "msg:a");
      control.actions.claim("t9");
      control.actions.refresh();
      const all = ["topics/move", "messages", "todos/claim", "refresh"];
      expect(changesSent()).toEqual(all);
      // Nor does any of them hold back a change made after it.
      await reply("topics/move", 200, { ok: true });
      control.actions.move("b", "later", { last: true });
      expect(changesSent()).toEqual([...all, "topics/move"]);
      await reply("topics/move", 200, { ok: true });
      await vi.advanceTimersByTimeAsync(600_000);
      expect(open.filter((entry) => entry.method === "POST").map((entry) => entry.path)).toEqual(
        all.slice(1),
      );
      expect(control.page.drafts.has("msg:a")).toBe(false);
    });
  });

  it.each([
    "topics/rename",
    "agents/tag",
    "cards/snooze",
    "views/save",
    "hashtags/add",
    "schedules/pause",
    "lifecycle/settings",
  ])("wait their turn for %s, which a later change can overwrite", async (path) => {
    const control = start();
    control.actions.move("a", "later", { last: true });
    control.actions.send(path, {});
    expect(changesSent()).toEqual(["topics/move"]);
    await reply("topics/move", 200, { ok: true });
    expect(changesSent()).toEqual(["topics/move", path]);
  });

  it.each([
    "messages",
    "direct",
    "holds/answer",
    "todos/claim",
    "writes/ignore",
    "programs/confirm",
    "refresh",
  ])("go at once for %s", (path) => {
    const control = start();
    control.actions.move("a", "later", { last: true });
    control.actions.send(path, {});
    expect(changesSent()).toEqual(["topics/move", path]);
  });
});

describe("where the page is", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("opens at the filter and tab its URL names, and keeps them over the board's default view", async () => {
    const control = start(null, "#/f/any=z&tab=queue");
    expect(control.page.filter).toEqual(OTHER_FILTER);
    expect(control.page.tab).toBe("queue");
    void control.poll();
    expect(polls).toEqual(["v=&topic="]);
    await state(withDefault("v1"));
    expect(control.page.filter).toEqual(OTHER_FILTER);
    expect(history.replaceState).not.toHaveBeenCalled();
  });

  it("takes the board's default view once, when its URL names no filter", async () => {
    const control = start(null);
    expect([control.page.filter, control.page.tab]).toEqual([NO_FILTER, "wait"]);
    void control.poll();
    await state(withDefault("v1"));
    expect(control.page.filter).toEqual(SAVED_FILTER);
    expect(history.replaceState).toHaveBeenCalledWith(
      null,
      "",
      `/${filterHash(SAVED_FILTER, "wait")}`,
    );
    control.actions.setFilter(NO_FILTER);
    void control.poll();
    await state(withDefault("v1", "3"));
    expect(control.page.filter).toEqual(NO_FILTER);
  });

  it("keeps no filter when the board's first view names no default view it has", async () => {
    const control = start(null);
    void control.poll();
    await state(withDefault("gone"));
    void control.poll();
    await state(withDefault("v1", "3"));
    expect(control.page.filter).toEqual(NO_FILTER);
    expect(history.replaceState).not.toHaveBeenCalled();
  });

  it("opens a topic by its link, and the home page at its filter and tab", () => {
    const control = start();
    control.actions.open("a b");
    expect(location.hash).toBe("#/topic/a%20b");
    Object.assign(control.page, { filter: OTHER_FILTER, tab: "more" });
    control.actions.open(null);
    expect(location.hash).toBe(filterHash(OTHER_FILTER, "more"));
  });

  it("keeps a new filter or tab in the home page's URL, without a history entry", () => {
    const control = start();
    control.actions.setFilter(OTHER_FILTER);
    expect(control.page.filter).toEqual(OTHER_FILTER);
    expect(history.replaceState).toHaveBeenLastCalledWith(
      null,
      "",
      `/${filterHash(OTHER_FILTER, "wait")}`,
    );
    expect(draws).toBe(1);
    control.actions.setTab("queue");
    expect(control.page.tab).toBe("queue");
    expect(history.replaceState).toHaveBeenLastCalledWith(
      null,
      "",
      `/${filterHash(OTHER_FILTER, "queue")}`,
    );
    expect(window.scrollTo).toHaveBeenCalledWith(0, 0);
    expect(draws).toBe(2);
  });

  it("leaves a topic page's URL alone when the tab changes", () => {
    const control = start(board(), "#/topic/a");
    control.actions.setTab("more");
    expect(control.page.tab).toBe("more");
    expect(history.replaceState).not.toHaveBeenCalled();
  });

  it("follows a filter and tab pasted into the URL, and closes the topic page's panel", () => {
    const control = start();
    control.page.panel = "menu";
    location.hash = "#/f/any=z&tab=queue";
    control.hashChanged();
    expect(control.page.panel).toBeNull();
    expect([control.page.filter, control.page.tab]).toEqual([OTHER_FILTER, "queue"]);
    expect(window.scrollTo).toHaveBeenCalledWith(0, 0);
    expect(draws).toBe(1);
    location.hash = "#/topic/a";
    control.hashChanged();
    expect([control.page.filter, control.page.tab]).toEqual([OTHER_FILTER, "queue"]);
    location.hash = "";
    control.hashChanged();
    expect([control.page.filter, control.page.tab]).toEqual([NO_FILTER, "wait"]);
  });

  it("loads the page again when a link with its token is pasted into the URL", () => {
    const control = start();
    control.page.panel = "menu";
    location.hash = "#t=abc123";
    control.hashChanged();
    expect(location.reload).toHaveBeenCalled();
    expect(control.page.panel).toBe("menu");
    expect(draws).toBe(0);
  });
});

describe("the board's view", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("loads the page again when the board runs other code, and does not take its view", async () => {
    const control = start();
    void control.poll();
    await state(board({ version: "2" }));
    expect(location.reload).not.toHaveBeenCalled();
    void control.poll();
    await state(board({ version: "3", code_commit: "c2" }));
    expect(location.reload).toHaveBeenCalled();
    expect(control.page.view?.version).toBe("2");
  });

  it("keeps the steps on their way when the board restarted before the page first heard from it", async () => {
    const control = start(null);
    control.actions.ask("todo:t9", "todos/drop", { task: "t9" });
    void control.poll();
    await state(board({ boot_id: "boot2" }));
    expect(control.page.pending.has("todo:t9")).toBe(true);
    void control.poll();
    await state(board({ boot_id: "boot3" }));
    expect(control.page.pending.size).toBe(0);
  });

  it("says nothing of a restart when no step was on its way", async () => {
    const control = start();
    void control.poll();
    await state(board({ boot_id: "boot2" }));
    expect(control.page.notice).toBeNull();
  });
});

/** The board with topic c in 暫緩, and the agent named 助手. */
function laterBoard(): View {
  return board({
    aggregator: { label: "助手", connected: true, confirm: [] },
    topics: { a: { name: "A" }, b: { name: "B" }, c: { name: "C" } },
    queues: { high: ["a"], normal: ["b"], later: ["c"] },
  });
}

describe("what a change says and sends", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** Moves `topic` to `queue` on a page that heard laterBoard from the board; returns the toast. */
  async function moved(topic: string, queue: "high" | "normal" | "later"): Promise<string[]> {
    const control = start();
    void control.poll();
    await state(laterBoard());
    control.actions.move(topic, queue, { last: true });
    await reply("topics/move", 200, { ok: true });
    await state(null);
    return toasts;
  }

  it("says the agent will be told when a topic leaves 暫緩, with a countdown", async () => {
    vi.spyOn(Date, "now").mockReturnValue(1_000);
    expect(await moved("c", "normal")).toEqual(["會通知 助手；拖回「暫緩」就不通知。"]);
    expect(countdowns).toEqual([31_000]);
  });

  it("says what moving into 暫緩 does not stop, from any queue", async () => {
    const said =
      "已移到「暫緩」。已經在跑的 worker 不會停；還在排隊的項目要等 助手 下次重新評估才會被停住。";
    expect(await moved("a", "later")).toEqual([said]);
    expect(countdowns).toEqual([undefined]);
    expect(await moved("c", "later")).toEqual([said]);
  });

  it("says a new order waits for the agent, also for a topic in no queue", async () => {
    const said = "順序已更新。助手 下次重新評估派工時才會照新順序，不會馬上開工。";
    expect(await moved("a", "normal")).toEqual([said]);
    expect(await moved("x", "high")).toEqual([said]);
  });

  it("says nothing of a move the board refused", async () => {
    const control = start();
    control.actions.move("a", "later", { last: true });
    await reply("topics/move", 409, { message: "不行。" });
    await state(null);
    expect(toasts).toEqual([]);
  });

  it("says the agent will be told of a reopened topic only once the board took it", async () => {
    const control = start();
    void control.poll();
    await state(board({ version: "2" }));
    control.actions.topic("reopen", { id: "a" });
    expect(sent.at(-1)).toBe('POST topics/reopen {"id":"a"}');
    await reply("topics/reopen", 409, { message: "不行。" });
    await state(null);
    expect(toasts).toEqual([]);
    control.actions.topic("archive", { id: "a" });
    await reply("topics/archive", 200, { ok: true });
    await state(null);
    expect(toasts).toEqual([]);
    control.actions.topic("reopen", { id: "a" });
    await reply("topics/reopen", 200, { ok: true });
    await state(null);
    expect(toasts).toEqual(["會通知 agg；拖回「暫緩」就不通知。"]);
  });

  it("keeps the page's own order when no saved view is chosen", () => {
    const control = start(withDefault(null));
    control.actions.setOrder("newest");
    expect(control.page.order).toBe("newest");
    expect(localStorage.setItem).toHaveBeenCalledWith(ORDER_KEY, "newest");
    expect(draws).toBe(1);
    expect(sent).toEqual([]);
  });

  it("saves the order in the chosen saved view", () => {
    const control = start(withDefault(null));
    control.page.filter = SAVED_FILTER;
    control.actions.setOrder("newest");
    expect(sent).toEqual([
      'POST views/save {"id":"v1","name":"我的","any":["x"],"none":["y"],"text":"字","untagged":false,"order":"newest"}',
    ]);
    expect(control.page.order).toBe("priority");
    expect(localStorage.setItem).not.toHaveBeenCalled();
  });

  it("sends a change to any route, drawn at once only for putting a card off", () => {
    const control = start();
    control.actions.send("hashtags/color", { name: "x", color: "red" });
    expect(control.page.view).toEqual(board());
    expect(sent).toEqual(['POST hashtags/color {"name":"x","color":"red"}']);
  });

  it("sends a refresh, an ignored write and a direct message as the board expects them", () => {
    const control = start();
    control.actions.refresh();
    control.actions.ignore({ id: "w1", state: "failed" } as WriteView);
    control.page.drafts.set("direct:main/t1", "先停");
    control.actions.direct("main", "t1", "direct:main/t1");
    expect(sent).toEqual([
      "POST refresh {}",
      'POST writes/ignore {"write_id":"w1"}',
      'POST direct {"home":"main","task":"t1","text":"先停"}',
    ]);
  });

  it("sends no message from an empty or blank box", () => {
    const control = start();
    control.actions.message("a", "msg:a");
    control.page.drafts.set("msg:a", "  ");
    control.actions.message("a", "msg:a");
    expect(sent).toEqual([]);
    expect(control.page.drafts.get("msg:a")).toBe("  ");
  });

  it("says the board refused a change in its own words, or in the page's when it gave none", async () => {
    const control = start();
    control.actions.claim("t9");
    await reply("todos/claim", 409, {});
    await state(null);
    expect(control.page.notice).toBe("看板拒絕了這個操作。");
    control.actions.claim("t9");
    await reply("todos/claim", 409, { message: "" });
    await state(null);
    expect(control.page.notice).toBe("");
  });

  it("stops asking once the board refused the page's token on a change", async () => {
    const control = start();
    control.actions.claim("t9");
    await reply("todos/claim", 401, { message: "token" });
    expect(control.page.tokenBad).toBe(true);
    expect(await control.poll()).toBe(false);
  });
});

describe("a page that has not heard from the board yet", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("sends a move without drawing it, and takes the board's view once it comes", async () => {
    const control = start(null);
    control.actions.move("a", "later", { last: true });
    expect(control.page.view).toBeNull();
    await reply("topics/move", 200, { ok: true });
    await state(board({ version: "2", queues: { high: [], normal: ["b"], later: ["a"] } }));
    expect(control.page.view?.queues.later).toEqual(["a"]);
    expect(toasts).toHaveLength(1);
  });

  it("keeps the page's own order and edits with no text", () => {
    const control = start(null);
    control.actions.setOrder("oldest");
    control.actions.edit("name:a", true);
    expect(control.page.order).toBe("oldest");
    expect(control.page.drafts.get("name:a")).toBe("");
    expect(sent).toEqual([]);
  });
});

describe("the controls that change only the page", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps what was typed without a redraw", () => {
    const control = start();
    control.actions.draft("msg:a", "請");
    expect(control.page.drafts.get("msg:a")).toBe("請");
    expect(draws).toBe(0);
  });

  it("opens and closes panels and the narrow screen's queue, with a redraw each", () => {
    const control = start();
    control.actions.setPanel("merge");
    control.actions.setSegment("later");
    control.actions.setTagPanel("recent");
    control.actions.setSchedulePanel("settings");
    const { panel, segment, tagPanel, schedulePanel } = control.page;
    expect([panel, segment, tagPanel, schedulePanel]).toEqual([
      "merge",
      "later",
      "recent",
      "settings",
    ]);
    expect(draws).toBe(4);
  });

  it("starts editing a topic's name or goal with its text, and drops the text when done", () => {
    const control = start(board({ topics: { a: { name: "A", goal: "做完 A" } } }));
    control.actions.edit("name:a", true);
    control.actions.edit("goal:a", true);
    control.actions.edit("goal:x", true);
    expect([...control.page.editing]).toEqual(["name:a", "goal:a", "goal:x"]);
    expect([...control.page.drafts]).toEqual([
      ["name:a", "A"],
      ["goal:a", "做完 A"],
      ["goal:x", ""],
    ]);
    control.actions.edit("name:a", false);
    expect(control.page.editing.has("name:a")).toBe(false);
    expect(control.page.drafts.has("name:a")).toBe(false);
    expect(draws).toBe(4);
  });

  it("opens an in-page question and closes it again", () => {
    const control = start();
    control.actions.toggle("close:o1");
    expect(control.page.open.has("close:o1")).toBe(true);
    control.actions.toggle("close:o1");
    expect(control.page.open.has("close:o1")).toBe(false);
    expect(draws).toBe(2);
  });
});

describe("a confirmation step the page cannot start", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("asks for no code while the board is down", () => {
    const control = start();
    control.page.down = true;
    control.actions.ask("todo:t9", "todos/drop", { task: "t9" });
    expect(sent).toEqual([]);
    expect(control.page.pending.size).toBe(0);
    expect(toasts).toEqual(["看板服務沒有回應，這次沒有送出。"]);
  });

  it("does nothing when the step to confirm is gone", () => {
    const control = start();
    control.actions.confirm("todo:t9");
    expect([draws, control.page.sending]).toEqual([0, 0]);
  });

  it("stops asking once the board refused the page's token on a first step", async () => {
    const control = start();
    control.actions.ask("todo:t9", "todos/drop", { task: "t9" });
    await reply("todos/drop", 401, { message: "token" });
    expect(control.page.tokenBad).toBe(true);
  });
});

describe("a report an occurrence linked", () => {
  const KEY = "daily:20261130T0200Z";
  const REPORT = { name: "data/job/r.md", text: "# 週報", mtime: 1_795_200_000 };
  const ROUTE = "schedules/result";

  it("is asked for by the occurrence's key and the part's number, and shown when it comes", async () => {
    const control = start();
    control.actions.report(KEY, 2);
    expect(control.page.reports.get(`${KEY}/2`)).toEqual({ state: "asking" });
    expect(draws).toBe(1);
    expect(sent).toEqual([`GET ${ROUTE} {}`]);
    expect(reportsAsked).toEqual(["key=daily%3A20261130T0200Z&part=2"]);
    waiting(ROUTE).answer(200, { ok: true, report: REPORT });
    await settle();
    expect(control.page.reports.get(`${KEY}/2`)).toEqual({ state: "shown", ...REPORT });
    expect(draws).toBe(2);
    control.actions.report(KEY, null);
    expect(reportsAsked[1]).toBe("key=daily%3A20261130T0200Z");
  });

  it("closes on the next press, and is read anew when opened again", async () => {
    const control = start();
    control.actions.report(KEY, null);
    waiting(ROUTE).answer(200, { ok: true, report: REPORT });
    await settle();
    control.actions.report(KEY, null);
    expect(control.page.reports.size).toBe(0);
    expect(draws).toBe(3);
    expect(reportsAsked).toHaveLength(1);
    control.actions.report(KEY, null);
    expect(reportsAsked).toHaveLength(2);
  });

  it("leaves the board's reason in its place when the board does not open it", async () => {
    const control = start();
    control.actions.report(KEY, null);
    waiting(ROUTE).answer(404, { error: "gone", message: "檔案已經不在了。" });
    await settle();
    expect(control.page.reports.get(`${KEY}/`)).toEqual({
      state: "refused",
      why: "檔案已經不在了。",
    });
    expect(control.page.notice).toBeNull();
  });

  it("does not come back when it was closed, or the page left, before the board answered", async () => {
    const control = start();
    control.actions.report(KEY, null);
    const early = waiting(ROUTE);
    control.actions.report(KEY, null);
    early.answer(200, { ok: true, report: REPORT });
    await settle();
    expect(control.page.reports.size).toBe(0);
    expect(draws).toBe(2);
    control.actions.report(KEY, null);
    const late = waiting(ROUTE);
    control.hashChanged();
    late.answer(200, { ok: true, report: REPORT });
    await settle();
    expect(control.page.reports.size).toBe(0);
  });

  it("gives its button back when the board cannot be reached, or does not know the token", async () => {
    const control = start();
    control.actions.report(KEY, null);
    waiting(ROUTE).fail();
    await settle();
    expect(control.page.reports.size).toBe(0);
    expect(toasts).toEqual(["連不上看板服務，沒有讀到檔案。"]);
    expect(control.page.tokenBad).toBe(false);
    control.actions.report(KEY, null);
    waiting(ROUTE).answer(401, { error: "rejected", message: "missing or wrong token" });
    await settle();
    expect(control.page.reports.size).toBe(0);
    expect(control.page.tokenBad).toBe(true);
    expect(toasts).toHaveLength(1);
  });
});
