// Removing the folders made for one session alone (its temporary folder and a
// worker's git identity folder) once it has ended.

import { rmSync } from "node:fs";

/**
 * Removes the session folder `dir` and all it holds. One that cannot be
 * removed is logged and left: the session is over, and what it gave must
 * still be taken. The line holds the folder's path and the error code only,
 * as the error's message can name a file the session made.
 */
export function removeSessionDir(dir: string, log: (line: string) => void): void {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    log(`could not remove the session folder ${dir} (${code}); it stays`);
  }
}
