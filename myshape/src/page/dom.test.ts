import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { h, hold, morph, reuse, startRender } from "./dom.js";
import type { Child } from "./dom.js";
import { FakeElement, outline, stubDocument, textOf } from "./fake-dom.test-helper.js";
import type { FakeNode } from "./fake-dom.test-helper.js";

/** A connected page root holding `children`, as the board's #app does after a render. */
function page(children: Child): FakeElement {
  const root = new FakeElement("div");
  root.isDocument = true;
  morph(root as unknown as Element, children);
  return root;
}

function shape(root: FakeElement): string[] {
  return root.childNodes.flatMap((child) => outline(child));
}

const fake = (node: FakeNode | undefined): FakeElement => node as FakeElement;

describe("a render that patches the page in place", () => {
  beforeEach(() => {
    stubDocument();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("shows exactly what the new render built", () => {
    const root = page([
      h("p", { class: "a" }, "one"),
      h("ul", {}, h("li", {}, "x"), h("li", {}, "y")),
    ]);
    morph(root as unknown as Element, [
      h("p", { class: "b", "data-n": "2" }, "two"),
      h("ul", {}, h("li", {}, "x")),
      h("section", {}, "new"),
    ]);
    expect(shape(root)).toEqual(['p.b "two"', "ul", '  li "x"', 'section "new"']);
    expect(fake(root.childNodes[0]).getAttribute("data-n")).toBe("2");
  });

  it("keeps a text node as text, and swaps text and an element that trade places", () => {
    const root = page(["x", h("p", {}, "a")]);
    const text = root.childNodes[0];
    const p = root.childNodes[1];
    morph(root as unknown as Element, ["y", h("p", {}, "b")]);
    expect(root.childNodes[0]).toBe(text);
    expect(root.childNodes[1]).toBe(p);
    morph(root as unknown as Element, [h("p", {}, "c"), "z"]);
    expect(root.childNodes[0]).not.toBe(text);
    expect(shape(root)).toEqual(['p "c"']);
    expect(textOf(root as unknown as FakeNode)).toBe("cz");
  });

  it("skips empty children and props, and shows 0 and an empty string as given", () => {
    const root = page([
      null,
      undefined,
      false,
      0,
      "",
      h("p", { a: null, b: undefined, c: false, d: 0, e: true }, null, false, 0),
    ]);
    expect(textOf(root as unknown as FakeNode)).toBe("00");
    const p = fake(root.childNodes.at(-1));
    expect(p.getAttributeNames()).toEqual(["d", "e"]);
    expect([p.getAttribute("d"), p.getAttribute("e")]).toEqual(["0", ""]);
    morph(root as unknown as Element, [false, "x", null]);
    expect(shape(root)).toEqual([]);
    expect(textOf(root as unknown as FakeNode)).toBe("x");
  });

  it("keeps the page's own nodes where the same kind of element stands, and drops what is gone", () => {
    const root = page([h("div", { class: "card" }, h("b", {}, "t1"), "text"), h("p", {}, "tail")]);
    const card = root.childNodes[0]!;
    const bold = card.childNodes[0]!;
    morph(root as unknown as Element, [h("div", { class: "card" }, h("b", {}, "t2"), "text")]);
    expect(root.childNodes[0]).toBe(card);
    expect(card.childNodes[0]).toBe(bold);
    expect(textOf(root as unknown as FakeNode)).toBe("t2text");
    expect(root.childNodes).toHaveLength(1);
  });

  it("removes an attribute the new render no longer sets, and a class the page added itself", () => {
    const root = page([h("div", { class: "card", draggable: "true" })]);
    fake(root.childNodes[0]).className = "card dragging";
    morph(root as unknown as Element, [h("div", { class: "card" })]);
    const card = fake(root.childNodes[0]);
    expect(card.getAttribute("draggable")).toBeNull();
    expect(card.className).toBe("card");
  });

  it("runs the newest render's handler on a kept element, never the old one", () => {
    const first = vi.fn();
    const second = vi.fn();
    const root = page([h("button", { onclick: first }, "go")]);
    morph(root as unknown as Element, [h("button", { onclick: second }, "go")]);
    fake(root.childNodes[0]).click();
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledOnce();
  });

  it("stops a kept element's handler once the new render gives it none", () => {
    const first = vi.fn();
    const root = page([h("button", { onclick: first }, "go")]);
    morph(root as unknown as Element, [h("button", {}, "go")]);
    fake(root.childNodes[0]).click();
    expect(first).not.toHaveBeenCalled();
  });

  it("puts new form controls in place of the old ones, so their values come from the render", () => {
    const root = page([
      h("input", { type: "text", "data-key": "d" }),
      h("select", {}, h("option", {}, "a")),
    ]);
    const [input, select] = root.childNodes;
    morph(root as unknown as Element, [
      h("input", { type: "text", "data-key": "d" }),
      h("select", {}, h("option", {}, "a")),
    ]);
    expect(root.childNodes[0]).not.toBe(input);
    expect(root.childNodes[1]).not.toBe(select);
  });

  it("keeps a fold with a key open or closed as the captain left it, and closes one without a key", () => {
    const root = page([
      h("details", { "data-key": "k" }, h("summary", {}, "s")),
      h("details", {}, h("summary", {}, "t")),
    ]);
    fake(root.childNodes[0]).setAttribute("open", "");
    fake(root.childNodes[1]).setAttribute("open", "");
    morph(root as unknown as Element, [
      h("details", { "data-key": "k" }, h("summary", {}, "s")),
      h("details", {}, h("summary", {}, "t")),
    ]);
    expect(fake(root.childNodes[0]).hasAttribute("open")).toBe(true);
    expect(fake(root.childNodes[1]).hasAttribute("open")).toBe(false);
  });

  it("builds a fresh element where the key changed, so an open fold never carries over to another", () => {
    const root = page([h("details", { "data-key": "k1" }, h("summary", {}, "s"))]);
    const fold = root.childNodes[0];
    fake(fold).setAttribute("open", "");
    morph(root as unknown as Element, [h("details", { "data-key": "k2" }, h("summary", {}, "s"))]);
    expect(root.childNodes[0]).not.toBe(fold);
    expect(fake(root.childNodes[0]).hasAttribute("open")).toBe(false);
  });

  it("leaves an element kept between renders where it stands, without taking it out of the page", () => {
    const key = "menu-stays";
    const build = (): HTMLElement => h("select", {}, h("option", {}, "a"));
    startRender();
    const root = page([h("div", { class: "row" }, h("b", {}, "t"), reuse(key, "same", build))]);
    const row = root.childNodes[0]!;
    const menu = row.childNodes[1]!;
    const removalsBefore = row.removals;
    startRender();
    morph(root as unknown as Element, [
      h("div", { class: "row" }, h("b", {}, "t"), reuse(key, "same", build)),
    ]);
    expect(row.childNodes[1]).toBe(menu);
    expect(row.removals).toBe(removalsBefore);
    expect(shape(root)).toEqual(["div.row", '  b "t"', "  select", '    option "a"']);
  });

  it("moves an element kept between renders to where the new render places it", () => {
    const key = "menu-moves";
    const build = (): HTMLElement => h("select", {}, h("option", {}, "a"));
    startRender();
    const root = page([
      h("div", { class: "one" }, reuse(key, "same", build)),
      h("div", { class: "two" }),
    ]);
    const menu = root.childNodes[0]!.childNodes[0]!;
    startRender();
    morph(root as unknown as Element, [
      h("div", { class: "one" }),
      h("div", { class: "two" }, reuse(key, "same", build)),
    ]);
    expect(root.childNodes[0]!.childNodes).toHaveLength(0);
    expect(root.childNodes[1]!.childNodes[0]).toBe(menu);
  });

  it("puts a kept element in place inside a part of the page that is new as a whole", () => {
    const build = (): HTMLElement => h("select", {}, h("option", {}, "a"));
    startRender();
    const root = page([h("p", {}, "x"), reuse("menu-new-part", "same", build)]);
    const menu = root.childNodes[1];
    startRender();
    morph(root as unknown as Element, [
      h("p", {}, "x"),
      h("section", {}, h("div", {}, reuse("menu-new-part", "same", build))),
    ]);
    expect(shape(root)).toEqual(['p "x"', "section", "  div", "    select", '      option "a"']);
    expect(root.childNodes[1]!.childNodes[0]!.childNodes[0]).toBe(menu);
  });
});

describe("an element whose children stay as the page has them", () => {
  beforeEach(() => {
    stubDocument();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const box = (n: string): HTMLElement => h("div", { class: "pane", "data-n": n });

  it("changes only the page element's own attributes when patched onto it", () => {
    const root = page([h("div", { class: "pane", "data-n": "1" }, h("p", {}, "old"))]);
    const kept = root.childNodes[0];
    const inner = fake(kept).childNodes[0];
    const fill = vi.fn(() => h("p", {}, "new"));
    morph(root as unknown as Element, [hold(box("2"), fill)]);
    expect(root.childNodes[0]).toBe(kept);
    expect(fake(kept).getAttribute("data-n")).toBe("2");
    expect(fake(kept).childNodes[0]).toBe(inner);
    expect(shape(root)).toEqual(["div.pane", '  p "old"']);
    expect(fill).not.toHaveBeenCalled();
  });

  it("builds its children when it goes in new: first, in place of another kind, or inside a new part", () => {
    const root = page([hold(box("1"), () => h("p", {}, "a"))]);
    expect(shape(root)).toEqual(["div.pane", '  p "a"']);
    morph(root as unknown as Element, [h("section", {}, "x")]);
    morph(root as unknown as Element, [hold(box("2"), () => h("p", {}, "b"))]);
    expect(shape(root)).toEqual(["div.pane", '  p "b"']);
    morph(root as unknown as Element, [
      h(
        "main",
        {},
        hold(box("3"), () => h("p", {}, "c")),
      ),
    ]);
    expect(shape(root)).toEqual(["main", "  div.pane", '    p "c"']);
  });

  it("builds its children in a part that is not on the page yet", () => {
    const part = new FakeElement("div");
    morph(part as unknown as Element, [hold(box("1"), () => h("p", {}, "a"))]);
    expect(shape(part)).toEqual(["div.pane", '  p "a"']);
  });

  it("is built once by a later render that patches it in full", () => {
    const root = page([hold(box("1"), () => h("p", {}, "a"))]);
    morph(root as unknown as Element, [hold(box("1"), () => h("p", {}, "ignored"))]);
    morph(root as unknown as Element, [
      h("div", { class: "pane", "data-n": "1" }, h("p", {}, "b")),
    ]);
    expect(shape(root)).toEqual(["div.pane", '  p "b"']);
  });
});
