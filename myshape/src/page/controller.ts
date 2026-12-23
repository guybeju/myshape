// The page's state and what changes it: the actions the page's controls
// call, the polls that bring the board's updates, and the page's reaction to
// its URL. Drawing is the screen's (board.ts): an action changes the state,
// then asks for one redraw. Tests load this module without the page's entry
// script (speed.test.ts).
//
// Each part lives in its own module: the reads of the board and the page's
// view (polling.ts, drawn-changes.ts), the changes sent to it (changes.ts),
// two-step changes (two-step.ts), the URL (navigation.ts), the linked reports
// (reports.ts), and the controls that change only this page
// (page-controls.ts). This module wires them.
import type { CardOrder } from "#board/hashtags.js";
import { Changes } from "./changes.js";
import type { PageContext, Screen } from "./context.js";
import { parseTab } from "./filter.js";
import { Navigation, urlFilter } from "./navigation.js";
import { PageControls } from "./page-controls.js";
import { Polls } from "./polling.js";
import { Reports } from "./reports.js";
import { ORDER_KEY, parseOrder } from "./sort.js";
import type { Actions, Page } from "./state.js";
import { TwoSteps } from "./two-step.js";

export interface Controller {
  page: Page;
  actions: Actions;
  /** Asks the board for what changed; returns whether the page was redrawn. */
  poll: () => Promise<boolean>;
  /** Follows the URL fragment the captain changed (a topic link, back, a pasted filter). */
  hashChanged: () => void;
  /** Keeps the confirmation countdown current and drops confirmations that ran out. */
  expirePending: () => void;
}

/** The page's own card order; a browser that will not lend its storage lists by priority. */
function storedOrder(): CardOrder {
  try {
    return parseOrder(localStorage.getItem(ORDER_KEY));
  } catch (error) {
    console.warn(
      "myshape: localStorage cannot be read, so the cards are listed by priority",
      error,
    );
    return "priority";
  }
}

/** The page before it hears from the board at `token`, at the place its URL names. */
function newPage(token: string): Page {
  return {
    view: null,
    down: false,
    tokenBad: token === "",
    drafts: new Map(),
    pending: new Map(),
    editing: new Set(),
    panel: null,
    notice: null,
    filter: urlFilter(),
    tab: parseTab(location.hash),
    segment: "high",
    order: storedOrder(),
    tagPanel: null,
    schedulePanel: null,
    open: new Set(),
    reports: new Map(),
    updatesOf: null,
    sending: 0,
  };
}

interface Parts {
  navigation: Navigation;
  controls: PageControls;
  changes: Changes;
  steps: TwoSteps;
  reports: Reports;
}

/** The page's controls, each handed to the part that answers it. */
function pageActions({ navigation, controls, changes, steps, reports }: Parts): Actions {
  return {
    open: (topic) => navigation.open(topic),
    refresh: () => changes.refresh(),
    draft: (key, value) => controls.draft(key, value),
    setPanel: (panel) => controls.set("panel", panel),
    edit: (key, on) => controls.edit(key, on),
    topic: (op, body) => changes.topic(op, body),
    move: (topic, queue, anchor) => changes.move(topic, queue, anchor),
    ask: (key, path, body) => steps.ask(key, path, body),
    confirm: (key) => steps.confirm(key),
    cancel: (key) => steps.cancel(key),
    claim: (task) => changes.claim(task),
    message: (topic, key, wrap) => changes.message(topic, key, wrap),
    direct: (home, task, key) => changes.direct(home, task, key),
    tag: (home, task, topic) => changes.tag(home, task, topic),
    resend: (write) => steps.resend(write),
    ignore: (write) => changes.ignore(write),
    send: (path, body) => changes.send(path, body),
    setFilter: (filter) => navigation.setFilter(filter),
    setTab: (tab) => navigation.setTab(tab),
    setSegment: (segment) => controls.set("segment", segment),
    setOrder: (order) => changes.setOrder(order),
    setTagPanel: (panel) => controls.set("tagPanel", panel),
    setSchedulePanel: (panel) => controls.set("schedulePanel", panel),
    toggle: (key) => controls.toggle(key),
    report: (key, part) => reports.toggle(key, part),
  };
}

/** The page's state and its actions, for the board at `token`, drawn on `screen`. */
export function createController(token: string, screen: Screen): Controller {
  const context: PageContext = { page: newPage(token), screen, token };
  const navigation = new Navigation(context, () => void polls.poll());
  const polls = new Polls(context, (view) => navigation.firstView(view));
  const changes = new Changes(context, polls);
  const steps = new TwoSteps(context, polls, changes);
  const controls = new PageControls(context);
  const reports = new Reports(context);
  return {
    page: context.page,
    actions: pageActions({ navigation, controls, changes, steps, reports }),
    poll: () => polls.poll(),
    hashChanged: () => navigation.hashChanged(),
    expirePending: () => steps.expirePending(),
  };
}
