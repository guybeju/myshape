// The Windows named pipe's key and name, and where a client reaches the
// service on each platform: board.sock in the runtime directory on Linux and
// macOS, a pipe named by the home's pipe key on Windows. The key also proves
// a health answer (pipe-proof.ts). Kept apart from layout.ts, whose paths
// never change while a board runs; the key and the pipe it names do.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isWindows, writeFileAtomic } from "./files.js";

/** The file in the runtime directory whose secret names the home's pipe on Windows. */
export const PIPE_KEY_NAME = "pipe-key";
const PIPE_KEY = /^[0-9a-f]{64}$/;
/** What every Windows named pipe's name starts with. */
const PIPE_PREFIX = "\\\\.\\pipe\\";

/**
 * Gives the home a fresh pipe key and returns the pipe it names: 32 random
 * bytes in hex, readable by the owner only, written whole (writeFileAtomic's
 * temporary file and rename, which the next start sweeps up if a crash leaves
 * it). Only Windows uses it. The service calls it each time it starts as the
 * board and listens on the pipe it returns, so a pipe name another account
 * saw while an earlier run listened is never used again; it keeps the key to
 * prove its health answers (pipe-proof.ts).
 */
export function newPipeKey(file: string): { key: string; pipe: string } {
  const key = crypto.randomBytes(32).toString("hex");
  writeFileAtomic(file, `${key}\n`, 0o600);
  return { key, pipe: pipeName(key) };
}

/** Takes the pipe key away, so no client looks for a pipe nobody owns. */
export function removePipeKey(file: string): void {
  fs.rmSync(file, { force: true });
}

/**
 * Removes the home's pipe key when a board stops, but only while it is still
 * `own`, the key that board made: a run that never became the board made
 * none, and a key a later board wrote is not this one's to take. True when
 * it removed the key.
 */
export function removeOwnPipeKey(runtimeDir: string, own: string | null | undefined): boolean {
  if (own === null || own === undefined || readPipeKey(runtimeDir) !== own) return false;
  removePipeKey(path.join(runtimeDir, PIPE_KEY_NAME));
  return true;
}

/** The pipe a home's key names: a hash of the secret, so the key itself never shows. */
export function pipeName(key: string): string {
  const digest = crypto.createHash("sha256").update(`myshape-board-pipe\n${key}`).digest("hex");
  return `${PIPE_PREFIX}myshape-board-${digest.slice(0, 32)}`;
}

/** The home's pipe key, or null when there is none or it is not 64 hex characters. */
export function readPipeKey(runtimeDir: string): string | null {
  try {
    const key = fs.readFileSync(path.join(runtimeDir, PIPE_KEY_NAME), "utf8").trim();
    return PIPE_KEY.test(key) ? key : null;
  } catch {
    return null;
  }
}

/**
 * Where the service listens for myshape.sh. A Unix socket in the runtime
 * directory, whose mode keeps other accounts out, except on Windows, where
 * Node cannot bind a socket at a file path (listen fails with EACCES) and
 * listens on a named pipe instead. Pipe names share one machine-wide namespace
 * that any account can read and create in, so a name worked out from the
 * home's path could be taken first by another account. The name comes from
 * the home's pipe key instead, a secret only the owner can read, made anew at
 * each start and removed at stop; with no key it is a name nobody listens on,
 * so nothing is sent to a stranger. Pipe names can be listed while a pipe
 * exists, and a key is left behind whenever the board ends without its stop,
 * so the name proves nothing: what keeps another account that takes a name
 * it saw from passing as the board is the health proof (pipe-proof.ts,
 * health-probe.ts). Read on every call: on Windows the key, and so the name,
 * changes at each start, and while there is no key each call gives a new
 * random name.
 */
export function socketPath(
  runtimeDir: string,
  platform: NodeJS.Platform = process.platform,
): string {
  return endpointOf(runtimeDir, platform).socket;
}

/** Where a client reaches the service, and on Windows the key that named the pipe. */
export interface Endpoint {
  socket: string;
  key: string | null;
}

/**
 * Where to reach the service and, on Windows, the pipe key that named it,
 * read once, so the pipe and the key a health answer is checked with
 * (pipe-proof.ts) always belong together. The key is null off Windows and
 * while the home has none.
 */
export function endpointOf(
  runtimeDir: string,
  platform: NodeJS.Platform = process.platform,
): Endpoint {
  if (!isWindows(platform)) return { socket: path.posix.join(runtimeDir, "board.sock"), key: null };
  const key = readPipeKey(runtimeDir);
  return { socket: pipeName(key ?? crypto.randomBytes(32).toString("hex")), key };
}
