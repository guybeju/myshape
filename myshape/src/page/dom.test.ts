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

  it("gives a kept element the new render's width, and takes it away when there is none", () => {
    const wide = (width: string): HTMLElement => {
      const element = h("div", { class: "part" });
      element.style.width = width;
      return element;
    };
    const root = page([wide("50%"), wide("25%")]);
    const [changed, same] = root.childNodes.map(fake);
    morph(root as unknown as Element, [wide("80%"), wide("25%")]);
    expect(root.childNodes[0]).toBe(changed);
    expect([changed?.style.width, same?.style.width]).toEqual(["80%", "25%"]);
    morph(root as unknown as Element, [h("div", { class: "part" }), wide("25%")]);
    expect([changed?.style.width, same?.style.width]).toEqual(["", "25%"]);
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

  it("puts new form controls without a key in place of the old ones, so their values come from the render", () => {
    const root = page([
      h("input", { type: "text" }),
      h("select", { "data-key": "s" }, h("option", {}, "a")),
      h("input", { type: "checkbox", "data-key": "c" }),
    ]);
    const [input, select, box] = root.childNodes;
    morph(root as unknown as Element, [
      h("input", { type: "text" }),
      h("select", { "data-key": "s" }, h("option", {}, "a")),
      h("input", { type: "checkbox", "data-key": "c" }),
    ]);
    expect(root.childNodes[0]).not.toBe(input);
    expect(root.childNodes[1]).not.toBe(select);
    expect(root.childNodes[2]).not.toBe(box);
  });

  describe("elements with a key in a list", () => {
    const card = (key: string): HTMLElement =>
      h(
        "div",
        { class: "card", "data-key": key },
        h("b", {}, key),
        h("input", { type: "text", "data-key": `box:${key}` }),
      );
    const keys = (root: FakeElement): (string | null)[] =>
      root.childNodes.map((child) => (child as FakeElement).getAttribute("data-key"));

    it("keep their elements, and the boxes in them, when an element comes before them", () => {
      const root = page([card("a"), card("b")]);
      const [a, b] = root.childNodes;
      const boxes = [a, b].map((element) => (element as FakeElement).childNodes[1]);
      morph(root as unknown as Element, [card("new"), card("a"), card("b")]);
      expect(keys(root)).toEqual(["new", "a", "b"]);
      expect(root.childNodes[1]).toBe(a);
      expect(root.childNodes[2]).toBe(b);
      expect([1, 2].map((index) => (root.childNodes[index] as FakeElement).childNodes[1])).toEqual(
        boxes,
      );
    });

    it("keep their elements in place, never taken off the page, when one before them goes", () => {
      const root = page([card("a"), card("b"), card("c")]);
      const [, b, c] = root.childNodes as unknown as FakeElement[];
      const moved: unknown[] = [];
      const insert = root.insertBefore.bind(root);
      root.insertBefore = ((node: FakeNode, before: FakeNode | null) => {
        moved.push(node);
        return insert(node, before);
      }) as typeof root.insertBefore;
      morph(root as unknown as Element, [card("b"), card("c")]);
      expect(keys(root)).toEqual(["b", "c"]);
      expect(root.childNodes[0]).toBe(b);
      expect(root.childNodes[1]).toBe(c);
      expect(moved).not.toContain(b);
      expect(moved).not.toContain(c);
    });

    it("follow a new order, each still the same element", () => {
      const root = page([card("a"), card("b"), card("c")]);
      const [a, b, c] = root.childNodes;
      morph(root as unknown as Element, [card("c"), card("a"), card("b")]);
      expect(keys(root)).toEqual(["c", "a", "b"]);
      expect(root.childNodes).toEqual([c, a, b]);
    });
  });

  it("keeps a text box with a key as the same element, taking the render's value while it has no focus", () => {
    const root = page([
      h("textarea", { "data-key": "d", value: "old" }),
      h("input", { "data-key": "e" }),
    ]);
    const [box, line] = root.childNodes as unknown as FakeElement[];
    morph(root as unknown as Element, [
      h("textarea", { "data-key": "d", value: "new", class: "wide" }),
      h("input", { "data-key": "f" }),
    ]);
    expect(root.childNodes[0]).toBe(box);
    expect((box as unknown as { value: string }).value).toBe("new");
    expect(box?.className).toBe("wide");
    expect(root.childNodes[1]).not.toBe(line);
  });

  it("never writes the value of the text box the captain is typing in, so a redraw cannot break typing", () => {
    const root = page([h("textarea", { "data-key": "d", value: "draft" })]);
    const box = root.childNodes[0] as unknown as { value: string };
    box.value = "draft and more";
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
    morph(root as unknown as Element, [h("textarea", { "data-key": "d", value: "draft" })]);
    expect(root.childNodes[0]).toBe(box);
    expect(writes).toBe(0);
    expect(box.value).toBe("draft and more");
  });

  it("writes the focused box when the page itself changed its value, as a message sent with Enter empties it", () => {
    const sentence = "請先做 A";
    const root = page([h("input", { type: "text", "data-key": "d", value: sentence })]);
    const box = root.childNodes[0] as unknown as { value: string };
    vi.stubGlobal("document", { ...document, activeElement: box });
    morph(root as unknown as Element, [
      h("input", { type: "text", "data-key": "d", value: sentence }),
    ]);
    morph(root as unknown as Element, [h("input", { type: "text", "data-key": "d", value: "" })]);
    expect(root.childNodes[0]).toBe(box);
    expect(box.value).toBe("");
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

  it("keeps a fold with a key closed when the captain closed it and the render opens it", () => {
    const fold = (): HTMLElement => h("details", { "data-key": "k", open: true });
    const root = page(fold());
    fake(root.childNodes[0]).removeAttribute("open");
    morph(root as unknown as Element, fold());
    expect(fake(root.childNodes[0]).hasAttribute("open")).toBe(false);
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
