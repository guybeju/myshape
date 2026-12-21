// A tiny element builder. The page never assigns HTML strings, so text from
// agents and topics is always inserted as text.
//
// A render builds the whole page with h() and morph() patches the page's live
// nodes to match it, so an unchanged part of the page is never taken out and
// put back: that, not building, is what costs a browser time on a big page.
/** Each element's current handler per event type; its one registered listener calls it. */
const handlers = new WeakMap();
/** The value each text box was last given by a render: the page's, not what the captain typed. */
const renderedValues = new WeakMap();
/** The event types each element already has its one listener for. */
const listening = new WeakMap();
/** Makes `type` events on `element` reach whatever handler it holds for them at the time. */
function listenFor(element, type) {
    let types = listening.get(element);
    if (types === undefined) {
        types = new Set();
        listening.set(element, types);
    }
    if (types.has(type))
        return;
    types.add(type);
    element.addEventListener(type, (event) => handlers.get(element)?.get(type)?.(event));
}
function append(parent, child) {
    if (child === null || child === undefined || child === false)
        return;
    if (Array.isArray(child))
        child.forEach((entry) => append(parent, entry));
    else
        parent.appendChild(child instanceof Node ? child : document.createTextNode(String(child)));
}
function applyProp(element, name, value) {
    if (typeof value === "function") {
        const type = name.slice(2);
        let own = handlers.get(element);
        if (own === undefined) {
            own = new Map();
            handlers.set(element, own);
        }
        own.set(type, value);
        listenFor(element, type);
    }
    else if (name === "class")
        element.className = String(value);
    else if (name === "value") {
        element.value = String(value);
        renderedValues.set(element, String(value));
    }
    else
        element.setAttribute(name, value === true ? "" : String(value));
}
/** Creates an element. `on*` props are listeners, `class` is the class name, the rest are attributes. */
export function h(tag, props = {}, ...children) {
    const element = document.createElement(tag);
    for (const [name, value] of Object.entries(props)) {
        if (value !== null && value !== undefined && value !== false)
            applyProp(element, name, value);
    }
    append(element, children);
    return element;
}
export function replaceChildren(parent, ...children) {
    parent.textContent = "";
    append(parent, children);
}
const keptElements = new Map();
/** Every element reuse() handed out, so morph() never patches one into something else. */
const keptSet = new WeakSet();
/** The stand-ins a render places for kept elements that are on the page already. */
const standIns = new WeakMap();
/** The stand-ins handed out since the last morph(). */
let openStandIns = [];
let renderCount = 0;
/** Starts a page render: forgets the kept elements the last render did not place. */
export function startRender() {
    for (const [key, entry] of keptElements) {
        if (entry.render < renderCount)
            keptElements.delete(key);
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
export function reuse(key, inputs, build, refresh = () => undefined) {
    const entry = keptElements.get(key);
    let element;
    if (entry?.render === renderCount) {
        element = build();
    }
    else if (entry?.inputs === inputs) {
        entry.render = renderCount;
        element = entry.element;
    }
    else {
        element = build();
        keptElements.set(key, { inputs, element, render: renderCount });
        keptSet.add(element);
    }
    refresh(element);
    if (!element.isConnected)
        return element;
    const standIn = document.createComment("");
    standIns.set(standIn, element);
    openStandIns.push(standIn);
    return standIn;
}
/** Elements whose children a patch leaves as they are (hold), with what builds their children when they go in new. */
const held = new WeakMap();
/** The held elements handed out since the last morph(). */
let openHeld = [];
/**
 * `element` with its children left to the page: patched onto the page's
 * element in its place, only the element's own attributes and handlers
 * change and its children stay as they are; put in new, `fill` builds its
 * children then.
 */
export function hold(element, fill) {
    held.set(element, fill);
    openHeld.push(element);
    return element;
}
const FORM_CONTROLS = new Set(["input", "select", "textarea"]);
/** The input types a captain types text in; a checkbox or a radio button keeps its state in `checked`. */
const TEXT_TYPES = new Set(["", "text", "search", "number", "url", "email"]);
const ELEMENT_NODE = 1;
const TEXT_NODE = 3;
/** Whether `element` is one reuse() keeps from render to render: it stands for the same thing. */
export function isKept(element) {
    return keptSet.has(element);
}
function isElement(node) {
    return node.nodeType === ELEMENT_NODE;
}
/** Whether `element` is a box the captain types text in. */
function isTextBox(element) {
    const tag = element.tagName.toLowerCase();
    if (tag === "textarea")
        return true;
    return tag === "input" && TEXT_TYPES.has((element.getAttribute("type") ?? "").toLowerCase());
}
/** Whether `element` is a form control that a redraw must put in anew. */
function freshEachRender(element, tag) {
    return FORM_CONTROLS.has(tag) && !(isTextBox(element) && element.hasAttribute("data-key"));
}
/**
 * Whether `old` can become `next` by patching. Form controls are not, as
 * their value lives in the element: a new one carries the render's value, as a
 * whole new page did. A text box with a key is the exception: it stays, so a
 * redraw never takes the box the captain types in (patchElement gives it the
 * render's value when it has no focus). Elements with different keys never
 * are, so state the page keeps on one (an open fold) never passes to another.
 */
function patchable(old, next) {
    if (old.nodeType === TEXT_NODE)
        return next.nodeType === TEXT_NODE;
    if (!isElement(old) || !isElement(next))
        return false;
    const tag = old.tagName.toLowerCase();
    return (tag === next.tagName.toLowerCase() &&
        !freshEachRender(old, tag) &&
        !keptSet.has(old) &&
        old.getAttribute("data-key") === next.getAttribute("data-key"));
}
/**
 * Gives a kept text box the render's value. The box the captain is typing in
 * keeps its own unless the page changed its value since the last render (a
 * message sent with Enter empties its box): its draft follows the typing, so
 * only the page's own change moves the render's value away from the box's.
 */
function syncValue(old, next) {
    if (!isTextBox(old))
        return;
    const box = old;
    const value = next.value;
    const given = renderedValues.get(old);
    renderedValues.set(old, value);
    if (box.value === value)
        return;
    if (old === document.activeElement && given === value)
        return;
    box.value = value;
}
/**
 * A keyed fold stays open or closed as the captain left it, however it was
 * rendered; redraw() does the same for the ones a new element replaced.
 */
function keepsOwn(element, name) {
    return (name === "open" &&
        element.tagName.toLowerCase() === "details" &&
        element.hasAttribute("data-key"));
}
/**
 * Gives `old` the attribute `name` of `next`. The page's policy blocks setting
 * a `style` attribute, so the width, the one style a render sets, goes over
 * through the element's own style.
 */
function syncAttribute(old, next, name) {
    const value = next.getAttribute(name) ?? "";
    if (old.getAttribute(name) === value || keepsOwn(old, name))
        return;
    if (name === "style")
        old.style.width = next.style.width;
    else
        old.setAttribute(name, value);
}
/** Gives `old` the attributes of `next`, keeping those the page owns (keepsOwn). */
function syncAttributes(old, next) {
    for (const name of next.getAttributeNames())
        syncAttribute(old, next, name);
    for (const name of old.getAttributeNames()) {
        if (!next.hasAttribute(name) && !keepsOwn(old, name))
            old.removeAttribute(name);
    }
}
function patchElement(old, next) {
    syncAttributes(old, next);
    const own = handlers.get(next) ?? new Map();
    handlers.set(old, own);
    for (const type of own.keys())
        listenFor(old, type);
    if (!held.has(next))
        morphNodes(old, [...next.childNodes]);
    syncValue(old, next);
}
function patch(old, next) {
    if (old.nodeType === TEXT_NODE) {
        const text = old;
        const data = next.data;
        if (text.data !== data)
            text.data = data;
        return;
    }
    patchElement(old, next);
}
function keyOf(node) {
    return node !== null && isElement(node) ? node.getAttribute("data-key") : null;
}
/** The child of `parent` from `index` on that `node` can patch and has its key, or null. */
function keyedMatch(parent, node, index) {
    const key = keyOf(node);
    if (key === null)
        return null;
    const later = [...parent.childNodes].slice(index);
    return later.find((old) => keyOf(old) === key && patchable(old, node)) ?? null;
}
/**
 * Puts `node` (or the kept element it stands in for) at `index` of `parent`,
 * patching what is there when it can. An element with a key finds its old
 * element further on, so one that comes or goes before it does not cost it
 * its element, nor the box or the menu in it, while the captain uses them.
 */
function place(parent, node, index, wanted) {
    const placed = standIns.get(node) ?? node;
    const old = firstWanted(parent, index, wanted);
    if (old === placed)
        return;
    if (old === null || placed !== node)
        parent.insertBefore(placed, old);
    else if (patchable(old, node))
        patch(old, node);
    else
        placeInstead(parent, node, old, index);
}
/** The child at `index` once the old keyed elements the render dropped are gone, so those after need no move. */
function firstWanted(parent, index, wanted) {
    let old = parent.childNodes[index] ?? null;
    for (let key = keyOf(old); key !== null && !wanted.has(key); key = keyOf(old)) {
        parent.removeChild(old);
        old = parent.childNodes[index] ?? null;
    }
    return old;
}
/** Puts `node` where `old` is, which it cannot patch: its keyed element from further on, or itself. */
function placeInstead(parent, node, old, index) {
    // `old` itself is no match: `node` cannot patch it.
    const match = keyedMatch(parent, node, index);
    if (match !== null) {
        parent.insertBefore(match, old);
        patch(match, node);
    }
    else if (keyOf(old) !== null)
        parent.insertBefore(node, old);
    else
        parent.replaceChild(node, old);
}
/** Makes `parent`'s children exactly `nodes`, patching each child in place where it can. */
function morphNodes(parent, nodes) {
    const wanted = new Set(nodes.map(keyOf).filter((key) => key !== null));
    nodes.forEach((node, index) => place(parent, node, index, wanted));
    let last = parent.lastChild;
    while (parent.childNodes.length > nodes.length && last !== null) {
        parent.removeChild(last);
        last = parent.lastChild;
    }
}
/** The nodes `child` stands for, in order, with text as text nodes. */
function nodesOf(child) {
    if (child === null || child === undefined || child === false)
        return [];
    if (Array.isArray(child))
        return child.flatMap(nodesOf);
    return [child instanceof Node ? child : document.createTextNode(String(child))];
}
/** Makes `parent` show `children`, keeping every node of the page that can stay. */
export function morph(parent, children) {
    morphNodes(parent, nodesOf(children));
    // A held element that went in new has no children yet: build them now.
    for (const element of openHeld) {
        const fill = held.get(element);
        if (fill !== undefined && parent.contains(element))
            append(element, fill());
    }
    openHeld = [];
    // A stand-in inside a part that went in whole is on the page now: put its element there.
    for (const standIn of openStandIns) {
        const element = standIns.get(standIn);
        if (standIn.isConnected && element !== undefined)
            standIn.parentNode?.replaceChild(element, standIn);
    }
    openStandIns = [];
}
