import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stubDocument, textOf } from "./fake-dom.test-helper.js";
import type { FakeElement, FakeNode } from "./fake-dom.test-helper.js";
import { linked, splitLinks } from "./links.js";

describe("the web addresses in a card's text", () => {
  it("leaves text with no address as one piece, and empty text as none", () => {
    expect(splitLinks("沒有網址的一句話")).toEqual([{ text: "沒有網址的一句話" }]);
    expect(splitLinks("")).toEqual([]);
  });

  it("finds an address alone, at the start, in the middle and at the end", () => {
    expect(splitLinks("https://example.com/pr/9")).toEqual([{ url: "https://example.com/pr/9" }]);
    expect(splitLinks("http://a.example/x 之後")).toEqual([
      { url: "http://a.example/x" },
      { text: " 之後" },
    ]);
    expect(splitLinks("看 https://a.example/1 和 https://b.example/2")).toEqual([
      { text: "看 " },
      { url: "https://a.example/1" },
      { text: " 和 " },
      { url: "https://b.example/2" },
    ]);
  });

  it("stops an address at CJK text on either side", () => {
    expect(splitLinks("請看https://a.example/x的說明")).toEqual([
      { text: "請看" },
      { url: "https://a.example/x" },
      { text: "的說明" },
    ]);
  });

  it("leaves trailing punctuation out of the address, ASCII and full-width", () => {
    for (const tail of [
      ".",
      ",",
      ";",
      ":",
      "!",
      "?",
      "'",
      ")",
      "]",
      "。",
      "，",
      "）",
      "」",
      "、",
      "！",
    ])
      expect(splitLinks(`https://a.example/x${tail}`)).toEqual([
        { url: "https://a.example/x" },
        { text: tail },
      ]);
    expect(splitLinks("（https://a.example/x）。")).toEqual([
      { text: "（" },
      { url: "https://a.example/x" },
      { text: "）。" },
    ]);
    expect(splitLinks("see https://a.example/x...")).toEqual([
      { text: "see " },
      { url: "https://a.example/x" },
      { text: "..." },
    ]);
  });

  it("keeps a closing bracket the address itself opened", () => {
    expect(splitLinks("https://a.example/wiki/A_(b))")).toEqual([
      { url: "https://a.example/wiki/A_(b)" },
      { text: ")" },
    ]);
    expect(splitLinks("https://a.example/q?x[1]=2]")).toEqual([
      { url: "https://a.example/q?x[1]=2" },
      { text: "]" },
    ]);
  });

  it("takes no longer than the text is long, however many closing brackets end an address", () => {
    const tail = ")]".repeat(250_000);
    const started = performance.now();
    expect(splitLinks(`https://a.example/(x)${tail}`)).toEqual([
      { url: "https://a.example/(x)" },
      { text: tail },
    ]);
    // Once for the whole address, not again for each bracket.
    expect(performance.now() - started).toBeLessThan(2_000);
  });

  it("keeps the characters an address carries: query, fragment, port, percent and the rest", () => {
    const url = "https://a.example:8443/p/a-b_c~d?x=1&y=%E4%B8%80;z=$*+@!#top";
    expect(splitLinks(url)).toEqual([{ url }]);
    expect(splitLinks("HTTPS://A.EXAMPLE/X")).toEqual([{ url: "HTTPS://A.EXAMPLE/X" }]);
  });

  it("never makes a link of any other scheme", () => {
    for (const text of [
      "javascript:alert(1)",
      "JavaScript:alert(document.cookie)",
      "data:text/html,<script>alert(1)</script>",
      "vbscript:msgbox",
      "file:///etc/passwd",
      "ftp://a.example/x",
      "//a.example/x",
    ])
      expect(splitLinks(text)).toEqual([{ text }]);
  });

  it("makes a link of the http part only, when another scheme comes first", () => {
    expect(splitLinks("javascript:x//https://a.example/")).toEqual([
      { text: "javascript:x//" },
      { url: "https://a.example/" },
    ]);
  });

  it("ends an address at a quote, an angle bracket, a backtick, a backslash or a space", () => {
    for (const stop of ['"', "<", ">", "`", "\\", " ", "\t", "\n", "{", "|", "^"])
      expect(splitLinks(`https://a.example/x${stop}onmouseover=alert(1)`)[0]).toEqual({
        url: "https://a.example/x",
      });
    expect(splitLinks('<a href="https://a.example/x">')).toEqual([
      { text: '<a href="' },
      { url: "https://a.example/x" },
      { text: '">' },
    ]);
  });

  it("needs a host after the scheme", () => {
    for (const text of ["https://", "http://.", "https:// a.example", "https://?x", "https:///x"])
      expect(splitLinks(text)).toEqual([{ text }]);
    expect(splitLinks("https://[::1]:8080/x")).toEqual([{ url: "https://[::1]:8080/x" }]);
  });
});

describe("a card's text drawn with its links", () => {
  beforeEach(() => {
    stubDocument();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("is the same string when there is no address", () => {
    expect(linked("沒有網址")).toBe("沒有網址");
    expect(linked("javascript:alert(1)")).toBe("javascript:alert(1)");
    expect(linked("")).toBe("");
  });

  it("is text and links that open in a new tab without the page's opener or referrer", () => {
    const parts = linked("看 https://a.example/pr/9。") as (string | FakeNode)[];
    expect(parts).toHaveLength(3);
    expect(parts[0]).toBe("看 ");
    const link = parts[1] as FakeElement;
    expect(link.tagName).toBe("a");
    expect(link.getAttribute("href")).toBe("https://a.example/pr/9");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(textOf(link)).toBe("https://a.example/pr/9");
    expect(parts[2]).toBe("。");
  });
});
