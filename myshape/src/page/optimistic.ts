// What a change the page sent will look like once the board has it. The page
// shows it at once, and the board's next reply takes its place, whatever the
// board made of the change (controller.ts). Each returns a new view and leaves
// the one it was given as it was.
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
