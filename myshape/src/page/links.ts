// The web addresses in a card's text, drawn as links that open in a new tab.
// Text from agents and ledgers reaches the page as it was written, so only an
// http or https address becomes a link, built as an element with the address
// as its href attribute; everything else stays a text node. Pure apart from
// linked(), so it is tested on its own.
import { h } from "./dom.js";
import type { Child } from "./dom.js";

/** A run of plain text, or one address. */
export type Piece = { text: string } | { url: string };

/**
 * An http or https address: the characters RFC 3986 allows, except the quote,
 * so a quote, an angle bracket, a backtick, a space or any non-ASCII
 * character (CJK text, full-width punctuation) ends it.
 */
const ADDRESS = /https?:\/\/[\w\-.~:/?#[\]@!$&()*+,;=%]+/gi;
/** What an address needs right after its scheme: the first character of a host. */
const HOST = /^https?:\/\/[\w[]/i;
/** Punctuation that ends a sentence rather than an address. */
const TRAILING = ".,;:!?";
/** A closing bracket, and the opening one that makes it part of the address. */
const OPENER: Record<string, string> = { ")": "(", "]": "[" };

function count(text: string, char: string): number {
  return text.split(char).length - 1;
}

/** Whether the address's last character belongs to the text around it. */
function dangling(url: string): boolean {
  const last = url.slice(-1);
  if (TRAILING.includes(last)) return true;
  const opener = OPENER[last];
  return opener !== undefined && count(url, last) > count(url, opener);
}

function trimTail(url: string): string {
  let kept = url;
  while (dangling(kept)) kept = kept.slice(0, -1);
  return kept;
}

/** `text` as runs of text and addresses, in order; nothing for empty text. */
export function splitLinks(text: string): Piece[] {
  const pieces: Piece[] = [];
  let at = 0;
  for (const match of text.matchAll(ADDRESS)) {
    const url = trimTail(match[0]);
    if (!HOST.test(url)) continue;
    if (match.index > at) pieces.push({ text: text.slice(at, match.index) });
    pieces.push({ url });
    at = match.index + url.length;
  }
  if (at < text.length) pieces.push({ text: text.slice(at) });
  return pieces;
}

/** `text` with each address a link; the string itself when it has none. */
export function linked(text: string): Child {
  const pieces = splitLinks(text);
  if (pieces.every((piece) => "text" in piece)) return text;
  return pieces.map((piece) =>
    "url" in piece
      ? h("a", { href: piece.url, target: "_blank", rel: "noopener noreferrer" }, piece.url)
      : piece.text,
  );
}
