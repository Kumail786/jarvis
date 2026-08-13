import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/** Where the Anthropic API key fallback lives, for hosts without a logged-in Claude Code CLI. */
export const ANTHROPIC_API_KEY_KEYCHAIN_SERVICE = "jarvis-anthropic-api-key";

/**
 * Synchronous read, for call sites (like building Agent SDK options) that can't go async
 * without threading a Promise through several layers of already-synchronous callers.
 * Returns undefined rather than throwing — an absent secret is a normal, expected state here.
 */
export function readKeychainSecretSync(service: string): string | undefined {
  try {
    const value = execFileSync("security", ["find-generic-password", "-a", process.env.USER ?? "", "-s", service, "-w"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return value || undefined;
  } catch {
    return undefined;
  }
}

/**
 * Reads a secret from the macOS Keychain (PLAN.md §25 — secrets live in Keychain,
 * never in files/env vars, never logged). The value only ever exists in this
 * process's memory for the duration of the API call that needs it.
 */
export async function readKeychainSecret(service: string): Promise<string> {
  const { stdout } = await execFileAsync("security", [
    "find-generic-password",
    "-a",
    process.env.USER ?? "",
    "-s",
    service,
    "-w",
  ]);
  const value = stdout.trim();
  if (!value) {
    throw new Error(`No Keychain secret found for service "${service}"`);
  }
  return value;
}

/**
 * Writes (or overwrites) a secret in the macOS Keychain. `-U` updates the existing
 * item in place rather than failing with a duplicate-item error on re-run.
 */
export async function writeKeychainSecret(service: string, value: string): Promise<void> {
  await execFileAsync("security", [
    "add-generic-password",
    "-a",
    process.env.USER ?? "",
    "-s",
    service,
    "-w",
    value,
    "-U",
  ]);
}

/** Removes a secret from the macOS Keychain, if present. Silently no-ops if it isn't. */
export async function deleteKeychainSecret(service: string): Promise<void> {
  try {
    await execFileAsync("security", [
      "delete-generic-password",
      "-a",
      process.env.USER ?? "",
      "-s",
      service,
    ]);
  } catch {
    // Nothing to delete — treat as success.
  }
}
