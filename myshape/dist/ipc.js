// One request over the board's socket (a named pipe on Windows) and its one
// answer line: the transport the client's commands (board-client.ts) and the
// health probe (health-probe.ts) share, so both read an answer the same way.
import net from "node:net";
import { isRecord } from "./files.js";
export function request(op, args = {}) {
    return { v: 1, op, args };
}
/** The first line of `received` as a response, or null when it is not one. */
function responseIn(received) {
    try {
        const parsed = JSON.parse(received.split("\n")[0] ?? "");
        return isRecord(parsed) && typeof parsed["ok"] === "boolean"
            ? parsed
            : null;
    }
    catch {
        return null;
    }
}
/** Sends one request and waits at most `timeoutMs` for the connection to end with its answer. */
export function exchange(socket, message, timeoutMs) {
    return new Promise((resolve) => {
        const connection = net.connect(socket);
        let received = "";
        let sent = false;
        let settled = false;
        const settle = (outcome) => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timer);
            connection.destroy();
            resolve(outcome);
        };
        const timer = setTimeout(() => settle({ kind: "silent", sent, received, bytes: connection.bytesRead }), timeoutMs);
        connection.setEncoding("utf8");
        connection.on("connect", () => {
            connection.write(`${JSON.stringify(message)}\n`, () => {
                sent = true;
            });
        });
        connection.on("data", (chunk) => {
            received += chunk;
        });
        connection.on("end", () => {
            const response = responseIn(received);
            const bytes = connection.bytesRead;
            settle(response === null
                ? { kind: "silent", sent: true, received, bytes }
                : { kind: "answer", response, received, bytes });
        });
        connection.on("error", (error) => {
            if (!sent && (error.code === "ENOENT" || error.code === "ECONNREFUSED"))
                settle({ kind: "absent" });
            else
                settle({ kind: "silent", sent, received, bytes: connection.bytesRead });
        });
    });
}
