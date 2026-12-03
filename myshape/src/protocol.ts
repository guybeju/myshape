// The line-delimited JSON spoken over the Unix socket (a named pipe on
// Windows): one request line in, one response line out, then the connection
// closes.

export interface BoardRequest {
  v: 1;
  op: string;
  args: Record<string, unknown>;
}

export interface BoardResponse {
  ok: boolean;
  /** The line myshape.sh prints (stdout on success, stderr on failure). */
  line: string;
  /** Why a request failed: "refused" exits 1, "usage" exits 2. */
  code?: "refused" | "usage";
  data?: Record<string, unknown>;
}

export interface HealthData {
  pid: number;
  port: number;
  code_commit: string;
  /** The SHA-256 of the binding file the service was started with, or "-". */
  binding_sha256: string;
  /** The code root a relative program path resolves against. */
  root: string;
  boot_id: string;
  started_at: string;
  /**
   * Windows only, when the request's args carry a `nonce` (64 hex
   * characters): HMAC-SHA256 of it under the pipe key, in hex (pipe-proof.ts).
   */
  proof?: string;
}

export const MAX_REQUEST_BYTES = 1024 * 1024;

/**
 * What stop prints once the board has stopped: the board's answer on Linux
 * and macOS, and on Windows the client's own line once health finds nothing
 * left on the pipe (board-client.ts stop).
 */
export const STOPPED_LINE = "ok stop 看板服務已停止";

/**
 * How long myshape.sh waits for the answer to a request it sent. The board's
 * lookups stop waiting for reads a margin before this (lookup.ts), so a slow
 * read still gets a defined answer to the client. It is also how long the
 * service gives a connection to send its whole request line before closing
 * it (request-line.ts), so changing it moves both.
 */
export const REQUEST_TIMEOUT_MS = 12_000;
