import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { h, reuse, startRender } from "./dom.js";
import type { Child } from "./dom.js";
import { FakeElement, stubDocument } from "./fake-dom.test-helper.js";
import { redraw } from "./redraw.js";

function root(): FakeElement {
  const element = new FakeElement("div");
  element.isDocument = true;
  return element;
}

function draw(target: FakeElement, children: Child): void {
  startRender();
  redraw(target as unknown as Element, children);
}

const active = (): unknown => (document as unknown as { activeElement: unknown }).activeElement;
const card = (key: string, box = "input"): Child =>
  h("div", { "data-key": key }, h(box, { type: "text", "data-key": `box:${key}` }));
const find = (target: FakeElement, key: string): FakeElement | null =>
  target.querySelector(`[data-key="${key}"]`);

describe("a redraw that keeps what the captain is doing", () => {
  beforeEach(() => {
    stubDocument();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("leaves the box being typed in focused, its selection untouched, when a card comes in above", () => {
    const page = root();
    draw(page, [card("a"), card("b")]);
    const box = find(page, "box:b") as FakeElement;
    box.focus();
    box.setSelectionRange(3, 6);
    const select = vi.spyOn(box, "setSelectionRange");
    draw(page, [card("new"), card("a"), card("b")]);
    expect(find(page, "box:b")).toBe(box);
    expect(active()).toBe(box);
    expect(select).not.toHaveBeenCalled();
    expect([box.selectionStart, box.selectionEnd]).toEqual([3, 6]);
  });

  it("gives the focus and selection to the box that took the focused one's place", () => {
    const page = root();
    draw(page, [card("a")]);
    const box = find(page, "box:a") as FakeElement;
    box.focus();
    box.setSelectionRange(2, 4);
    draw(page, [card("a", "textarea")]);
    const next = find(page, "box:a") as FakeElement;
    expect(next).not.toBe(box);
    expect(active()).toBe(next);
    expect([next.selectionStart, next.selectionEnd]).toEqual([2, 4]);
  });

  it("hands a selection at the very start to the box that took the focused one's place", () => {
    const page = root();
    draw(page, [card("a")]);
    const box = find(page, "box:a") as FakeElement;
    box.focus();
    box.setSelectionRange(0, 0);
    draw(page, [card("a", "textarea")]);
    const next = find(page, "box:a") as FakeElement;
    expect([next.selectionStart, next.selectionEnd]).toEqual([0, 0]);
  });

  it("puts the focus back on the box being typed in when its card moves", () => {
    const page = root();
    draw(page, [card("a"), card("b")]);
    // Moving b up takes it off the page for a moment, and with it the focus.
    const box = find(page, "box:b") as FakeElement;
    box.focus();
    draw(page, [card("b"), card("a")]);
    expect(find(page, "box:b")).toBe(box);
    expect(active()).toBe(box);
  });

  it("lets the focus go when the box being typed in leaves the page, and a fold that is gone stays gone", () => {
    const page = root();
    draw(page, [card("a"), h("details", { "data-key": "fold" }, h("summary", {}, "s"))]);
    page.querySelector("details")?.setAttribute("open", "");
    const box = find(page, "box:a") as FakeElement;
    box.focus();
    box.setSelectionRange(1, 2);
    draw(page, [card("b")]);
    expect(active()).toBeNull();
    expect(page.querySelector("details")).toBeNull();
  });

  it("takes the focus off a patched button, which may now stand for another card's", () => {
    const page = root();
    draw(page, [h("button", {}, "a")]);
    const button = page.childNodes[0] as FakeElement;
    button.focus();
    draw(page, [h("button", {}, "b")]);
    expect(page.childNodes[0]).toBe(button);
    expect(active()).toBeNull();
  });

  it("keeps the focus on a kept menu", () => {
    const page = root();
    const menu = (): Child =>
      reuse(
        "menu",
        "topics",
        () => h("select", {}, h("option", {}, "歸到…")),
        () => undefined,
      );
    draw(page, [h("p", {}, "x"), menu()]);
    const kept = page.querySelector("select") as FakeElement;
    kept.focus();
    draw(page, [h("p", {}, "y"), menu()]);
    expect(page.querySelector("select")).toBe(kept);
    expect(active()).toBe(kept);
  });

  it("opens again a fold with a key that went in anew", () => {
    const page = root();
    draw(page, [h("section", {}, h("details", { "data-key": "older" }, h("summary", {}, "更早")))]);
    page.querySelector("details")?.setAttribute("open", "");
    draw(page, [h("div", {}, h("details", { "data-key": "older" }, h("summary", {}, "更早")))]);
    expect(page.querySelector("details")?.hasAttribute("open")).toBe(true);
  });

  describe("a fold that starts open", () => {
    const fold = (key = "group"): Child =>
      h("details", { "data-key": key, open: true }, h("summary", {}, "在跑"));
    const isOpen = (page: FakeElement): boolean | undefined =>
      page.querySelector("details")?.hasAttribute("open");

    it("stays closed once the captain closed it, however often the page redraws", () => {
      const page = root();
      draw(page, [fold()]);
      expect(isOpen(page)).toBe(true);
      page.querySelector("details")?.removeAttribute("open");
      draw(page, [fold()]);
      draw(page, [fold()]);
      expect(isOpen(page)).toBe(false);
      page.querySelector("details")?.setAttribute("open", "");
      draw(page, [fold()]);
      expect(isOpen(page)).toBe(true);
    });

    it("stays closed when it goes in anew, and another fold in its place starts open", () => {
      const page = root();
      draw(page, [h("section", {}, fold())]);
      page.querySelector("details")?.removeAttribute("open");
      draw(page, [h("div", {}, fold())]);
      expect(isOpen(page)).toBe(false);
      draw(page, [h("div", {}, fold("other"))]);
      expect(isOpen(page)).toBe(true);
    });
  });

  it("leaves alone a focus outside the part it redraws, even on a box with the same key", () => {
    const shown = root();
    const hidden = root();
    draw(shown, [card("a")]);
    draw(hidden, [card("a")]);
    const box = find(shown, "box:a") as FakeElement;
    box.focus();
    draw(hidden, [card("b"), card("a", "textarea")]);
    expect(active()).toBe(box);
  });
});
