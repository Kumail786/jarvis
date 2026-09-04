import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { isWindows, machineNoun } from "@jarvis/shared";

const execFileAsync = promisify(execFile);

export interface ProcessResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export interface RunOptions {
  timeoutMs?: number;
  /** Written to the child's stdin, which is then closed. Omit to give the child an empty stdin. */
  stdin?: string;
}

/** Thrown by every actuator instead of leaking a raw `osascript`/CLI stderr dump to the caller. */
export class ActuatorError extends Error {
  readonly code: string;

  constructor(message: string, code: string) {
    super(message);
    this.name = "ActuatorError";
    this.code = code;
  }
}

/**
 * Runs a binary without a shell and never rejects: callers decide what a non-zero
 * exit means, because for the actuators an error string is usually more useful
 * translated into an actionable message than rethrown verbatim.
 */
export async function run(file: string, args: string[], options: RunOptions = {}): Promise<ProcessResult> {
  if (options.stdin !== undefined) {
    return runWithStdin(file, args, options.stdin, options.timeoutMs ?? 30_000);
  }
  const timeoutMs = options.timeoutMs ?? 30_000;
  try {
    const { stdout, stderr } = await execFileAsync(file, args, {
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
    });
    return { stdout, stderr, exitCode: 0 };
  } catch (error) {
    const err = error as { stdout?: string; stderr?: string; code?: number | string; killed?: boolean };
    if (err.code === "ENOENT") {
      throw new ActuatorError(
        `The \`${file}\` command is not available on this ${machineNoun()}, so this action cannot run.`,
        "command_not_found",
      );
    }
    // A killed child means the timeout fired, and it reports no stderr at all — without
    // this the caller would get "failed for an unknown reason" for the most common
    // real-world stall (the app put up a dialog and is waiting on a human).
    const stderr =
      (err.stderr ?? "").trim().length > 0
        ? (err.stderr ?? "")
        : err.killed === true
          ? `Timed out after ${timeoutMs}ms.`
          : error instanceof Error
            ? error.message
            : String(error);
    return {
      stdout: err.stdout ?? "",
      stderr,
      exitCode: typeof err.code === "number" ? err.code : 1,
    };
  }
}

function runWithStdin(file: string, args: string[], stdin: string, timeoutMs: number): Promise<ProcessResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let settled = false;

    const timer = setTimeout(() => {
      child.kill("SIGKILL");
    }, timeoutMs);

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", (error: NodeJS.ErrnoException) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error.code === "ENOENT") {
        reject(
          new ActuatorError(
            `The \`${file}\` command is not available on this Mac, so this action cannot run.`,
            "command_not_found",
          ),
        );
        return;
      }
      reject(error);
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ stdout, stderr, exitCode: code ?? 1 });
    });

    child.stdin.on("error", () => {
      // The child may exit before reading stdin; that shows up on `close` instead.
    });
    child.stdin.end(stdin);
  });
}

/**
 * True when a process with exactly this name is running.
 *
 * `pgrep` on macOS rather than System Events, so that "is Music open?" never triggers an
 * Automation permission prompt — the tier-1 promise is a sub-second answer with no dialog.
 * `tasklist` on Windows rather than a PowerShell `Get-Process`, for the same reason in a
 * different currency: it is a plain executable that answers in ~30ms, where spawning
 * PowerShell would cost the better part of a second before it did any work.
 */
export async function isProcessRunning(processName: string): Promise<boolean> {
  if (isWindows()) {
    const image = processName.toLowerCase().endsWith(".exe") ? processName : `${processName}.exe`;
    // /NH drops the header row; a filter that matches nothing still exits 0 and prints an
    // "INFO: No tasks" line, so the image name has to be looked for in the output rather
    // than inferred from the exit code.
    const result = await run("tasklist", ["/FI", `IMAGENAME eq ${image}`, "/NH"], { timeoutMs: 5_000 });
    return result.exitCode === 0 && result.stdout.toLowerCase().includes(image.toLowerCase());
  }
  const result = await run("pgrep", ["-x", processName], { timeoutMs: 5_000 });
  return result.exitCode === 0 && result.stdout.trim().length > 0;
}

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
