// Just enough of the DOM for dom.ts's h(), so a test can build a part of the
// page and read back what it would show: elements with a class, attributes and
// children, and text.
import { vi } from "vitest";

export class FakeNode {
  readonly childNodes: FakeNode[] = [];
  parentNode: FakeNode | null = null;
  /** Set on the node that stands for the page's document; every node under it is connected. */
  isDocument = false;
  get isConnected(): boolean {
    return this.isDocument || (this.parentNode?.isConnected ?? false);
  }
  contains(other: FakeNode): boolean {
    for (let node: FakeNode | null = other; node !== null; node = node.parentNode) {
      if (node === this) return true;
    }
    return false;
  }
  get lastChild(): FakeNode | null {
    return this.childNodes.at(-1) ?? null;
  }
  /** How many times a node left this one, so a test can tell a kept node was never taken out. */
  removals = 0;
  private detach(child: FakeNode): void {
    const parent = child.parentNode;
    if (parent === null) return;
    // As in a browser, an element that leaves the page takes the focus with it.
    const page = globalThis.document as unknown as { activeElement?: FakeNode | null } | undefined;
    const focused = page?.activeElement ?? null;
    if (focused !== null && child.contains(focused) && page !== undefined)
      page.activeElement = null;
    parent.childNodes.splice(parent.childNodes.indexOf(child), 1);
    parent.removals += 1;
    child.parentNode = null;
  }
  appendChild(child: FakeNode): FakeNode {
    return this.insertBefore(child, null);
  }
  insertBefore(child: FakeNode, before: FakeNode | null): FakeNode {
    this.detach(child);
    const at = before === null ? this.childNodes.length : this.childNodes.indexOf(before);
    this.childNodes.splice(at, 0, child);
    child.parentNode = this;
    return child;
  }
  replaceChild(child: FakeNode, old: FakeNode): FakeNode {
    this.insertBefore(child, old);
    this.detach(old);
    return old;
  }
  removeChild(child: FakeNode): FakeNode {
    this.detach(child);
    return child;
  }
}

export class FakeText extends FakeNode {
  readonly nodeType = 3;
  constructor(public data: string) {
    super();
  }
}

export class FakeComment extends FakeNode {
  readonly nodeType = 8;
}

export class FakeElement extends FakeNode {
  readonly nodeType = 1;
  readonly attributes = new Map<string, string>();
  constructor(readonly tagName: string) {
    super();
  }
  /** The class attribute, as a real element reflects it. */
  get className(): string {
    return this.attributes.get("class") ?? "";
  }
  set className(value: string) {
    this.attributes.set("class", value);
  }
  private width = "";
  /**
   * The inline style as the page's policy leaves it: a width set here is drawn
   * and shows as a `style` attribute, while a `style` attribute that is set
   * changes nothing here. Made on use, so the many elements without one cost nothing.
   */
  get style(): { width: string } {
    const read = (): string => this.width;
    const write = (value: string): void => {
      this.width = value;
      this.attributes.set("style", `width: ${value};`);
    };
    return {
      get width(): string {
        return read();
      },
      set width(value: string) {
        write(value);
      },
    };
  }
  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }
  removeAttribute(name: string): void {
    this.attributes.delete(name);
    if (name === "style") this.width = "";
  }
  toggleAttribute(name: string, force: boolean): void {
    if (force) this.setAttribute(name, "");
    else this.removeAttribute(name);
  }
  getAttributeNames(): string[] {
    return [...this.attributes.keys()];
  }
  readonly listeners = new Map<string, (event: unknown) => void>();
  addEventListener(name: string, listener: (event: unknown) => void): void {
    this.listeners.set(name, listener);
  }
  /** Does what a click on the element does. */
  click(): void {
    this.listeners.get("click")?.({ target: this });
  }
  /** A box's selection, as setSelectionRange left it. */
  selectionStart: number | null = null;
  selectionEnd: number | null = null;
  setSelectionRange(start: number, end: number): void {
    this.selectionStart = start;
    this.selectionEnd = end;
  }
  focus(): void {
    if (this.isConnected)
      (document as unknown as { activeElement: FakeNode | null }).activeElement = this;
  }
  blur(): void {
    const page = document as unknown as { activeElement: FakeNode | null };
    if (page.activeElement === this) page.activeElement = null;
  }
  /** The elements under this one that `selector` matches: a tag and [name] or [name="value"] tests. */
  querySelectorAll(selector: string): FakeElement[] {
    const matches = (element: FakeElement): boolean => selectorMatches(element, selector);
    const under = (node: FakeNode): FakeElement[] =>
      node.childNodes.flatMap((child) =>
        child instanceof FakeElement ? [...(matches(child) ? [child] : []), ...under(child)] : [],
      );
    return under(this);
  }
  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

/** Whether `element` matches a selector of a tag and [name] or [name="value"] tests, values escaped as CSS.escape does. */
function selectorMatches(element: FakeElement, selector: string): boolean {
  const tag = /^[a-z]+/.exec(selector)?.[0];
  if (tag !== undefined && element.tagName !== tag) return false;
  for (const [, name, value] of selector.matchAll(/\[([a-z-]+)(?:="((?:[^"\\]|\\.)*)")?\]/g)) {
    const own = element.getAttribute(name ?? "");
    if (own === null) return false;
    if (value !== undefined && own !== value.replaceAll(/\\(.)/g, "$1")) return false;
  }
  return true;
}

/** Makes h() build fake nodes; undo with vi.unstubAllGlobals(). */
export function stubDocument(): void {
  vi.stubGlobal("Node", FakeNode);
  vi.stubGlobal("CSS", { escape: (value: string) => value.replaceAll(/["\\]/g, "\\$&") });
  vi.stubGlobal("document", {
    createElement: (tag: string) => new FakeElement(tag),
    createTextNode: (data: string) => new FakeText(data),
    createComment: () => new FakeComment(),
    activeElement: null,
  });
}

/** The element tree as lines: `tag.class` with its own text, children indented under it. */
export function outline(node: FakeNode, depth = 0): string[] {
  if (node instanceof FakeText) return [];
  const element = node as FakeElement;
  const text = element.childNodes
    .filter((child): child is FakeText => child instanceof FakeText)
    .map((child) => child.data)
    .join("");
  const name =
    element.className === "" ? element.tagName : `${element.tagName}.${element.className}`;
  const own = `${"  ".repeat(depth)}${name}${text === "" ? "" : ` ${JSON.stringify(text)}`}`;
  return [own, ...element.childNodes.flatMap((child) => outline(child, depth + 1))];
}

/** The elements of what a part returned (a node or a list of them), in document order. */
export function elements(root: unknown): FakeElement[] {
  if (Array.isArray(root)) return root.flatMap(elements);
  if (!(root instanceof FakeElement)) return [];
  return [root, ...root.childNodes.flatMap(elements)];
}

/** The elements carrying every one of `classes`. */
export function byClass(root: unknown, ...classes: string[]): FakeElement[] {
  return elements(root).filter((element) => {
    const own = element.className.split(" ");
    return classes.every((name) => own.includes(name));
  });
}

/** All the text under a node, as the page would show it. */
export function textOf(node: FakeNode): string {
  if (node instanceof FakeText) return node.data;
  return node.childNodes.map(textOf).join("");
}
