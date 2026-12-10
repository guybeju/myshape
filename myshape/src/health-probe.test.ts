// probeHealth against small servers on a Unix socket (a named pipe on
// Windows), so the judging of an answer runs on every platform.
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { probeHealth } from "./health-probe.js";
import type { Endpoint } from "./pipe.js";
import { pipeName } from "./pipe.js";
import { pipeProof } from "./pipe-proof.js";

const KEY = "1f".repeat(32);

let servers: net.Server[] = [];
let dirs: string[] = [];
afterEach(async () => {
  await Promise.all(
    servers.map((server) => new Promise((resolve) => server.close(() => resolve(null)))),
  );
  servers = [];
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  dirs = [];
});

/** A fresh place to listen: a named pipe on Windows, a socket in a temporary directory elsewhere. */
function freshSocket(): string {
  if (process.platform === "win32") return pipeName(crypto.randomBytes(32).toString("hex"));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tb-probe-"));
  dirs.push(dir);
  return path.join(dir, "s.sock");
}

/** Bytes a server sends as they are, not as JSON. */
class Raw {
  constructor(readonly text: string) {}
}

/**
 * A server that answers each health request with `answer(nonce)` as one JSON
 * line (or as raw bytes for a Raw), or never answers when `answer` is null.
 * Resolves with the socket it listens on.
 */
function serve(answer: ((nonce: string | undefined) => unknown) | null): Promise<string> {
  const socket = freshSocket();
  const server = net.createServer((connection) => {
    let line = "";
    connection.setEncoding("utf8");
    connection.on("error", () => {});
    connection.on("data", (chunk: string) => {
      line += chunk;
      if (answer === null || !line.includes("\n")) return;
      const request = JSON.parse(line.split("\n")[0] ?? "{}") as { args: { nonce?: string } };
      const reply = answer(request.args.nonce);
      connection.end(reply instanceof Raw ? reply.text : `${JSON.stringify(reply)}\n`);
    });
  });
  servers.push(server);
  return new Promise((resolve) => server.listen(socket, () => resolve(socket)));
}

const healthy = { pid: 1, port: 47819, code_commit: "c", binding_sha256: "-" };
const at = (socket: string, key: string | null = KEY): Endpoint => ({ socket, key });

describe("probeHealth", () => {
  it("takes an answer that proves the key", async () => {
    const socket = await serve((nonce) => ({
      ok: true,
      line: "ok",
      data: { ...healthy, proof: pipeProof(KEY, nonce ?? "") },
    }));
    const probe = await probeHealth(at(socket), 3000);
    expect(probe.kind).toBe("answer");
  });

  it("sends a fresh 64-hex nonce each time, and none without a key", async () => {
    const seen: (string | undefined)[] = [];
    const socket = await serve((nonce) => {
      seen.push(nonce);
      return { ok: true, line: "ok", data: healthy };
    });
    await probeHealth(at(socket), 3000);
    await probeHealth(at(socket), 3000);
    await probeHealth(at(socket, null), 3000);
    expect(seen[0]).toMatch(/^[0-9a-f]{64}$/);
    expect(seen[1]).toMatch(/^[0-9a-f]{64}$/);
    expect(seen[1]).not.toBe(seen[0]);
    expect(seen[2]).toBeUndefined();
  });

  it("calls an answer without the proof unproven, ok or not", async () => {
    for (const ok of [true, false]) {
      const socket = await serve(() => ({ ok, line: "ok", data: healthy }));
      expect(await probeHealth(at(socket), 3000)).toEqual({ kind: "unproven" });
    }
    const bare = await serve(() => ({ ok: false, line: "refused" }));
    expect(await probeHealth(at(bare), 3000)).toEqual({ kind: "unproven" });
  });

  it("calls a proof made with another key or for another nonce unproven", async () => {
    const otherKey = await serve((nonce) => ({
      ok: true,
      line: "ok",
      data: { ...healthy, proof: pipeProof("2e".repeat(32), nonce ?? "") },
    }));
    expect(await probeHealth(at(otherKey), 3000)).toEqual({ kind: "unproven" });
    const replay = await serve(() => ({
      ok: true,
      line: "ok",
      data: { ...healthy, proof: pipeProof(KEY, "ab".repeat(32)) },
    }));
    expect(await probeHealth(at(replay), 3000)).toEqual({ kind: "unproven" });
  });

  it("takes any answer without a key, as on Linux and macOS", async () => {
    const socket = await serve(() => ({ ok: false, line: "no", data: healthy }));
    const probe = await probeHealth(at(socket, null), 3000);
    expect(probe).toMatchObject({ kind: "answer", response: { ok: false } });
  });

  it("is absent where nothing listens, and silent where nothing comes back", async () => {
    expect(await probeHealth(at(freshSocket()), 3000)).toEqual({ kind: "absent" });
    const quiet = await serve(null);
    expect(await probeHealth(at(quiet), 300)).toEqual({ kind: "silent" });
    const empty = await serve(() => new Raw(""));
    expect(await probeHealth(at(empty), 3000)).toEqual({ kind: "silent" });
  });

  it("calls any bytes without the proof unproven under a key, whatever their shape", async () => {
    for (const reply of [
      new Raw("not json\n"),
      new Raw("not json, and no newline"),
      {},
      { hello: 1 },
      { ok: "yes" },
      "a JSON string",
      [true],
    ]) {
      const socket = await serve(() => reply);
      expect(await probeHealth(at(socket), 3000), JSON.stringify(reply)).toEqual({
        kind: "unproven",
      });
    }
  });

  it("calls bytes that never end unproven under a key, and silent without one", async () => {
    // Text without a newline, and one byte of an unfinished UTF-8 sequence,
    // which decodes to no text yet: bytes count, not text.
    for (const sent of [Buffer.from("partial, no newline, no end"), Buffer.from([0xe4])]) {
      const socket = freshSocket();
      const server = net.createServer((connection) => {
        connection.on("error", () => {});
        connection.once("data", () => connection.write(sent));
      });
      servers.push(server);
      await new Promise<void>((resolve) => server.listen(socket, () => resolve()));
      expect(await probeHealth(at(socket), 300), sent.toString("hex")).toEqual({
        kind: "unproven",
      });
      expect(await probeHealth(at(socket, null), 300), sent.toString("hex")).toEqual({
        kind: "silent",
      });
    }
  });

  it("calls bytes that are not a response silent without a key, as on Linux and macOS", async () => {
    for (const reply of [new Raw("not json\n"), {}, { ok: "yes" }]) {
      const socket = await serve(() => reply);
      expect(await probeHealth(at(socket, null), 3000)).toEqual({ kind: "silent" });
    }
  });
});
