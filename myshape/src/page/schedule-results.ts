// What an ended occurrence shows beyond how it ended: how long it was open,
// its result's link and its parts (schedule close --link, --parts); and, on a
// topic's page, the parts other schedules reported on that topic. Links go
// through links.ts: only an http or https address becomes a link, a path or
// anything else stays text.
import { h } from "./dom.js";
import type { Child } from "./dom.js";
import { linked } from "./links.js";
import type { Actions, View } from "./state.js";
import type { StripCell, StripPart } from "#board/schedule-view.js";

const PART_LABEL: Record<StripPart["outcome"], string> = {
  done: "做完",
  skipped: "跳過",
  failed: "失敗",
};

/** Whole seconds as the page says them: 45 秒, 12 分, 1 小時 5 分. */
export function durationWords(seconds: number): string {
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} 分`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours} 小時` : `${hours} 小時 ${rest} 分`;
}

/** An occurrence that ended by time, nobody taking it or nobody closing it: it should catch the eye. */
export function standsOut(cell: Pick<StripCell, "outcome">): boolean {
  return cell.outcome === "untaken" || cell.outcome === "timed_out";
}

/** A part's outcome, name, note and link. */
function partBody(part: StripPart): Child {
  return [
    h("span", { class: "pill" }, PART_LABEL[part.outcome]),
    ` ${part.name}`,
    part.note === null ? null : `：${part.note}`,
    part.link === null ? null : [" ", linked(part.link)],
  ];
}

/** The way to the topic a part reports on, when it names one. */
function partTopic(view: View, actions: Actions, part: StripPart): Child {
  const topic = part.topic;
  if (topic === null) return null;
  const name = view.topics[topic]?.name ?? topic;
  return [" ", h("button", { class: "link", onclick: () => actions.open(topic) }, `→ ${name}`)];
}

/** Under one ended occurrence: how long it was open, its result's link and its parts. */
export function resultLines(view: View, actions: Actions, cell: StripCell): Child {
  return [
    cell.duration_s === null
      ? null
      : h("div", { class: "note" }, `時長 ${durationWords(cell.duration_s)}`),
    cell.link === null ? null : h("div", { class: "result" }, "結果：", linked(cell.link)),
    cell.parts.length === 0
      ? null
      : h(
          "ul",
          { class: "parts" },
          cell.parts.map((part) =>
            h(
              "li",
              { class: `part ${part.outcome}` },
              partBody(part),
              partTopic(view, actions, part),
            ),
          ),
        ),
  ];
}

/** Whether a cell has more to show than how it ended, so the strip gives it a full row. */
export function hasResult(cell: StripCell): boolean {
  return cell.link !== null || cell.parts.length > 0;
}

/**
 * A topic page's list of the parts other schedules reported on the topic
 * (a daily job that writes the weekly report on Mondays): each with the
 * schedule that ran it, when, and its result. Nothing when there are none.
 */
export function topicReportedParts(view: View, actions: Actions, id: string): Child {
  const entries = view.schedules.parts_by_topic[id] ?? [];
  if (entries.length === 0) return null;
  return h(
    "section",
    { "data-section": "reported-parts" },
    h("h2", {}, "別的排程回報的子項目"),
    h(
      "ul",
      { class: "parts" },
      entries.map((entry) =>
        h(
          "li",
          { class: `part ${entry.part.outcome}`, title: entry.key },
          h("button", { class: "link", onclick: () => actions.open(entry.topic) }, entry.title),
          ` ${entry.local}：`,
          partBody(entry.part),
        ),
      ),
    ),
  );
}
