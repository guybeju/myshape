// Speed budgets for every control on the board page, on board data the size
// of a busy live board (live-size.test-helper.ts). Each control runs its real
// handler (controller.ts) and the page draws into a fake page
// (fake-dom.test-helper.ts). The board never answers (fetch stays pending):
// whatever a control shows, it shows without waiting for the board.
//
// The budgets, and why:
// - Shown at once: a control's answer is on the page when its handler
//   returns, drawn once. A round trip to the board, then its poll and a
//   redraw, cost 600-1,900 ms on the live board; a person reads a response
//   within 100 ms as instant.
// - CHANGES_PER_CLICK: the nodes a click puts on the page or takes off it.
//   Chrome lays out and paints what changed: the page built anew on every
//   click put about 11,000 elements on it; a click now changes at most about
//   120 (filing work under a topic: the menu's topics and the moved row).
// - SCRIPT_MS: the fastest of RUNS times of a control's handler and redraw
//   here. The other test files run at the same time and slow any one run
//   (a median of 21.6 ms for 篩選, 5.5-7 ms alone, at load 4.5 on 20 cores);
//   code that got slower is slower in every run.
//   Chrome took 3-5 times this page's time for the same redraw on the same
//   data, then lays out and paints: 20 ms here keeps Chrome near 100 ms.
//   Times taken on a busy host, or with coverage counting every line, say
//   nothing of the page: this budget is checked only when times count
//   (speed.test-helper.ts timesUncounted).
// - OPTIONS_PER_MENU: Chrome lays out every <option> on the page; 6,138 of
//   them cost 250-390 ms a tab switch. A closed topic menu holds only its
//   prompt (parts.ts fileMenu).
import { afterEach, describe, expect, it, vi } from "vitest";
import { createController } from "./controller.js";
import type { Controller } from "./controller.js";
import { morph, startRender } from "./dom.js";
import { FakeElement, FakeNode, stubDocument } from "./fake-dom.test-helper.js";
import { TABS } from "./filter.js";
import { frame, homePane } from "./frame.js";
import { NOW, liveSizeView } from "./live-size.test-helper.js";
import type { Page, View } from "./state.js";
import { median, timesUncounted } from "../speed.test-helper.js";

const SCRIPT_MS = 20;
const CHANGES_PER_CLICK = 200;

/** Each control is used this many times for its fastest time. */
const RUNS = 5;
const OPTIONS_PER_MENU = 1;
/** A screen of a board this size takes seconds on a loaded host. */
const SCREEN_TIMEOUT_MS = 300_000;

/** A page the controller draws into, and what its controls asked of the board. */
interface Harness {
  control: Controller;
  root: FakeElement;
  draws: number;
  requests: string[];
  /** Puts the page back where its screen stood, drawn. */
  reset: () => void;
}

/** Where the page stands before a control is used: a tab, a topic page, an open panel. */
interface Screen {
  name: string;
  hash: string;
  setup: (page: Page) => void;
}

const VIEW: View = liveSizeView();
const TOPIC = VIEW.updates.find((update) => update.topic !== null)?.topic ?? "";

const SCREENS: Screen[] = [
  ...TABS.map((tab) => ({
    name: `tab ${tab}`,
    hash: "",
    setup: (page: Page) => {
      page.tab = tab;
    },
  })),
  ...(["menu", "archive", "merge"] as const).map((panel) => ({
    name: `panel ${panel}`,
    hash: "",
    setup: (page: Page) => {
      page.panel = panel;
    },
  })),
  {
    name: "tag settings",
    hash: "",
    setup: (page) => Object.assign(page, { tab: "more", tagPanel: "settings" }),
  },
  {
    name: "topic page",
    hash: `#/topic/${TOPIC}`,
    setup: (page) => Object.assign(page, { updatesOf: TOPIC }),
  },
  {
    name: "a decision's confirmation step",
    hash: "",
    setup: (page) => {
      const hold = VIEW.holds[0];
      page.pending.set(`answer:${hold?.home}/${hold?.task}`, {
        path: "holds/answer",
        body: { answer: "A" },
        confirm: "code",
        expiresAt: Number.POSITIVE_INFINITY,
        data: {},
      });
    },
  },
];

/** Whether a control set the page's fragment, which the browser follows with a hashchange event. */
let hashAssigned = false;

/** Counts the nodes put on the page and taken off it, from here on. */
function countChanges(): void {
  for (const name of ["insertBefore", "removeChild"] as const) {
    const own = FakeNode.prototype[name] as (this: FakeNode, ...args: FakeNode[]) => FakeNode;
    vi.spyOn(FakeNode.prototype, name).mockImplementation(function (
      this: FakeNode,
      ...args: FakeNode[]
    ) {
      if (this.isConnected) changes += 1;
      return own.apply(this, args);
    });
  }
}

function stubBrowser(requests: string[]): void {
  stubDocument();
  let hash = "";
  const location = {
    get hash() {
      return hash;
    },
    set hash(value: string) {
      hash = value;
      hashAssigned = true;
    },
    pathname: "/",
    hostname: "127.0.0.1",
    reload: vi.fn(),
  };
  vi.stubGlobal("location", location);
  vi.stubGlobal("history", {
    // Unlike setting location.hash, replaceState sends no hashchange event.
    replaceState: (_state: unknown, _title: string, url: string) => {
      hash = url.includes("#") ? url.slice(url.indexOf("#")) : "";
    },
  });
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: vi.fn() });
  vi.stubGlobal("window", { scrollTo: vi.fn() });
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init: RequestInit) => {
      requests.push(`${init.method ?? "GET"} ${url}`);
      return new Promise(() => undefined);
    }),
  );
}

/** A page on `screen`, drawn once, with the board never answering. */
function harness(screen: Screen): Harness {
  const requests: string[] = [];
  stubBrowser(requests);
  location.hash = screen.hash;
  const root = new FakeElement("div");
  root.isDocument = true;
  const result = { root, draws: 0, requests } as Harness;
  result.control = createController("token", {
    draw: () => {
      result.draws += 1;
      startRender();
      morph(root as unknown as Element, frame(result.control.page, result.control.actions));
    },
    toast: vi.fn(),
  });
  const page = result.control.page;
  Object.assign(page, { view: VIEW, updatesOf: "" });
  screen.setup(page);
  const stood = { ...page, pending: new Map(page.pending) };
  result.reset = () => {
    Object.assign(page, stood, {
      drafts: new Map(),
      pending: new Map(stood.pending),
      editing: new Set(),
      open: new Set(),
      sending: 0,
    });
    location.hash = screen.hash;
    startRender();
    morph(root as unknown as Element, frame(page, result.control.actions));
    updateHiddenPanes(result);
    result.draws = 0;
    result.requests.length = 0;
  };
  result.reset();
  return result;
}

/** What board.ts does once a redraw is on screen: brings the hidden tabs' panes up to date. */
function updateHiddenPanes(page: Harness): void {
  for (const tab of TABS) {
    if (tab === page.control.page.tab) continue;
    const pane = walk(page.root).find((element) => element.getAttribute("data-pane") === tab);
    if (pane !== undefined)
      morph(pane as unknown as Element, homePane(page.control.page, page.control.actions, tab));
  }
}

function walk(node: FakeNode): FakeElement[] {
  const own = node instanceof FakeElement ? [node] : [];
  return [...own, ...node.childNodes.flatMap(walk)];
}

function textOf(node: FakeNode): string {
  if ("data" in node) return String((node as unknown as { data: string }).data);
  return node.childNodes.map(textOf).join("");
}

/** What kind of control `element` is: its tag, class, events, key and words, numbers left out. */
function kindOf(element: FakeElement): string {
  const words = textOf(element).replaceAll(/\d+/g, "#").slice(0, 16);
  const events = [...element.listeners.keys()].toSorted().join(",");
  const key = (element.getAttribute("data-key") ?? "").split(":")[0];
  const hint = element.getAttribute("placeholder") ?? "";
  return `${element.tagName}.${element.className}|${events}|${key}|${hint}|${words}`;
}

/** Each kind of control on the page, in page order. */
function controls(root: FakeElement): string[] {
  return [
    ...new Set(
      walk(root)
        .filter((element) => element.listeners.size > 0)
        .map(kindOf),
    ),
  ];
}

const ORDER = [
  "focus",
  "pointerdown",
  "mousedown",
  "click",
  "input",
  "change",
  "keydown",
  "compositionend",
];

function eventFor(type: string, element: FakeElement): unknown {
  return {
    type,
    target: element,
    currentTarget: element,
    key: "Enter",
    isComposing: false,
    preventDefault: () => undefined,
    stopPropagation: () => undefined,
  };
}

/** Gives a box or a menu a value, as the captain would before the change or the input event. */
function choose(element: FakeElement): void {
  const box = element as unknown as { value: string };
  if (element.tagName === "select") {
    const option = element.childNodes.find(
      (child) => (child as unknown as { value?: string }).value !== "",
    ) as unknown as { value: string } | undefined;
    box.value = option?.value ?? "";
  } else if (element.tagName === "input" || element.tagName === "textarea") {
    box.value = element.getAttribute("type") === "number" ? "3" : "測試 text";
  }
}

interface Outcome {
  ms: number;
  draws: number;
  requests: string[];
  /** Nodes the click put on the page or took off it. */
  changes: number;
}

let changes = 0;

/** Uses the first control of `kind` on the page the way the captain would. */
function use(page: Harness, kind: string): Outcome {
  const element = walk(page.root).find(
    (candidate) => candidate.listeners.size > 0 && kindOf(candidate) === kind,
  );
  if (element === undefined) {
    const all = controls(page.root);
    const near = [`count ${all.length}`, ...all.filter((other) => other.includes("Topic"))];
    throw new Error(
      `no control of kind ${kind}; hash=${location.hash} tab=${page.control.page.tab} like: ${near.slice(0, 4).join(" ; ")}`,
    );
  }
  hashAssigned = false;
  const before = { draws: page.draws, requests: page.requests.length };
  changes = 0;
  const start = performance.now();
  for (const type of ORDER) {
    const listener = element.listeners.get(type);
    if (listener === undefined) continue;
    if (type === "change" || type === "input") choose(element);
    listener(eventFor(type, element));
  }
  // The browser follows a changed fragment (actions.open) with a hashchange event.
  if (hashAssigned) page.control.hashChanged();
  return {
    ms: performance.now() - start,
    draws: page.draws - before.draws,
    requests: page.requests.slice(before.requests),
    changes,
  };
}

describe("every control on the board page, on a board of live size", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each(SCREENS)(
    "on $name answers on the page at once, within its budget",
    (screen) => {
      const page = harness(screen);
      countChanges();
      const kinds = controls(page.root);
      expect(kinds.length).toBeGreaterThan(0);
      const slow: string[] = [];
      const waiting: string[] = [];
      const busy: string[] = [];
      for (const kind of kinds) {
        const runs = Array.from({ length: RUNS }, () => {
          const outcome = use(page, kind);
          page.reset();
          return outcome;
        });
        const first = runs[0] as Outcome;
        if (first.requests.length > 0 && first.draws === 0)
          waiting.push(`${kind} -> ${first.requests.join(" ")}`);
        if (first.draws > 1) waiting.push(`${kind} drew ${first.draws} times`);
        if (first.changes > CHANGES_PER_CLICK) busy.push(`${kind}: ${first.changes} nodes`);
        const ms = Math.min(...runs.map((run) => run.ms));
        if (ms > SCRIPT_MS) slow.push(`${kind}: ${ms.toFixed(1)} ms`);
      }
      expect(waiting, "controls that wait for the board or draw more than once").toEqual([]);
      expect(busy, `controls that change more than ${CHANGES_PER_CLICK} nodes`).toEqual([]);
      const untimed = timesUncounted();
      if (untimed === null) expect(slow, `controls over ${SCRIPT_MS} ms`).toEqual([]);
      else process.stdout.write(`speed.test: ${screen.name}: times not checked, ${untimed}\n`);
    },
    SCREEN_TIMEOUT_MS,
  );

  it.each(SCREENS)("on $name holds one option per closed topic menu", (screen) => {
    const elements = walk(harness(screen).root);
    const menus = elements.filter((element) => element.hasAttribute("data-menu"));
    const options = menus.reduce((sum, menu) => sum + menu.childNodes.length, 0);
    expect(options).toBeLessThanOrEqual(menus.length * OPTIONS_PER_MENU);
  });
});

/** How many lines every home posts in a round: a burst far above the few a minute they post. */
const BURST = 50;
const ROUNDS = 6;
/** Taking in one reply from the board: under a frame's worth of script, so a click is not held up. */
const APPLY_MS = 50;

/** The board's replies to the page's polls, one per round, then nothing new. */
function boardReplies(rounds: View[]): void {
  let next = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(() => {
      const view = rounds[next];
      next += 1;
      const data = view === undefined ? { changed: false } : { changed: true, ...view };
      return Promise.resolve({ status: 200, json: () => Promise.resolve(data) });
    }),
  );
}

describe("what a control that changes the board shows before the board answers", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("puts a card off on 延後 and brings it back on 取消延後, each in one redraw", () => {
    // The view's snoozes run a day from NOW; on the real clock they would already be over.
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const page = harness(SCREENS[0] as Screen);
    const snoozed = (): number => page.control.page.view?.snoozes.length ?? 0;
    const press = (label: RegExp): void => {
      const button = walk(page.root).find(
        (element) => element.tagName === "button" && label.test(textOf(element)),
      ) as FakeElement;
      const draws = page.draws;
      button.listeners.get("click")?.({ target: button });
      expect(page.draws - draws).toBe(1);
    };
    const before = snoozed();
    press(/^延後/);
    expect(snoozed()).toBe(before + 1);
    press(/^取消延後$/);
    expect(snoozed()).toBe(before);
  });
});

describe("updates from every home while the captain uses the page", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const rounds = Array.from({ length: ROUNDS }, (_, round) => liveSizeView(round + 1, BURST));
  const tabWait = SCREENS[0] as Screen;

  it("are taken in one redraw per reply, each within its budget, none piling up", async () => {
    const page = harness(tabWait);
    boardReplies(rounds);
    const times: number[] = [];
    for (const round of rounds) {
      const draws = page.draws;
      const start = performance.now();
      expect(await page.control.poll()).toBe(true);
      times.push(performance.now() - start);
      expect(page.draws - draws).toBe(1);
      expect(page.control.page.view?.version).toBe(round.version);
    }
    expect(await page.control.poll()).toBe(false);
    if (timesUncounted() === null) expect(median(times)).toBeLessThanOrEqual(APPLY_MS);
  });

  it("leave the box being typed in, an open fold and an open menu as they were", async () => {
    const page = harness(tabWait);
    const elements = walk(page.root);
    const box = elements.find((element) =>
      (element.getAttribute("data-key") ?? "").startsWith("answer-text:"),
    ) as unknown as { value: string } & FakeElement;
    const fold = elements.find(
      (element) => element.tagName === "details" && element.hasAttribute("data-key"),
    );
    const menu = elements.find((element) => element.hasAttribute("data-menu"));
    expect([box, fold, menu].every((element) => element !== undefined)).toBe(true);
    // The captain types, opens a fold and opens a topic menu.
    box.value = "正在打的回覆";
    box.listeners.get("input")?.({ target: box });
    fold?.setAttribute("open", "");
    menu?.listeners.get("focus")?.({ target: menu });
    const options = menu?.childNodes.length ?? 0;
    let writes = 0;
    let value = box.value;
    Object.defineProperty(box, "value", {
      get: () => value,
      set: (next: string) => {
        writes += 1;
        value = next;
      },
    });
    vi.stubGlobal("document", { ...document, activeElement: box });
    boardReplies(rounds);
    for (let round = 0; round < rounds.length; round += 1) await page.control.poll();
    expect(box.isConnected).toBe(true);
    expect(writes).toBe(0);
    expect(box.value).toBe("正在打的回覆");
    expect(fold?.isConnected && fold.hasAttribute("open")).toBe(true);
    expect(menu?.isConnected).toBe(true);
    expect(menu?.childNodes.length).toBe(options);
  });

  it("never hold up a click: one that comes while a reply is on its way answers at once", async () => {
    const page = harness(tabWait);
    boardReplies(rounds);
    const reply = page.control.poll();
    const tab = walk(page.root).find(
      (element) => element.tagName === "button" && textOf(element) === "佇列",
    ) as FakeElement;
    const draws = page.draws;
    tab.listeners.get("click")?.({ target: tab });
    expect(page.draws - draws).toBe(1);
    expect(page.control.page.tab).toBe("queue");
    await reply;
    expect(page.control.page.tab).toBe("queue");
    expect(page.control.page.view?.version).toBe(rounds[0]?.version);
  });
});
