// A tiny element builder. The page never assigns HTML strings, so text from
// agents and topics is always inserted as text.
//
// A render builds the whole page with h() and morph() patches the page's live
// nodes to match it, so an unchanged part of the page is never taken out and
// put back: that, not building, is what costs a browser time on a big page.

export type Child = Node | string | number | null | undefined | false | Child[];
type Listener = (event: Event) => void;
export type Props = Record<string, string | number | boolean | Listener | null | undefined>;

/** Each element's current handler per event type; its one registered listener calls it. */
const handlers = new WeakMap<Node, Map<string, Listener>>();
/** The event types each element already has its one listener for. */
const listening = new WeakMap<Node, Set<string>>();

/** Makes `type` events on `element` reach whatever handler it holds for them at the time. */
function listenFor(element: Node, type: string): void {
  let types = listening.get(element);
  if (types === undefined) {
    types = new Set();
    listening.set(element, types);
  }
  if (types.has(type)) return;
  types.add(type);
  element.addEventListener(type, (event) => handlers.get(element)?.get(type)?.(event));
}

function append(parent: Node, child: Child): void {
  if (child === null || child === undefined || child === false) return;
  if (Array.isArray(child)) child.forEach((entry) => append(parent, entry));
  else parent.appendChild(child instanceof Node ? child : document.createTextNode(String(child)));
}

function applyProp(
  element: HTMLElement,
  name: string,
  value: string | number | true | Listener,
): void {
  if (typeof value === "function") {
    const type = name.slice(2);
    let own = handlers.get(element);
    if (own === undefined) {
      own = new Map();
      handlers.set(element, own);
    }
    own.set(type, value);
    listenFor(element, type);
  } else if (name === "class") element.className = String(value);
  else if (name === "value") (element as HTMLInputElement).value = String(value);
  else element.setAttribute(name, value === true ? "" : String(value));
}

/** Creates an element. `on*` props are listeners, `class` is the class name, the rest are attributes. */
export function h(tag: string, props: Props = {}, ...children: Child[]): HTMLElement {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (value !== null && value !== undefined && value !== false) applyProp(element, name, value);
  }
  append(element, children);
  return element;
}

export function replaceChildren(parent: Element, ...children: Child[]): void {
  parent.textContent = "";
  append(parent, children);
}

/** An element kept from one render to the next: what it was built from, and the last render that placed it. */
interface KeptElement {
  inputs: string;
  element: HTMLElement;
  render: number;
}

const keptElements = new Map<string, KeptElement>();
/** Every element reuse() handed out, so morph() never patches one into something else. */
const keptSet = new WeakSet<Node>();
/** The stand-ins a render places for kept elements that are on the page already. */
const standIns = new WeakMap<Node, HTMLElement>();
/** The stand-ins handed out since the last morph(). */
let openStandIns: Node[] = [];
let renderCount = 0;

/** Starts a page render: forgets the kept elements the last render did not place. */
export function startRender(): void {
  for (const [key, entry] of keptElements) {
    if (entry.render < renderCount) keptElements.delete(key);
  }
  renderCount += 1;
}

/**
 * What to place for the element `build` makes for `key`: the last render's
 * element again when it was built from the same `inputs`, since some elements,
 * such as a <select> with many options, cost far more to build and lay out
 * than to keep. `refresh` brings the element up to this render either way. An
 * element still on the page is placed through a stand-in, so building the new
 * render does not take it out of the page; morph() puts the element where the
 * stand-in is. A key placed a second time in one render gets an element of
 * its own.
 */
export function reuse(
  key: string,
  inputs: string,
  build: () => HTMLElement,
  refresh: (element: HTMLElement) => void = () => undefined,
): Child {
  const entry = keptElements.get(key);
  let element: HTMLElement;
  if (entry?.render === renderCount) {
    element = build();
  } else if (entry?.inputs === inputs) {
    entry.render = renderCount;
    element = entry.element;
  } else {
    element = build();
    keptElements.set(key, { inputs, element, render: renderCount });
    keptSet.add(element);
  }
  refresh(element);
  if (!element.isConnected) return element;
  const standIn = document.createComment("");
  standIns.set(standIn, element);
  openStandIns.push(standIn);
  return standIn;
}

const FORM_CONTROLS = new Set(["input", "select", "textarea"]);
const ELEMENT_NODE = 1;
const TEXT_NODE = 3;

function isElement(node: Node): node is Element {
  return node.nodeType === ELEMENT_NODE;
}

/**
 * Whether `old` can become `next` by patching. Form controls never are: their
 * value lives in the element, so a new one carries the render's value, as a
 * whole new page did. Elements with different keys never are either, so state
 * the page keeps on one (an open fold) never passes to another.
 */
function patchable(old: Node, next: Node): boolean {
  if (old.nodeType === TEXT_NODE) return next.nodeType === TEXT_NODE;
  if (!isElement(old) || !isElement(next)) return false;
  const tag = old.tagName.toLowerCase();
  return (
    tag === next.tagName.toLowerCase() &&
    !FORM_CONTROLS.has(tag) &&
    !keptSet.has(old) &&
    old.getAttribute("data-key") === next.getAttribute("data-key")
  );
}

/** An open keyed fold stays as the captain left it; render() reopens the ones a new element replaced. */
function keepsOwn(element: Element, name: string): boolean {
  return (
    name === "open" &&
    element.tagName.toLowerCase() === "details" &&
    element.hasAttribute("data-key")
  );
}

function patchElement(old: Element, next: Element): void {
  for (const name of next.getAttributeNames()) {
    const value = next.getAttribute(name) ?? "";
    if (old.getAttribute(name) !== value) old.setAttribute(name, value);
  }
  for (const name of old.getAttributeNames()) {
    if (!next.hasAttribute(name) && !keepsOwn(old, name)) old.removeAttribute(name);
  }
  const own = handlers.get(next) ?? new Map<string, Listener>();
  handlers.set(old, own);
  for (const type of own.keys()) listenFor(old, type);
  morphNodes(old, [...next.childNodes]);
}

function patch(old: Node, next: Node): void {
  if (old.nodeType === TEXT_NODE) {
    const text = old as Text;
    const data = (next as Text).data;
    if (text.data !== data) text.data = data;
    return;
  }
  patchElement(old as Element, next as Element);
}

/** Puts `node` (or the kept element it stands in for) at `index` of `parent`, patching what is there when it can. */
function place(parent: Node, node: Node, index: number): void {
  const placed = standIns.get(node) ?? node;
  const old = parent.childNodes[index] ?? null;
  if (old === placed) return;
  if (old === null || placed !== node) parent.insertBefore(placed, old);
  else if (patchable(old, node)) patch(old, node);
  else parent.replaceChild(node, old);
}

/** Makes `parent`'s children exactly `nodes`, patching each child in place where it can. */
function morphNodes(parent: Node, nodes: Node[]): void {
  nodes.forEach((node, index) => place(parent, node, index));
  let last = parent.lastChild;
  while (parent.childNodes.length > nodes.length && last !== null) {
    parent.removeChild(last);
    last = parent.lastChild;
  }
}

/** The nodes `child` stands for, in order, with text as text nodes. */
function nodesOf(child: Child): Node[] {
  if (child === null || child === undefined || child === false) return [];
  if (Array.isArray(child)) return child.flatMap(nodesOf);
  return [child instanceof Node ? child : document.createTextNode(String(child))];
}

/** Makes `parent` show `children`, keeping every node of the page that can stay. */
export function morph(parent: Element, children: Child): void {
  morphNodes(parent, nodesOf(children));
  // A stand-in inside a part that went in whole is on the page now: put its element there.
  for (const standIn of openStandIns) {
    const element = standIns.get(standIn);
    if (standIn.isConnected && element !== undefined)
      standIn.parentNode?.replaceChild(element, standIn);
  }
  openStandIns = [];
}
