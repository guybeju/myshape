// What a confirmation step shows of the board that its code binds although
// its request does not name it: the board reads these itself when it issues
// the code (api.ts answer, confirmProgram, scheduleDelete). The page draws the
// step from the view it holds, which can be older than the code, so it sends
// the code only while a view read after the code shows the same (two-step.ts).
import type { Pending, View } from "./state.js";

type BoardRead = (view: View, body: Pending["body"]) => unknown;

const BOARD_READS: Record<string, BoardRead> = {
  // The question and what answering does to it, for any answer and per option, which the step says.
  "holds/answer": (view, body) => {
    const hold = view.holds.find(
      (entry) => entry.home === body["home"] && entry.task === body["task"],
    );
    return hold === undefined
      ? null
      : [hold.question, hold.on_answer, hold.on_answer_recorded, hold.option_results];
  },
  // The program the board would run in the role, with its path and SHA-256, which the step names.
  "programs/confirm": (view, body) =>
    view.aggregator.confirm.find((program) =>
      program.roles.some((role) => role === body["role"]),
    ) ?? null,
  // The schedule on the topic, whose card the step stands under.
  "schedules/delete": (view, body) =>
    view.schedules.series.find((card) => card.topic === body["topic"])?.id ?? null,
};

/**
 * What `step` shows of `view` that its code binds, as one string to compare;
 * null for a step whose code binds only what its request names.
 */
export function boundShown(view: View | null, step: Pending): string | null {
  const read = BOARD_READS[step.path];
  if (read === undefined) return null;
  return JSON.stringify(view === null ? null : read(view, step.body));
}
