import { QUEUES } from "./state.js";
/** The view with the agent `home`/`task` filed under `topic`. */
export function withAgentTopic(view, home, task, topic) {
    return {
        ...view,
        agents: view.agents.map((agent) => agent.home === home && agent.task === task
            ? { ...agent, topic, unsorted_reason: null }
            : agent),
    };
}
/** Where `anchor` puts a topic in `list`; last when the topic it names is not there. */
function anchorIndex(list, anchor) {
    if ("last" in anchor)
        return list.length;
    const at = list.indexOf("before" in anchor ? anchor.before : anchor.after);
    if (at === -1)
        return list.length;
    return "before" in anchor ? at : at + 1;
}
/** The view with topic `id` moved into `queue`, by `anchor`. */
export function withMove(view, id, queue, anchor) {
    const queues = Object.fromEntries(QUEUES.map((name) => [name, view.queues[name].filter((entry) => entry !== id)]));
    const list = queues[queue];
    list.splice(anchorIndex(list, anchor), 0, id);
    return { ...view, queues };
}
