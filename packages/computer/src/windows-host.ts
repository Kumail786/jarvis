import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runPowerShellFile } from "@jarvis/shared";

/**
 * Resolved from this module rather than the process's cwd, because the daemon is started
 * from wherever the user happened to be — `jarvis start` from a home directory, or the
 * desktop app from its own bundle. `dist/windows-host.js` sits one level below the package
 * root, which is where `scripts/` lives.
 */
function hostScriptPath(): string {
  return join(dirname(fileURLToPath(import.meta.url)), "..", "scripts", "jarvis-automation.ps1");
}

/**
 * Arguments are handed over as base64 JSON rather than as argv.
 *
 * A window title, a search query, or a line of text to type is arbitrary user input, and it
 * has to survive Node's Windows argv quoting *and* PowerShell's own parameter binding to
 * arrive intact. Quotes and ampersands do not reliably make it through both. Base64 makes
 * the transport opaque to every layer in between, which removes a whole category of bug for
 * the cost of one encode.
 */
export async function runWindowsAutomation(args: string[], timeoutMs: number): Promise<string> {
  const scriptPath = hostScriptPath();
  if (!existsSync(scriptPath)) {
    throw new Error(
      `Jarvis's Windows automation host is missing (expected it at ${scriptPath}). ` +
        `Reinstall or re-pull the repo — this file ships with @jarvis/computer.`,
    );
  }
  const payload = Buffer.from(JSON.stringify({ argv: args }), "utf8").toString("base64");
  const result = await runPowerShellFile(scriptPath, ["-Payload", payload], {
    timeoutMs,
    maxBufferBytes: 64 * 1024 * 1024,
  });

  if (!result.stdout.trim()) {
    throw new Error(
      result.stderr.trim().length > 0
        ? `The Windows automation host failed before it could answer: ${result.stderr.trim()}`
        : "The Windows automation host produced no output.",
    );
  }
  return result.stdout;
}
