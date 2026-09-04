import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

function account(): string {
  return process.env["USER"] ?? "";
}

/**
 * macOS Keychain, via the `security` CLI (PLAN.md §25 — secrets live in the OS
 * credential store, never in files or env vars, never logged). The value only exists in
 * this process's memory for the duration of the call that needs it.
 */
export function readSecretSync(service: string): string | undefined {
  try {
    const value = execFileSync("security", ["find-generic-password", "-a", account(), "-s", service, "-w"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return value || undefined;
  } catch {
    return undefined;
  }
}

export async function readSecret(service: string): Promise<string> {
  const { stdout } = await execFileAsync("security", [
    "find-generic-password",
    "-a",
    account(),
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

/** `-U` updates in place rather than failing with a duplicate-item error on re-run. */
export async function writeSecret(service: string, value: string): Promise<void> {
  await execFileAsync("security", [
    "add-generic-password",
    "-a",
    account(),
    "-s",
    service,
    "-w",
    value,
    "-U",
  ]);
}

export async function deleteSecret(service: string): Promise<void> {
  try {
    await execFileAsync("security", ["delete-generic-password", "-a", account(), "-s", service]);
  } catch {
    // Nothing to delete — treat as success.
  }
}
