import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface ShellResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export interface ShellOptions {
  cwd?: string;
  timeoutMs?: number;
}

/**
 * Generic shell escape hatch (PLAN.md §54 — "shell/process control"). Everything
 * that has a specific typed capability (filesystem, processes, mac apps) should use
 * that instead — this exists for the long tail nothing else covers, which is why
 * it carries a stricter risk tier than the specific capabilities around it.
 */
export async function executeShell(command: string, options: ShellOptions = {}): Promise<ShellResult> {
  try {
    const { stdout, stderr } = await execFileAsync("/bin/zsh", ["-lc", command], {
      cwd: options.cwd,
      timeout: options.timeoutMs ?? 30_000,
      maxBuffer: 10 * 1024 * 1024,
    });
    return { stdout, stderr, exitCode: 0 };
  } catch (error) {
    const err = error as { stdout?: string; stderr?: string; code?: number };
    return {
      stdout: err.stdout ?? "",
      stderr: err.stderr ?? (error instanceof Error ? error.message : String(error)),
      exitCode: typeof err.code === "number" ? err.code : 1,
    };
  }
}
