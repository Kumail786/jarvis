import { randomBytes, timingSafeEqual } from "node:crypto";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import { dirname, join } from "node:path";
import { createLogger, isWindows } from "@jarvis/shared";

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
  restrictToCurrentUser(tokenPath);
  return token;
}

/**
 * Locks the token file down to the account Jarvis is running as.
 *
 * The POSIX `mode` argument above is not a mistake, but on Windows it is very nearly a
 * no-op: Node maps file modes onto the single read-only attribute and ignores the rest, so
 * `0o600` there means "anyone who can reach the file can read it". Since this file is the
 * only thing standing between a web page and a WebSocket that can run shell commands, it
 * gets a real ACL instead.
 *
 * `/inheritance:r` drops the ACEs inherited from the user profile directory and `/grant:r`
 * replaces them with exactly one entry for this user — so a second account on the machine,
 * and the local Administrators group, lose the access they would otherwise inherit.
 */
function restrictToCurrentUser(tokenPath: string): void {
  if (!isWindows()) {
    chmodSync(tokenPath, 0o600);
    return;
  }
  try {
    execFileSync("icacls", [tokenPath, "/inheritance:r", "/grant:r", `${userInfo().username}:F`], {
      stdio: ["ignore", "ignore", "pipe"],
      windowsHide: true,
    });
  } catch (error) {
    // Not fatal — the daemon is still bound to loopback and still demands the token — but
    // the user deserves to know the file is readable by other accounts on this machine.
    createLogger("daemon").warn(
      "Could not restrict permissions on the daemon token file; other accounts on this PC may be able to read it.",
      { path: tokenPath, error: error instanceof Error ? error.message : String(error) },
    );
  }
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
