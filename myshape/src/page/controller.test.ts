// The page's controls that wait on the board (controller.ts): the changes the
// page shows before the board answers.
// The board is a fake that answers each request only when the test says so.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createController } from "./controller.js";
import type { Controller } from "./controller.js";
import type { View } from "./state.js";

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
let toasts: string[] = [];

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
  toasts = [];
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
    draw: () => undefined,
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
