// A report an ended occurrence linked, as the page shows it: its name as a
// button, and once the board sent it (reports.ts) its text in a panel under
// it. The text is an agent's, so it goes in as text nodes, never as HTML or
// Markdown: only its web addresses become links (links.ts), and characters
// that act instead of showing are written out.
import { h, reuse } from "./dom.js";
import type { Child } from "./dom.js";
import { linked } from "./links.js";
import { when } from "./parts.js";
import { answersHere } from "./state.js";
import type { Actions, OpenReport, Page, View } from "./state.js";

/** The API route a report is read from. */
export const REPORT_ROUTE = "schedules/result";

/** Control characters, and the ones that change the direction the text around them is read in. */
const ACTING = /[\p{Cc}\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu;

function writtenOut(char: string): string {
  return `\\u${char.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}`;
}

/** A file name with every acting character written out. */
export function visibleName(name: string): string {
  return name.replaceAll(ACTING, writtenOut);
}

/** A report's text with every acting character but its line ends and tabs written out. */
export function visibleText(text: string): string {
  return text
    .replaceAll("\r\n", "\n")
    .replaceAll(ACTING, (char) => (char === "\n" || char === "\t" ? char : writtenOut(char)));
}

/** Which report: the one ended occurrence `key` linked, or its part number `part` did. */
export function reportId(key: string, part: number | null): string {
  return `${key}/${part ?? ""}`;
}

/** The report's name and time, and its text; a redraw keeps the text's element and its scroll. */
function panel(id: string, report: Extract<OpenReport, { state: "shown" }>): Child {
  const { name, text, mtime } = report;
  return h(
    "div",
    { class: "report" },
    h("div", { class: "note" }, `${visibleName(name)}，檔案時間 ${when(mtime)}`),
    reuse(`report:${id}`, text, () =>
      h("div", { class: "report-text" }, linked(visibleText(text))),
    ),
  );
}

/** The link to a report: a button on the PC, its name and where to open it elsewhere. */
export function reportLink(
  page: Page,
  view: View,
  actions: Actions,
  { key, part, name }: { key: string; part: number | null; name: string },
): Child {
  const shown = visibleName(name);
  if (!answersHere(view, REPORT_ROUTE)) return `${shown}（請在 PC 上打開）`;
  const id = reportId(key, part);
  const report = page.reports.get(id);
  if (report?.state === "refused") return `${shown}：${report.why}`;
  const button = h(
    "button",
    {
      class: "link",
      "aria-expanded": String(report !== undefined),
      onclick: () => actions.report(key, part),
    },
    shown,
  );
  if (report === undefined) return button;
  return report.state === "asking" ? [button, " 讀取中…"] : [button, panel(id, report)];
}
