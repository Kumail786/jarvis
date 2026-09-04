import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/**
 * Windows PowerShell 5.1, deliberately — not PowerShell 7 (`pwsh`).
 *
 * Two reasons, both load-bearing. It ships with every supported Windows, so nothing has
 * to be installed before Jarvis can drive the machine. And PowerShell 7 dropped the
 * implicit WinRT projection that `Windows.Media.Control` (now-playing) and
 * `Windows.UI.Notifications` (reminder toasts) are reached through — on 7 those need a
 * separate interop package, on 5.1 they just work. The scripts here are written to 5.1's
 * dialect for that reason: no `??`, no ternaries, no `&&`.
 */
export const POWERSHELL = "powershell.exe";

const BASE_ARGS = ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass"];

export interface PowerShellResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export interface PowerShellOptions {
  timeoutMs?: number;
  cwd?: string;
  maxBufferBytes?: number;
}

/**
 * PowerShell 5.1 writes stdout in the console's OEM code page, which mangles every
 * non-ASCII character on the way out (and JSON with a Ø in it stops parsing). Forcing
 * UTF-8 on both streams from inside the script is the only place this can be fixed —
 * the parent process cannot change the child's encoding after the fact.
 */
const UTF8_PREAMBLE =
  "$OutputEncoding = [Console]::OutputEncoding = [Console]::InputEncoding = " +
  "New-Object System.Text.UTF8Encoding $false; $ErrorActionPreference = 'Stop'; ";

/**
 * Encodes a script as UTF-16LE base64 for `-EncodedCommand`.
 *
 * Quoting a script through `cmd.exe`-flavoured argv escaping is a losing game — a
 * script containing both quote styles, a `$`, and a newline cannot be passed reliably
 * any other way. Encoding sidesteps the shell entirely.
 */
export function encodePowerShellCommand(script: string): string {
  return Buffer.from(UTF8_PREAMBLE + script, "utf16le").toString("base64");
}

/** Runs an inline script and never rejects — callers decide what a non-zero exit means. */
export async function runPowerShell(script: string, options: PowerShellOptions = {}): Promise<PowerShellResult> {
  const args = [...BASE_ARGS, "-EncodedCommand", encodePowerShellCommand(script)];
  return runPowerShellArgs(args, options);
}

/** Runs a `.ps1` file. Used for the automation host, which is far too large to encode into argv. */
export async function runPowerShellFile(
  scriptPath: string,
  scriptArgs: string[],
  options: PowerShellOptions = {},
): Promise<PowerShellResult> {
  const args = [...BASE_ARGS, "-File", scriptPath, ...scriptArgs];
  return runPowerShellArgs(args, options);
}

/**
 * The environment every PowerShell child is guaranteed to see.
 *
 * Jarvis does not control who launches it — a terminal, the desktop app, a service wrapper,
 * a test runner — and those do not all pass a complete environment down. A Vitest worker's
 * child process turned out to have no `LOCALAPPDATA` at all, which broke a helper that used
 * it to locate a cache directory. Worse, `Add-Type` needs a writable temp directory: without
 * `TEMP` the .NET compiler falls back to `C:\WINDOWS` and fails with an access-denied error
 * that has nothing to do with the actual problem.
 *
 * So the two paths that must exist are reconstructed from the user profile when absent,
 * rather than each caller having to be defensive about them.
 */
function childEnvironment(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  const profile = env["USERPROFILE"] ?? env["HOMEDRIVE"] ?? "";
  if (!env["LOCALAPPDATA"]?.trim() && profile) {
    env["LOCALAPPDATA"] = `${profile}\\AppData\\Local`;
  }
  if (!env["TEMP"]?.trim()) {
    env["TEMP"] = env["TMP"]?.trim() || (env["LOCALAPPDATA"] ? `${env["LOCALAPPDATA"]}\\Temp` : "");
  }
  if (!env["TMP"]?.trim() && env["TEMP"]) {
    env["TMP"] = env["TEMP"];
  }
  return env;
}

async function runPowerShellArgs(args: string[], options: PowerShellOptions): Promise<PowerShellResult> {
  try {
    const { stdout, stderr } = await execFileAsync(POWERSHELL, args, {
      timeout: options.timeoutMs ?? 30_000,
      maxBuffer: options.maxBufferBytes ?? 32 * 1024 * 1024,
      encoding: "utf8",
      windowsHide: true,
      env: childEnvironment(),
      ...(options.cwd ? { cwd: options.cwd } : {}),
    });
    return { stdout, stderr, exitCode: 0 };
  } catch (error) {
    const err = error as { stdout?: string; stderr?: string; code?: number | string; killed?: boolean };
    const timedOut = err.killed === true;
    return {
      stdout: err.stdout ?? "",
      stderr: timedOut
        ? `PowerShell timed out after ${options.timeoutMs ?? 30_000}ms.`
        : (err.stderr ?? (error instanceof Error ? error.message : String(error))),
      exitCode: typeof err.code === "number" ? err.code : 1,
    };
  }
}

/**
 * Runs a script with a value on stdin, so secrets never appear in a command line other
 * processes can read (`Get-CimInstance Win32_Process` exposes argv to any local user).
 */
export function runPowerShellWithInputSync(script: string, input: string, timeoutMs = 15_000): PowerShellResult {
  const args = [...BASE_ARGS, "-EncodedCommand", encodePowerShellCommand(script)];
  try {
    const stdout = execFileSync(POWERSHELL, args, {
      input,
      encoding: "utf8",
      timeout: timeoutMs,
      windowsHide: true,
      env: childEnvironment(),
      stdio: ["pipe", "pipe", "pipe"],
    });
    return { stdout, stderr: "", exitCode: 0 };
  } catch (error) {
    const err = error as { stdout?: string; stderr?: string; status?: number };
    return {
      stdout: err.stdout ?? "",
      stderr: err.stderr ?? (error instanceof Error ? error.message : String(error)),
      exitCode: typeof err.status === "number" ? err.status : 1,
    };
  }
}

/** Async form of {@link runPowerShellWithInputSync}. */
export async function runPowerShellWithInput(
  script: string,
  input: string,
  timeoutMs = 15_000,
): Promise<PowerShellResult> {
  const { spawn } = await import("node:child_process");
  const args = [...BASE_ARGS, "-EncodedCommand", encodePowerShellCommand(script)];
  return new Promise((resolve) => {
    const child = spawn(POWERSHELL, args, {
      windowsHide: true,
      env: childEnvironment(),
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ stdout, stderr: error.message, exitCode: 1 });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ stdout, stderr, exitCode: code ?? 1 });
    });
    child.stdin.on("error", () => {
      // The child can exit before reading stdin; `close` reports the real outcome.
    });
    child.stdin.end(input);
  });
}
