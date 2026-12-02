// The order of the 待辦 tab's cards: the hands-on items and every card of
// 等你決定. They follow the queues' chosen order; the board shows them all, so
// the order only changes their places. A card the captain put off (延後) is
// listed under 已延後 instead, the soonest back first, and is in its place
// again once it is back. Below them, 之後再決定 lists the decisions not yet
// the captain's turn, the earliest date first, whatever the order. Pure, so it
// is tested on its own. The reasons are in spec/card-sort.markdown, decisions
// 8 to 14.
import type { CardOrder } from "#board/hashtags.js";
import type { HoldView, TodoView, TurnView } from "#board/view.js";
import { liveTodos } from "./parts.js";
import { snoozeKey } from "./snooze.js";
import type { Snoozed } from "./snooze.js";
import { cardOrder, sortCards } from "./sort.js";
import type { Page, View } from "./state.js";

/** What the 待辦 order needs of the page's view. */
export type WaitSource = Pick<View, "todos" | "turns" | "holds" | "topics" | "idle" | "stalls"> & {
  hashtags: Pick<View["hashtags"], "views">;
};

type TimeOf = (view: WaitSource, key: string) => string | null | undefined;

/** Where each kind of card keeps the time it came to be (decision 10). */
const CREATED_AT: Record<TurnView["kind"], TimeOf> = {
  hold: (view, key) => view.holds.find((hold) => `${hold.home}\t${hold.task}` === key)?.hold_set,
  close: (view, key) => view.topics[key]?.close_at,
  idle: (view, key) => view.idle.find((card) => card.topic === key)?.since,
  stall: (view, key) => view.stalls.find((card) => card.key === key)?.since,
};

/** When a card of 等你決定 came to be; null or undefined when the board has no time for it. */
export function turnCreatedAt(view: WaitSource, turn: TurnView): string | null | undefined {
  return CREATED_AT[turn.kind](view, turn.key);
}

/** The cards of 等你決定 that `shows` lets through, every one, in `order`. */
export function shownTurns(
  view: WaitSource,
  shows: (topic: string | null) => boolean,
  order: CardOrder,
): TurnView[] {
  const turns = view.turns.filter((turn) => shows(turn.topic));
  return sortCards(turns, order, (turn) => turnCreatedAt(view, turn));
}

/** When a deferred decision's wait ends, in epoch milliseconds, or null when it names no time. */
function laterAt(hold: HoldView): number | null {
  const at = hold.hold_until === null ? Number.NaN : Date.parse(hold.hold_until);
  return Number.isNaN(at) ? null : at;
}

/** Earliest date first; a decision with no date after every dated one, in the board's order. */
function byLaterDate(a: HoldView, b: HoldView): number {
  const left = laterAt(a);
  const right = laterAt(b);
  if (left === null || right === null) return Number(left === null) - Number(right === null);
  return left - right;
}

/**
 * The decisions that are not the captain's turn yet (dated to a day still
 * ahead, or waiting on other work) that `shows` lets through, the earliest
 * date first whatever the order. They count nowhere until they come due.
 */
export function laterHolds(
  view: Pick<WaitSource, "holds">,
  shows: (topic: string | null) => boolean,
): HoldView[] {
  return view.holds.filter((hold) => !hold.live && shows(hold.topic)).toSorted(byLaterDate);
}

/** A card of 待辦 the captain put off, and when it comes back (epoch milliseconds). */
export type SnoozedCard = { until: number } & (
  | { kind: "todo"; todo: TodoView }
  | { kind: "turn"; turn: TurnView }
);

/** The 待辦 tab's sorted lists, in the order the page shows them now. */
export interface WaitLists {
  order: CardOrder;
  /** The hands-on items, the ones waiting on the captain before the claimed ones; none put off. */
  todos: TodoView[];
  /** 等你決定's cards; none put off. */
  turns: TurnView[];
  /** 已延後: the cards put off, the soonest back first. */
  snoozed: SnoozedCard[];
  /** 之後再決定: the decisions not yet due, the earliest date first. */
  later: HoldView[];
}

/**
 * The 待辦 tab's cards that `shows` lets through, in the queues' chosen order,
 * with the ones in `snoozed` taken out to 已延後.
 */
export function waitLists(
  page: Pick<Page, "filter" | "order">,
  view: WaitSource,
  shows: (topic: string | null) => boolean,
  snoozed: Snoozed,
): WaitLists {
  const order = cardOrder(page, view.hashtags.views);
  const todos = liveTodos({
    todos: sortCards(
      view.todos.filter((todo) => shows(todo.topic)),
      order,
      (todo) => todo.created_at,
    ),
  });
  const turns = shownTurns(view, shows, order);
  const todoBack = (todo: TodoView): number | undefined =>
    snoozed.get(snoozeKey("todo", todo.task));
  const turnBack = (turn: TurnView): number | undefined =>
    snoozed.get(snoozeKey(turn.kind, turn.key));
  const off: SnoozedCard[] = [
    ...todos.flatMap((todo) => {
      const until = todoBack(todo);
      return until === undefined ? [] : [{ until, kind: "todo" as const, todo }];
    }),
    ...turns.flatMap((turn) => {
      const until = turnBack(turn);
      return until === undefined ? [] : [{ until, kind: "turn" as const, turn }];
    }),
  ];
  return {
    order,
    todos: todos.filter((todo) => todoBack(todo) === undefined),
    turns: turns.filter((turn) => turnBack(turn) === undefined),
    snoozed: off.toSorted((a, b) => a.until - b.until),
    later: laterHolds(view, shows),
  };
}
