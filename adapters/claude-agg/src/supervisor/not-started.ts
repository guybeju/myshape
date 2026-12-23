// What it means for a task that its worker's session could not start: the
// supervisor failed on the way to it (a full disk, a folder it may not
// write), so no work was done. The task ends as failed and nothing tries it
// again by itself. The text is the supervisor's own; the error's message can
// hold a path, so it goes to the log only.

import { endingOf, type Ending } from "./ending.js";

const NOT_STARTED = "worker 沒有開起來";
const TO_DO =
  "這一次什麼都沒有做，也不會自己再試。排除原因後，在這個議題寫一則訊息，寫明要做什麼，就會重新規劃；議題在「暫緩」時，先把它移出來。";

/** What an error of this code means to the user, in plain words. */
function whyOf(code: string | undefined): string {
  switch (code) {
    case "ENOSPC":
    case "EDQUOT":
      return "磁碟滿了";
    case "EACCES":
      return "沒有權限寫入要用的資料夾";
    default:
      return "開 worker 的 session 時出錯";
  }
}

/** How the task ends whose session did not start because of `error`. */
export function notStarted(error: unknown): Ending {
  const why = whyOf((error as NodeJS.ErrnoException).code);
  const text = `${NOT_STARTED}：${why}，細節在 supervisor 的終端機`;
  const summary = { kind: "failed", text: `${text}。${TO_DO}` } as const;
  return { ...endingOf({ kind: "refused", reason: text }), summary };
}

/**
 * Why the board's nudge does not plan a topic with such a task: only the
 * user's own message has the work tried again.
 */
export const WAITS_FOR_USER = "a worker of it could not start, and waits for the user's message";

/** Whether a task with this detail ended because its session could not start. */
export function couldNotStart(detail: string): boolean {
  return detail.startsWith(NOT_STARTED);
}
