import { describe, expect, it } from "vitest";
import type { CardOrder } from "#board/hashtags.js";
import { generator } from "#board/seeded-random.test-helper.js";
import type { HoldView, TodoView, TurnView } from "#board/view.js";
import { snoozeKey } from "./snooze.js";
import type { Snoozed } from "./snooze.js";
import type { Page } from "./state.js";
import { laterHolds, shownTurns, turnCreatedAt, waitLists } from "./wait.js";
import type { WaitSource } from "./wait.js";

const ORDERS: CardOrder[] = ["priority", "newest", "oldest"];

function turn(kind: TurnView["kind"], key: string, topic: string | null): TurnView {
  return { kind, key, topic };
}

function todo(task: string, topic: string | null, createdAt: string, state = "open"): TodoView {
  return { task, topic, created_at: createdAt, state } as unknown as TodoView;
}

/** A board with a card of every kind, the newest a decision listed last. */
function board(): WaitSource {
  return {
    turns: [
      turn("hold", "main\th-old", "gpu"),
      turn("hold", "main\th-new", null),
      turn("close", "gpu", "gpu"),
      turn("idle", "web", "web"),
      turn("stall", "stall:web", "web"),
      turn("hold", "main\th-late", "web"),
    ],
    holds: [
      { home: "main", task: "h-old", hold_set: "2026-11-01T00:00:00Z", live: true },
      { home: "main", task: "h-new", hold_set: "2026-11-05T00:00:00Z", live: true },
      { home: "main", task: "h-late", hold_set: "2026-11-09T00:00:00Z", live: true },
    ],
    topics: { gpu: { close_at: "2026-11-03T00:00:00Z" }, web: { close_at: null } },
    idle: [{ topic: "web", since: "2026-11-04T00:00:00Z" }],
    stalls: [{ key: "stall:web", since: "2026-11-02T00:00:00Z" }],
    todos: [],
    hashtags: { views: [] },
  } as unknown as WaitSource;
}

const everything = (): boolean => true;
/** Nothing put off. */
const NONE: Snoozed = new Map();
const keys = (turns: TurnView[]): string[] => turns.map((entry) => entry.key);

describe("the creation time of a card in 等你決定", () => {
  it("is the hold's start for a decision, the proposal's for a close, and since for the board's cards", () => {
    const view = board();
    const times = view.turns.map((entry) => turnCreatedAt(view, entry));
    expect(times).toEqual([
      "2026-11-01T00:00:00Z",
      "2026-11-05T00:00:00Z",
      "2026-11-03T00:00:00Z",
      "2026-11-04T00:00:00Z",
      "2026-11-02T00:00:00Z",
      "2026-11-09T00:00:00Z",
    ]);
  });

  it("is nothing when the board has no time for the card", () => {
    const view = { ...board(), holds: [{ home: "main", task: "h-old", hold_set: null }] };
    expect(turnCreatedAt(view as WaitSource, turn("hold", "main\th-old", "gpu"))).toBeNull();
    expect(turnCreatedAt(view as WaitSource, turn("hold", "main\tgone", "gpu"))).toBeUndefined();
    expect(turnCreatedAt(view as WaitSource, turn("close", "web", "web"))).toBeNull();
    expect(turnCreatedAt(view as WaitSource, turn("close", "nowhere", null))).toBeUndefined();
    expect(turnCreatedAt(view as WaitSource, turn("idle", "gpu", "gpu"))).toBeUndefined();
    expect(turnCreatedAt(view as WaitSource, turn("stall", "stall:gone", null))).toBeUndefined();
  });
});

describe("the cards of 等你決定", () => {
  const all = ["main\th-old", "main\th-new", "gpu", "web", "stall:web", "main\th-late"];

  it("keeps the queue's own order under 照優先順序", () => {
    expect(keys(shownTurns(board(), everything, "priority"))).toEqual(all);
  });

  it("lists every card newest first or oldest first, a topicless one by its own time", () => {
    expect(keys(shownTurns(board(), everything, "newest"))).toEqual([
      "main\th-late",
      "main\th-new",
      "web",
      "gpu",
      "stall:web",
      "main\th-old",
    ]);
    expect(keys(shownTurns(board(), everything, "oldest"))).toEqual([
      "main\th-old",
      "stall:web",
      "gpu",
      "web",
      "main\th-new",
      "main\th-late",
    ]);
  });

  it("shows seven close proposals and a decision all at once, with nothing held back", () => {
    const proposals = Array.from({ length: 7 }, (_, index) =>
      turn("close", `t${index}`, `t${index}`),
    );
    const view = {
      ...board(),
      turns: [turn("hold", "main\th-old", "gpu"), ...proposals],
      topics: Object.fromEntries(proposals.map((entry) => [entry.key, { close_at: null }])),
    } as unknown as WaitSource;
    for (const order of ORDERS)
      expect(keys(shownTurns(view, everything, order)).toSorted()).toEqual([
        "main\th-old",
        "t0",
        "t1",
        "t2",
        "t3",
        "t4",
        "t5",
        "t6",
      ]);
  });

  it("orders only what the filter lets through", () => {
    const web = (topic: string | null): boolean => topic === "web";
    expect(shownTurns(board(), web, "priority")).toEqual([
      turn("idle", "web", "web"),
      turn("stall", "stall:web", "web"),
      turn("hold", "main\th-late", "web"),
    ]);
    expect(keys(shownTurns(board(), web, "oldest"))).toEqual(["stall:web", "web", "main\th-late"]);
    const gpu = (topic: string | null): boolean => topic === "gpu";
    expect(keys(shownTurns(board(), gpu, "newest"))).toEqual(["gpu", "main\th-old"]);
  });

  it("keeps the priority order among equal or unreadable times, in both directions", () => {
    const view = {
      ...board(),
      holds: [
        { home: "main", task: "h-old", hold_set: "2026-11-05" },
        { home: "main", task: "h-new", hold_set: "2026-11-05T00:00:00.000+00:00" },
        { home: "main", task: "h-late", hold_set: null },
      ],
      topics: { gpu: { close_at: "not a time" }, web: { close_at: null } },
      idle: [{ topic: "web", since: "2026-11-05T00:00:00Z" }],
      stalls: [{ key: "stall:web", since: "" }],
    } as unknown as WaitSource;
    expect(keys(shownTurns(view, everything, "newest"))).toEqual([
      "main\th-old",
      "main\th-new",
      "web",
      "gpu",
      "stall:web",
      "main\th-late",
    ]);
    expect(keys(shownTurns(view, everything, "oldest"))).toEqual([
      "gpu",
      "stall:web",
      "main\th-late",
      "main\th-old",
      "main\th-new",
      "web",
    ]);
  });

  it("is empty when there is no decision, or the filter lets none through", () => {
    for (const order of ORDERS) {
      expect(shownTurns({ ...board(), turns: [] }, everything, order)).toEqual([]);
      expect(shownTurns(board(), () => false, order)).toEqual([]);
    }
  });

  it("only reorders: every card the filter lets through, the same ones under every order", () => {
    const random = generator(20261128);
    for (let round = 0; round < 200; round += 1) {
      const size = Math.floor(random() * 12);
      const turns = Array.from({ length: size }, (_, index) =>
        turn("hold", `main\th${index}`, random() < 0.3 ? null : "gpu"),
      );
      const holds = turns.map((entry, index) => ({
        home: "main",
        task: `h${index}`,
        hold_set: random() < 0.2 ? null : `2026-11-0${1 + Math.floor(random() * 3)}`,
      }));
      const view = { ...board(), turns, holds } as unknown as WaitSource;
      const shows = (topic: string | null): boolean => topic !== null || round % 2 === 0;
      const passing = keys(turns.filter((entry) => shows(entry.topic)));
      for (const order of ORDERS)
        expect(keys(shownTurns(view, shows, order)).toSorted()).toEqual(passing.toSorted());
    }
  });
});

function page(view: string | null, order: CardOrder): Pick<Page, "filter" | "order"> {
  return { filter: { view } as Page["filter"], order };
}

describe("the 待辦 lists", () => {
  const hands: TodoView[] = [
    todo("k-high", "gpu", "2026-11-02T00:00:00Z"),
    todo("k-claimed", "gpu", "2026-11-09T00:00:00Z", "claimed"),
    todo("k-normal", "web", "2026-11-05T00:00:00Z"),
    todo("k-loose", null, "2026-11-01T00:00:00Z"),
  ];
  const source = (views: { id: string; order: CardOrder }[]): WaitSource =>
    ({ ...board(), todos: hands, hashtags: { views } }) as unknown as WaitSource;
  const tasks = (todos: TodoView[]): string[] => todos.map((entry) => entry.task);

  it("follows the page's own order when no saved view is chosen", () => {
    const lists = waitLists(page(null, "newest"), source([]), everything, NONE);
    expect(lists.order).toBe("newest");
    expect(tasks(lists.todos)).toEqual(["k-normal", "k-high", "k-loose", "k-claimed"]);
    expect(keys(lists.turns)[0]).toBe("main\th-late");
  });

  it("follows the chosen saved view's order, not the page's own", () => {
    const views = [{ id: "v1", order: "oldest" as const }];
    const lists = waitLists(page("v1", "newest"), source(views), everything, NONE);
    expect(lists.order).toBe("oldest");
    expect(tasks(lists.todos)).toEqual(["k-loose", "k-high", "k-normal", "k-claimed"]);
    expect(keys(lists.turns)[0]).toBe("main\th-old");
  });

  it("keeps the items waiting on the captain before the claimed ones, and the queue's order by default", () => {
    const lists = waitLists(page(null, "priority"), source([]), everything, NONE);
    expect(tasks(lists.todos)).toEqual(["k-high", "k-normal", "k-loose", "k-claimed"]);
    expect(keys(lists.turns)).toEqual([
      "main\th-old",
      "main\th-new",
      "gpu",
      "web",
      "stall:web",
      "main\th-late",
    ]);
  });

  it("lists only what the filter lets through", () => {
    const gpu = (topic: string | null): boolean => topic === "gpu";
    const lists = waitLists(page(null, "oldest"), source([]), gpu, NONE);
    expect(tasks(lists.todos)).toEqual(["k-high", "k-claimed"]);
    expect(keys(lists.turns)).toEqual(["main\th-old", "gpu"]);
  });

  it("is empty with nothing to do and nothing to decide", () => {
    const empty = { ...source([]), todos: [], turns: [] } as WaitSource;
    expect(waitLists(page(null, "newest"), empty, everything, NONE)).toEqual({
      order: "newest",
      todos: [],
      turns: [],
      snoozed: [],
      later: [],
    });
  });
});

describe("之後再決定's list", () => {
  const put = (task: string, until: string | null, topic: string | null = "gpu"): HoldView =>
    ({ home: "main", task, topic, live: false, hold_until: until }) as unknown as HoldView;
  const tasks = (holds: HoldView[]): string[] => holds.map((hold) => hold.task);

  it("takes only the decisions that are not due, the earliest date or time first", () => {
    const holds = [
      put("jan", "2027-01-15"),
      { ...put("due", "2026-11-30"), live: true },
      put("dec-time", "2026-12-31T05:00:00+08:00"),
      put("dec", "2026-12-31"),
      put("nov", "2026-12-01"),
    ];
    expect(tasks(laterHolds({ holds }, everything))).toEqual(["nov", "dec-time", "dec", "jan"]);
  });

  it("puts the ones with no date, or one it cannot read, after every dated one, in the board's order", () => {
    const holds = [
      put("none-a", null),
      put("bad", "someday"),
      put("dated", "2099-01-01"),
      put("none-b", null),
    ];
    expect(tasks(laterHolds({ holds }, everything))).toEqual(["dated", "none-a", "bad", "none-b"]);
  });

  it("keeps only the ones the filter lets through", () => {
    const holds = [
      put("gpu", "2027-01-01"),
      put("web", "2026-12-01", "web"),
      put("loose", "2026-12-02", null),
    ];
    expect(tasks(laterHolds({ holds }, (topic) => topic === "gpu"))).toEqual(["gpu"]);
    expect(tasks(laterHolds({ holds: [] }, everything))).toEqual([]);
  });

  it("is in the 待辦 lists the same whatever the order", () => {
    const view = {
      ...board(),
      holds: [put("b", "2027-01-02"), put("a", "2027-01-01")],
    } as WaitSource;
    for (const order of ORDERS)
      expect(tasks(waitLists(page(null, order), view, everything, NONE).later)).toEqual(["a", "b"]);
  });
});

describe("已延後's list", () => {
  const hands = [
    todo("k-open", "gpu", "2026-11-02T00:00:00Z"),
    todo("k-other", "web", "2026-11-05T00:00:00Z"),
  ];
  const view = { ...board(), todos: hands } as unknown as WaitSource;
  const BACK = Date.parse("2026-12-03T10:00:00Z");
  const off: Snoozed = new Map([
    [snoozeKey("hold", "main\th-new"), BACK + 1000],
    [snoozeKey("todo", "k-open"), BACK + 2000],
    [snoozeKey("close", "gpu"), BACK],
  ]);
  const names = (lists: ReturnType<typeof waitLists>): string[] =>
    lists.snoozed.map((card) => (card.kind === "todo" ? card.todo.task : card.turn.key));

  it("takes the cards put off out of 要你動手 and 等你決定, the soonest back first", () => {
    const lists = waitLists(page(null, "priority"), view, everything, off);
    expect(names(lists)).toEqual(["gpu", "main\th-new", "k-open"]);
    expect(lists.snoozed.map((card) => card.until)).toEqual([BACK, BACK + 1000, BACK + 2000]);
    expect(lists.todos.map((entry) => entry.task)).toEqual(["k-other"]);
    expect(keys(lists.turns)).toEqual(["main\th-old", "web", "stall:web", "main\th-late"]);
  });

  it("is the same whatever the order", () => {
    for (const order of ORDERS)
      expect(names(waitLists(page(null, order), view, everything, off))).toEqual([
        "gpu",
        "main\th-new",
        "k-open",
      ]);
  });

  it("keeps only the ones the filter lets through", () => {
    const gpu = (topic: string | null): boolean => topic === "gpu";
    const lists = waitLists(page(null, "priority"), view, gpu, off);
    expect(names(lists)).toEqual(["gpu", "k-open"]);
    expect(keys(lists.turns)).toEqual(["main\th-old"]);
  });

  it("puts a card back in its place in the order once it is back", () => {
    const lists = waitLists(page(null, "priority"), view, everything, NONE);
    expect(lists.snoozed).toEqual([]);
    expect(keys(lists.turns)).toEqual([
      "main\th-old",
      "main\th-new",
      "gpu",
      "web",
      "stall:web",
      "main\th-late",
    ]);
    expect(lists.todos.map((entry) => entry.task)).toEqual(["k-open", "k-other"]);
  });
});
