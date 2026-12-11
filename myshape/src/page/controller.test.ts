// The page's controls that wait on the board (controller.ts): its polls, the
// two steps of a confirmation, and the changes it shows before the board
// answers.
// The board is a fake that answers each request only when the test says so.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createController } from "./controller.js";
import type { Controller } from "./controller.js";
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
let toasts: string[] = [];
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

function stubBrowser(): void {
  open = [];
  sent = [];
  polls = [];
  toasts = [];
  draws = 0;
  vi.stubGlobal("location", { hash: "", pathname: "/", hostname: "127.0.0.1", reload: vi.fn() });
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
        }),
    ),
  );
}

/** A page that holds `view`, as after its first poll. */
function start(view: View = board()): Controller {
  stubBrowser();
  const control = createController("token", {
    draw: () => {
      draws += 1;
    },
    toast: (text) => toasts.push(text),
  });
  Object.assign(control.page, { view, updatesOf: "" });
  return control;
}

/** Lets every reply the board gave run its course through the page. */
function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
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
