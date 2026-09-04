import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { createLogger } from "@jarvis/shared";

const DEFAULT_PORT = 4317;
const CONNECT_TIMEOUT_MS = 1000;
const LAUNCH_TIMEOUT_MS = 20000;
const POLL_INTERVAL_MS = 300;

function readToken(dataDir: string): string | undefined {
  const path = join(dataDir, "daemon-token");
  if (!existsSync(path)) return undefined;
  const token = readFileSync(path, "utf8").trim();
  return token || undefined;
}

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
 * Connects a client to the one persistent daemon, launching it detached if nothing is
 * listening. The daemon requires a shared secret (see apps/server/src/auth.ts), which it
 * writes to the data directory on first start — so a cold launch waits for the token file
 * to appear before attempting to connect.
 */
export async function connectToDaemon(port = DEFAULT_PORT, dataDir = join(homedir(), ".jarvis")): Promise<WebSocket> {
  const urlFor = (token: string): string => `ws://127.0.0.1:${port}/?token=${encodeURIComponent(token)}`;

  const existingToken = readToken(dataDir);
  if (existingToken) {
    const existing = await tryConnect(urlFor(existingToken), CONNECT_TIMEOUT_MS);
    if (existing) return existing;
  }

  const logger = createLogger("cli");
  logger.info("No running Jarvis daemon found — starting one…");
  const cliEntry = join(dirname(fileURLToPath(import.meta.url)), "index.js");
  // `windowsHide` matters here: without it, launching the daemon from the desktop app pops a
  // console window that stays on screen for as long as Jarvis is running. `detached` already
  // means the daemon outlives this client on both platforms.
  const child = spawn(process.execPath, [cliEntry, "start"], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  child.unref();

  const deadline = Date.now() + LAUNCH_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const token = readToken(dataDir);
    if (token) {
      const ws = await tryConnect(urlFor(token), CONNECT_TIMEOUT_MS);
      if (ws) return ws;
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }
  throw new Error(`Timed out waiting for the Jarvis daemon to start on port ${port}`);
}
