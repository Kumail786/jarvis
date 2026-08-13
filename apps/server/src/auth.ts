import { randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * Shared secret for the local daemon socket.
 *
 * The daemon exposes the agent — shell, filesystem, messaging, the lot — over a
 * WebSocket. Unauthenticated, that is a remote-code-execution primitive: WebSockets are
 * not subject to the same-origin policy, so any web page the user visits can open a
 * connection to a known localhost port and start issuing commands. Binding to loopback
 * alone does not prevent that, because the browser is itself on loopback. A token the
 * page cannot read closes it.
 */
export function loadOrCreateDaemonToken(dataDir: string): string {
  const tokenPath = join(dataDir, "daemon-token");
  if (existsSync(tokenPath)) {
    const existing = readFileSync(tokenPath, "utf8").trim();
    if (existing) return existing;
  }
  const token = randomBytes(32).toString("hex");
  mkdirSync(dirname(tokenPath), { recursive: true });
  writeFileSync(tokenPath, token, { encoding: "utf8", mode: 0o600 });
  chmodSync(tokenPath, 0o600);
  return token;
}

/** Constant-time comparison so a caller can't recover the token by timing guesses. */
export function tokenMatches(expected: string, provided: string | undefined): boolean {
  if (!provided) return false;
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(provided, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function extractToken(requestUrl: string | undefined): string | undefined {
  if (!requestUrl) return undefined;
  const parsed = new URL(requestUrl, "ws://localhost");
  return parsed.searchParams.get("token") ?? undefined;
}
