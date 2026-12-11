// What a change the page sent will look like once the board has it. The page
// shows it at once and draws it again over every view the board sends until
// the board's view after it took the change takes its place, whatever the
// board made of it (drawn-changes.ts); so each gives the same view again for a
// view that already holds the change. Each returns a new view and leaves the
// one it was given as it was.
import type { SnoozeKind } from "#board/snoozes.js";
import type { Queue } from "#board/topics.js";
import type { Anchor } from "./drop.js";
import { QUEUES } from "./state.js";
import type { View } from "./state.js";

/** The view with the agent `home`/`task` filed under `topic`. */
export function withAgentTopic(view: View, home: string, task: string, topic: string): View {
  return {
    ...view,
    agents: view.agents.map((agent) =>
      agent.home === home && agent.task === task
        ? { ...agent, topic, unsorted_reason: null }
        : agent,
    ),
  };
}

/** Where `anchor` puts a topic in `list`; last when the topic it names is not there. */
function anchorIndex(list: string[], anchor: Anchor): number {
  if ("last" in anchor) return list.length;
  const at = list.indexOf("before" in anchor ? anchor.before : anchor.after);
  if (at === -1) return list.length;
  return "before" in anchor ? at : at + 1;
}

/** The view with topic `id` moved into `queue`, by `anchor`. */
export function withMove(view: View, id: string, queue: Queue, anchor: Anchor): View {
  const queues = Object.fromEntries(
    QUEUES.map((name) => [name, view.queues[name].filter((entry) => entry !== id)]),
  ) as View["queues"];
  const list = queues[queue];
  list.splice(anchorIndex(list, anchor), 0, id);
  return { ...view, queues };
}

const DAY_MS = 86_400_000;

/**
 * The view with a press of 延後 (`days` 1 or 3) or 取消延後 (`days` 0) on
 * the card `kind`/`key`, as cards.ts sends it to cards/snooze; the view as
 * it was for any other body.
 */
export function withSnooze(view: View, body: Record<string, unknown>, nowMs: number): View {
  const { kind, key, days } = body;
  if (typeof kind !== "string" || typeof key !== "string" || typeof days !== "number") return view;
  const others = view.snoozes.filter((entry) => entry.kind !== kind || entry.key !== key);
  if (days === 0) return { ...view, snoozes: others };
  const until = new Date(nowMs + days * DAY_MS).toISOString();
  return { ...view, snoozes: [...others, { kind: kind as SnoozeKind, key, until }] };
}
