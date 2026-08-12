import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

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
