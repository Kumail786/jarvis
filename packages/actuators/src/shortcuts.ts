import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ActuatorError, run } from "./exec.js";

/** Splits `shortcuts list` output into names, tolerating blank lines and CRLF. */
export function parseShortcutList(stdout: string): string[] {
  return stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

export interface ShortcutRunPaths {
  inputPath?: string;
  outputPath?: string;
}

/**
 * Builds the `shortcuts run` argv.
 *
 * The CLI takes file paths rather than a stdin stream, so {@link runShortcut} stages
 * the caller's input in a temp file and reads the result back from another — this
 * function is the pure part of that, so the flag order can be tested directly.
 */
export function buildShortcutRunArgs(name: string, paths: ShortcutRunPaths = {}): string[] {
  const args = ["run", name];
  if (paths.inputPath !== undefined) args.push("--input-path", paths.inputPath);
  if (paths.outputPath !== undefined) args.push("--output-path", paths.outputPath);
  return args;
}

export async function listShortcuts(): Promise<{ shortcuts: string[] }> {
  const result = await run("shortcuts", ["list"], { timeoutMs: 20_000 });
  if (result.exitCode !== 0) {
    throw new ActuatorError(
      `Could not list Shortcuts: ${result.stderr.trim() || "the shortcuts CLI returned an error."}`,
      "shortcuts_failed",
    );
  }
  return { shortcuts: parseShortcutList(result.stdout) };
}

export interface RunShortcutResult {
  name: string;
  output: string;
  /** stderr is surfaced separately so a shortcut that warns but succeeds is still readable. */
  stderr?: string;
}

export async function runShortcut(name: string, input?: string): Promise<RunShortcutResult> {
  const trimmedName = name.trim();
  if (trimmedName.length === 0) {
    throw new ActuatorError("A shortcut name is required.", "invalid_input");
  }

  const workDir = await mkdtemp(join(tmpdir(), "jarvis-shortcut-"));
  const outputPath = join(workDir, "output");
  try {
    const paths: ShortcutRunPaths = { outputPath };
    if (input !== undefined) {
      const inputPath = join(workDir, "input.txt");
      await writeFile(inputPath, input, "utf8");
      paths.inputPath = inputPath;
    }

    const result = await run("shortcuts", buildShortcutRunArgs(trimmedName, paths), { timeoutMs: 120_000 });
    if (result.exitCode !== 0) {
      const stderr = result.stderr.trim();
      if (/not found|no shortcut/i.test(stderr)) {
        throw new ActuatorError(
          `No shortcut named "${trimmedName}" exists. Call shortcuts.list first to see the exact names.`,
          "shortcut_not_found",
        );
      }
      throw new ActuatorError(
        stderr.length > 0
          ? `Shortcut "${trimmedName}" failed: ${stderr}`
          : `Shortcut "${trimmedName}" failed with exit code ${result.exitCode}.`,
        "shortcut_failed",
      );
    }

    const fileOutput = await readFile(outputPath, "utf8").catch(() => "");
    const output = fileOutput.length > 0 ? fileOutput : result.stdout;
    const stderr = result.stderr.trim();
    return { name: trimmedName, output: output.trim(), ...(stderr.length > 0 ? { stderr } : {}) };
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}
