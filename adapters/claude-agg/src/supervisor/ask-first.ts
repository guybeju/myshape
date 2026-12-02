// When the planner asks the user a question instead of planning (its prompt
// says never to), the supervisor plans one task that asks it first: the
// planner's first task for a listed repository, or else a task of its own, a
// ship task in the listed repository the topic names, or a scout task in the
// first listed repository when the topic names none. The worker hands the
// question back as its own, so it reaches the user through the ordinary hold.

import type { PlannedWork, Question } from "./outputs.js";
import { oneLine, TITLE_MAX } from "./todos.js";

/** Planned work; `ask` is the planner's question the worker asks first. */
export interface AskedWork extends PlannedWork {
  ask?: Question;
}

/** What a task of the supervisor's own that asks first is asked to do, after the answer. */
export const ASK_PROMPT =
  "規劃員要先問使用者 question 才能規劃這個議題。照使用者的回答與議題的目標接著做；回答讓這個議題要重新規劃時，就交回報告說明。";

/** Whether `text` names `repo` as a word of its own, not as part of a longer name. */
function names(text: string, repo: string): boolean {
  let at = text.indexOf(repo);
  while (at !== -1) {
    const before = text[at - 1] ?? "";
    const after = text[at + repo.length] ?? "";
    if (!/[\w./-]/.test(before) && !/[\w./-]/.test(after)) return true;
    at = text.indexOf(repo, at + 1);
  }
  return false;
}

/**
 * The planner's tasks with `question` asked first.
 *
 * Args:
 *   question: The question the planner asked.
 *   tasks: The planner's tasks, in its order.
 *   topic: The topic's name and goal, as the board has them.
 *   repos: The listed repositories' names, in the settings' order.
 *
 * Returns:
 *   The tasks to queue, the one that asks first at the front.
 */
export function askFirst(
  question: Question,
  tasks: readonly PlannedWork[],
  topic: { name: string; goal: string },
  repos: readonly string[],
): AskedWork[] {
  const listed = tasks.findIndex((work) => repos.includes(work.repo));
  const planned = tasks[listed];
  if (planned !== undefined) {
    return [{ ...planned, ask: question }, ...tasks.filter((_, index) => index !== listed)];
  }
  const named = repos.find((repo) => names(`${topic.name}\n${topic.goal}`, repo));
  const repo = named ?? repos[0];
  if (repo === undefined) return [...tasks];
  const own: AskedWork = {
    title: oneLine(`先問使用者：${question.title}`, TITLE_MAX),
    repo,
    kind: named === undefined ? "scout" : "ship",
    prompt: ASK_PROMPT,
    ask: question,
  };
  return [own, ...tasks];
}
