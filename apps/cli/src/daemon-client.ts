import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { createLogger } from "@jarvis/shared";

const DEFAULT_PORT = 4317;
const CONNECT_TIMEOUT_MS = 1000;
const LAUNCH_TIMEOUT_MS = 15000;
const POLL_INTERVAL_MS = 300;

function tryConnect(url: string, timeoutMs: number): Promise<WebSocket | undefined> {
  return new Promise((resolve) => {
    const ws = new WebSocket(url);
    const timer = setTimeout(() => {
      ws.terminate();
      resolve(undefined);
    }, timeoutMs);
    ws.once("open", () => {
      clearTimeout(timer);
      resolve(ws);
    });
    ws.once("error", () => {
      clearTimeout(timer);
      resolve(undefined);
    });
  });
}

/**
 * Connects every client (chat, and eventually any other headless CLI surface) to the
 * one persistent daemon brain (PLAN.md §17) instead of spinning up a separate in-process
 * Supervisor each time. If nothing is listening yet, launches `jarvis start` detached so
 * it outlives this process, then waits for it to come up.
 */
export async function connectToDaemon(port = DEFAULT_PORT): Promise<WebSocket> {
  const url = `ws://localhost:${port}`;
  const existing = await tryConnect(url, CONNECT_TIMEOUT_MS);
  if (existing) return existing;

  const logger = createLogger("cli");
  logger.info("No running Jarvis daemon found — starting one…");
  const cliEntry = join(dirname(fileURLToPath(import.meta.url)), "index.js");
  const child = spawn(process.execPath, [cliEntry, "start"], {
    detached: true,
    stdio: "ignore",
  });
  child.unref();

  const deadline = Date.now() + LAUNCH_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const ws = await tryConnect(url, CONNECT_TIMEOUT_MS);
    if (ws) return ws;
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }
  throw new Error(`Timed out waiting for the Jarvis daemon to start on ${url}`);
}
