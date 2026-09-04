import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { selectByPlatform } from "@jarvis/shared";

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
 * The shell a command is handed to, and the name the user's own dotfiles are loaded from.
 *
 * `zsh -lc` on macOS is a *login* shell on purpose: the command the user asks for usually
 * assumes their PATH, aliases, and version managers (nvm, pyenv, rbenv) are present, and a
 * non-login shell has none of that. `powershell.exe` is the Windows equivalent — Windows
 * PowerShell 5.1 rather than pwsh, because it is guaranteed to exist. `-NoProfile` is
 * deliberately *not* passed for the same reason zsh gets `-l`.
 */
function shellInvocation(command: string): { file: string; args: string[] } {
  return selectByPlatform({
    darwin: { file: "/bin/zsh", args: ["-lc", command] },
    win32: { file: "powershell.exe", args: ["-NoLogo", "-NonInteractive", "-Command", command] },
  });
}

/** The shell's name, for the capability description the model reads. */
export function shellName(): string {
  return selectByPlatform({ darwin: "zsh", win32: "PowerShell" });
}

/**
 * Generic shell escape hatch (PLAN.md §54 — "shell/process control"). Everything
 * that has a specific typed capability (filesystem, processes, desktop apps) should use
 * that instead — this exists for the long tail nothing else covers, which is why
 * it carries a stricter risk tier than the specific capabilities around it.
 */
export async function executeShell(command: string, options: ShellOptions = {}): Promise<ShellResult> {
  const { file, args } = shellInvocation(command);
  try {
    const { stdout, stderr } = await execFileAsync(file, args, {
      cwd: options.cwd,
      timeout: options.timeoutMs ?? 30_000,
      maxBuffer: 10 * 1024 * 1024,
      windowsHide: true,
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
