// The page's entry script: draws the page from the controller's state
// (controller.ts), runs its polls and timers, and handles dragging topics
// between queues, with the mouse's native drag and drop or a finger's long
// press on ⠿.
import type { Queue } from "#board/topics.js";
import { takeToken } from "./api.js";
import { placeCardMenus } from "./card-menu.js";
import { createController } from "./controller.js";
import { h, replaceChildren } from "./dom.js";
import { dropPlace } from "./drop.js";
import type { Listing, Place, Slot, Target } from "./drop.js";
import { TABS } from "./filter.js";
import type { Tab } from "./filter.js";
import { frame, homePane } from "./frame.js";
import { resizeMenus, sizeMenus } from "./parts.js";
import { redraw } from "./redraw.js";
import { currentTopic } from "./state.js";
import { snoozeEnded } from "./snooze.js";
import { indexAt, listenForTouchDrag } from "./touch.js";
import type { Band } from "./touch.js";

const POLL_MS = 5000;
/** How often 用量 and 機器 are redrawn so their times and 問不到 stay current. */
const USAGE_REDRAW_MS = 30_000;
const TOAST_MS = 6000;

const app = document.getElementById("app") as HTMLElement;
const toastBox = document.getElementById("toast") as HTMLElement;
const token = takeToken();
const control = createController(token, { draw: () => render(), toast });
const { page, actions, poll } = control;
/** The card being dragged, and where it was when the drag started. */
let dragged: { id: string; start: Slot } | null = null;
let toastTimer: number | undefined;
/** When the page was last drawn: a card put off that came back since then needs a redraw. */
let renderedAt = Date.now();

/** Counts redraws, so a pane update a later redraw made needless is skipped. */
let redraws = 0;

/** Brings the hidden pane of `tab` up to what a full redraw would build now. */
function updatePane(tab: Tab): void {
  const pane = app.querySelector(`.home > .pane[data-pane="${tab}"]`);
  if (pane !== null) redraw(pane, homePane(page, actions, tab));
}

/**
 * A redraw builds only the shown tab's pane (home.ts panes): once the redraw
 * is on screen, bring each hidden pane up to date, one pane per task, so the
 * page answers in between and every pane matches what a full redraw would
 * have built. A later redraw, or a drag, makes the update needless.
 */
function updateHiddenPanes(): void {
  redraws += 1;
  const round = redraws;
  const hidden = TABS.filter((tab) => tab !== page.tab);
  window.requestAnimationFrame(() => {
    for (const tab of hidden) {
      window.setTimeout(() => {
        if (round === redraws && dragged === null && page.tab !== tab) updatePane(tab);
      }, 0);
    }
  });
}

/**
 * Redraws the page, keeping the focused input, its caret, and any opened
 * <details> (redraw.ts).
 */
function render(): void {
  if (dragged !== null) return;
  renderedAt = Date.now();
  redraw(app, frame(page, actions));
  sizeMenus(app);
  placeCardMenus(app, band());
  updateHiddenPanes();
}

function toast(text: string, countdownUntil?: number): void {
  window.clearInterval(toastTimer);
  const close = (): void => {
    window.clearInterval(toastTimer);
    replaceChildren(toastBox);
  };
  const draw = (): void => {
    const left = countdownUntil === undefined ? 0 : Math.ceil((countdownUntil - Date.now()) / 1000);
    if (countdownUntil !== undefined && left <= 0) {
      close();
      return;
    }
    replaceChildren(
      toastBox,
      h(
        "div",
        { class: "card", onclick: close },
        countdownUntil === undefined ? text : `${left} 秒後${text}`,
      ),
    );
  };
  draw();
  if (countdownUntil === undefined) toastTimer = window.setTimeout(close, TOAST_MS);
  else toastTimer = window.setInterval(draw, 1000);
}

function topicCardAt(event: Event): HTMLElement | null {
  return (event.target as HTMLElement).closest<HTMLElement>(".topic[data-topic]");
}

/** The topic of a card in a queue's list; null for the drop hint or no card at all. */
function topicOf(element: Element | null): string | null {
  return element === null ? null : element.getAttribute("data-topic");
}

/** Where a card sits in its queue's list as the page shows it. */
function slotOf(card: HTMLElement): Slot | null {
  const queue = card.closest<HTMLElement>(".queue")?.dataset["queue"] as Queue | undefined;
  if (queue === undefined) return null;
  return {
    queue,
    above: topicOf(card.previousElementSibling),
    below: topicOf(card.nextElementSibling),
  };
}

/** The cards a queue's box lists, without the one being dragged. */
function othersIn(box: Element | null, card: HTMLElement): HTMLElement[] {
  const cards = box?.querySelectorAll<HTMLElement>(".topic[data-topic]") ?? [];
  return [...cards].filter((entry) => entry !== card);
}

/** The last card a queue lists, not counting the dragged one: a segment drop lands after it. */
function lastIn(queue: string, card: HTMLElement): string | null {
  const box = app.querySelector(`.queue[data-queue="${CSS.escape(queue)}"]`);
  return topicOf(othersIn(box, card).at(-1) ?? null);
}

/**
 * What a drop on `element` lands on: a segment button, or a queue's list at
 * the card's place in it. A box the card is not in (listed by creation time
 * it stays where it was) is a drop at that list's end.
 */
function targetAt(element: Element | null, card: HTMLElement): Target | null {
  return segmentAt(element, card) ?? listAt(element, card);
}

function segmentAt(element: Element | null, card: HTMLElement): Target | null {
  const button = element?.closest<HTMLElement>(".segs button[data-segment]");
  const segment = button?.dataset["segment"] as Queue | undefined;
  return segment === undefined ? null : { kind: "segment", segment, last: lastIn(segment, card) };
}

function listAt(element: Element | null, card: HTMLElement): Target | null {
  const box = element?.closest<HTMLElement>(".queue[data-queue]") ?? null;
  if (box === null) return null;
  const queue = box.dataset["queue"] as Queue;
  const slot = box.contains(card) ? slotOf(card) : null;
  return { kind: "list", slot: slot ?? { queue, above: lastIn(queue, card), below: null } };
}

/**
 * How the queues list their cards, which the drop reads: under a filter
 * (spec/drag-under-filter.markdown), by creation time (spec/card-sort.markdown).
 */
function listingOf(card: HTMLElement): Listing {
  const box = card.closest<HTMLElement>(".queue");
  return {
    filtered: box?.dataset["filtered"] === "true",
    byTime: box?.dataset["byTime"] === "true",
  };
}

function placeAt(target: Target, card: HTMLElement, start: Slot): Place | null {
  return dropPlace(start, target, listingOf(card));
}

/** While dragging, the card itself is moved in the DOM so the order updates under the pointer. */
function dragOver(event: DragEvent): void {
  if (dragged === null) return;
  const card = app.querySelector<HTMLElement>(".topic.dragging");
  const queue = (event.target as HTMLElement).closest<HTMLElement>(".queue");
  if (card === null || queue === null) return;
  event.preventDefault();
  // Listed by creation time, a place in the list is no priority: the card stays where it was.
  if (queue.dataset["byTime"] === "true") return;
  const over = topicCardAt(event);
  const list = queue.querySelector(".list") as HTMLElement;
  if (over === null) list.insertBefore(card, list.querySelector(".empty"));
  else if (over !== card) {
    const box = over.getBoundingClientRect();
    over.parentElement?.insertBefore(
      card,
      event.clientY < box.top + box.height / 2 ? over : over.nextSibling,
    );
  }
}

function drop(event: DragEvent): void {
  const card = app.querySelector<HTMLElement>(".topic.dragging");
  if (dragged === null || card === null) return;
  const target = targetAt(event.target as Element, card);
  if (target === null) return;
  event.preventDefault();
  const place = placeAt(target, card, dragged.start);
  if (place !== null) actions.move(dragged.id, place.queue, place.anchor);
}

function startDrag(card: HTMLElement, start: Slot): void {
  dragged = { id: card.dataset["topic"] ?? "", start };
  card.classList.add("dragging");
  app.classList.add("dragging-now");
}

/** Without a drop (Esc, or let go outside a queue) the redraw puts the card back. */
function endDrag(): void {
  dragged = null;
  app.classList.remove("dragging-now");
  render();
}

/**
 * Whether the press now down began on a card's tools (card-menu.ts): a
 * drag's start names the card, not the button or box it began on, so the
 * press tells. A press there moves no card.
 */
let pressOnTools = false;
app.addEventListener(
  "pointerdown",
  (event) => {
    pressOnTools =
      (event.target as Element).closest(".card-tools, .card-menu, .card-note") !== null;
  },
  true,
);
for (const type of ["pointerup", "pointercancel"])
  app.addEventListener(type, () => {
    pressOnTools = false;
  });

app.addEventListener("dragstart", (event) => {
  if (pressOnTools) {
    event.preventDefault();
    return;
  }
  const card = topicCardAt(event);
  const start = card === null ? null : slotOf(card);
  if (card === null || start === null || event.dataTransfer === null) return;
  startDrag(card, start);
  event.dataTransfer.setData("text/plain", card.dataset["topic"] ?? "");
  event.dataTransfer.effectAllowed = "move";
});
app.addEventListener("dragover", dragOver);
app.addEventListener("drop", drop);
app.addEventListener("dragend", endDrag);

/** A finger places the card by height alone: a box's title or a gap between cards is no jump. */
function slideCard(card: HTMLElement, element: Element | null, y: number): void {
  // Listed by creation time, a place in the list is no priority: the card stays where it was.
  const box = element?.closest<HTMLElement>('.queue[data-by-time="false"]') ?? null;
  const list = box?.querySelector(".list") ?? null;
  if (box === null || list === null) return;
  const others = othersIn(box, card);
  const at = indexAt(others.map(middleOf), y);
  list.insertBefore(card, others[at] ?? list.querySelector(".empty"));
}

function middleOf(element: Element): number {
  const box = element.getBoundingClientRect();
  return box.top + box.height / 2;
}

/** Marks the segment button under the finger when letting go there would move the card. */
function markDrop(card: HTMLElement, element: Element | null, start: Slot): void {
  for (const button of app.querySelectorAll(".segs button.drop")) button.classList.remove("drop");
  const target = targetAt(element, card);
  if (target?.kind !== "segment" || placeAt(target, card, start) === null) return;
  element?.closest(".segs button")?.classList.add("drop");
}

/**
 * The top of what is fixed at the window's bottom: a topic page's message
 * box; on a phone, the tab bar and the 用量 line resting on it; else the
 * window's bottom.
 */
function bottomBar(): number {
  const composer = app.querySelector(".composer")?.getBoundingClientRect();
  if (composer !== undefined) return composer.top;
  const tabs = app.querySelector(".tabs")?.getBoundingClientRect();
  if (tabs === undefined || tabs.bottom < window.innerHeight - 1) return window.innerHeight;
  const usage = app.querySelector(".usage-spot")?.getBoundingClientRect();
  return usage !== undefined && usage.bottom >= tabs.top - 1 ? usage.top : tabs.top;
}

/** The part of the window between the sticky header and what is fixed at its bottom (bottomBar). */
function band(): Band {
  const header = document.querySelector("header")?.getBoundingClientRect().bottom ?? 0;
  return { top: Math.max(0, header), bottom: bottomBar() };
}

/** The card a finger lifted and where it started; null when no card is lifted. */
function lifted(): { card: HTMLElement; start: Slot; id: string } | null {
  const card = app.querySelector<HTMLElement>(".topic.dragging");
  return dragged === null || card === null ? null : { card, ...dragged };
}

function liftCard(card: HTMLElement): boolean {
  const start = slotOf(card);
  if (start === null) return false;
  startDrag(card, start);
  card.classList.add("lifted");
  return true;
}

function fingerAt(x: number, y: number): void {
  const held = lifted();
  if (held === null) return;
  const element = document.elementFromPoint(x, y);
  slideCard(held.card, element, y);
  markDrop(held.card, element, held.start);
}

function fingerUp(x: number, y: number): void {
  const held = lifted();
  const target = held === null ? null : targetAt(document.elementFromPoint(x, y), held.card);
  const place = held === null || target === null ? null : placeAt(target, held.card, held.start);
  if (held !== null && place !== null) actions.move(held.id, place.queue, place.anchor);
  endDrag();
}

listenForTouchDrag(
  app,
  { lift: liftCard, hover: fingerAt, release: fingerUp, cancel: endDrag },
  band,
);

window.addEventListener("hashchange", () => control.hashChanged());
document.addEventListener("visibilitychange", () => void poll());
let resizing = false;
window.addEventListener("resize", () => {
  // The menus' widths follow the page's fonts and width: measure again once a frame at most.
  if (resizing) return;
  resizing = true;
  window.requestAnimationFrame(() => {
    resizing = false;
    resizeMenus(app);
    placeCardMenus(app, band());
  });
});
let scrolling = false;
window.addEventListener(
  "scroll",
  () => {
    // An open card menu turns up or down as its ☰ nears the window's bottom: once a frame at most.
    if (scrolling) return;
    scrolling = true;
    window.requestAnimationFrame(() => {
      scrolling = false;
      placeCardMenus(app, band());
    });
  },
  { passive: true },
);
window.setInterval(() => void poll(), POLL_MS);
window.setInterval(() => {
  // A card put off comes back by the page's clock; the board sends nothing then.
  if (document.hidden || page.view === null) return;
  if (snoozeEnded(page.view, renderedAt, Date.now())) render();
}, POLL_MS);
window.setInterval(() => {
  // 用量 and 機器 write their times relative to now, and a machine's reading
  // turns 問不到 by the page's clock; nothing the board sends changes them.
  const view = page.view;
  if (document.hidden || currentTopic() !== null || view === null) return;
  if (view.metrics.length === 0 && view.machines.machines.length === 0) return;
  render();
}, USAGE_REDRAW_MS);
window.setInterval(() => control.expirePending(), 1000);
render();
void poll();
