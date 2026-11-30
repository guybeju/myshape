// Just enough of the DOM for dom.ts's h(), so a test can build a part of the
// page and read back what it would show: elements with a class, attributes and
// children, and text.
import { vi } from "vitest";

export class FakeNode {
  readonly childNodes: FakeNode[] = [];
  appendChild(child: FakeNode): FakeNode {
    this.childNodes.push(child);
    return child;
  }
}

export class FakeText extends FakeNode {
  constructor(readonly data: string) {
    super();
  }
}

export class FakeElement extends FakeNode {
  className = "";
  readonly attributes = new Map<string, string>();
  constructor(readonly tagName: string) {
    super();
  }
  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  readonly listeners = new Map<string, (event: unknown) => void>();
  addEventListener(name: string, listener: (event: unknown) => void): void {
    this.listeners.set(name, listener);
  }
  /** Does what a click on the element does. */
  click(): void {
    this.listeners.get("click")?.({ target: this });
  }
}

/** Makes h() build fake nodes; undo with vi.unstubAllGlobals(). */
export function stubDocument(): void {
  vi.stubGlobal("Node", FakeNode);
  vi.stubGlobal("document", {
    createElement: (tag: string) => new FakeElement(tag),
    createTextNode: (data: string) => new FakeText(data),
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
