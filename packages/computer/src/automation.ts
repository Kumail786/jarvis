import { isWindows, machineNoun, selectByPlatform } from "@jarvis/shared";
import { runPeekabooRaw } from "./peekaboo-client.js";
import { runWindowsAutomation } from "./windows-host.js";

interface AutomationEnvelope<T> {
  success: boolean;
  data: T | null;
  error?: { message: string; code?: string; details?: string };
}

/** Carries the backend's own error code so callers can branch on *why* something failed. */
export class AutomationError extends Error {
  readonly code: string;

  constructor(message: string, code: string) {
    super(message);
    this.name = "AutomationError";
    this.code = code;
  }
}

/**
 * How long a single automation call may take.
 *
 * Screenshots and app launches are the slow ones — a cold app can take seconds to put a
 * window on screen — while a window query answers in milliseconds. One generous ceiling is
 * enough: this exists to stop a hung UI wedging the agent forever, not to be precise.
 */
const DEFAULT_TIMEOUT_MS = 45_000;

/**
 * Runs one GUI automation command against whichever backend this platform has:
 * Peekaboo on macOS, the bundled PowerShell host on Windows.
 *
 * Both speak the same `{success, data, error}` envelope, which is the whole point — the
 * capability layer above never learns which platform it is on. The Windows host was written
 * to Peekaboo's protocol rather than the reverse, because Peekaboo is a third-party binary
 * whose interface we do not control.
 */
export async function runAutomation<T = unknown>(args: string[], timeoutMs = DEFAULT_TIMEOUT_MS): Promise<T> {
  let stdout: string;
  try {
    stdout = await selectByPlatform({
      darwin: () => runPeekabooRaw(args, timeoutMs),
      win32: () => runWindowsAutomation(args, timeoutMs),
    })();
  } catch (error) {
    throw new AutomationError(describeBackendFailure(error), "backend_unavailable");
  }

  let envelope: AutomationEnvelope<T>;
  try {
    envelope = JSON.parse(stdout) as AutomationEnvelope<T>;
  } catch {
    // A backend that printed something other than JSON is broken in a way the caller
    // cannot act on, but the first line of it is usually the actual reason.
    const firstLine = stdout.split("\n").find((line) => line.trim().length > 0) ?? "";
    throw new AutomationError(
      `The ${backendName()} automation backend returned output Jarvis could not read: ${firstLine.slice(0, 300)}`,
      "backend_protocol_error",
    );
  }

  if (!envelope.success) {
    throw new AutomationError(
      envelope.error?.message ?? "The automation command failed without saying why.",
      envelope.error?.code ?? "automation_failed",
    );
  }
  return envelope.data as T;
}

export function backendName(): string {
  return selectByPlatform({ darwin: "Peekaboo", win32: "PowerShell" });
}

/**
 * Turns "the backend would not start" into something a user can fix. This is the single
 * most likely first-run failure on either platform — Peekaboo not installed, or PowerShell
 * blocked — so it is worth more than a rethrown ENOENT.
 */
function describeBackendFailure(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (/ENOENT|not recognized|cannot find/i.test(message)) {
    return isWindows()
      ? `Jarvis could not run PowerShell, which it needs to control your ${machineNoun()}. ` +
          `Check that powershell.exe is on PATH (it ships with Windows). Original error: ${message}`
      : `Peekaboo is not installed, so Jarvis cannot control your ${machineNoun()}. ` +
          `Install it with \`brew install steipete/tap/peekaboo\`, or run \`jarvis setup\`.`;
  }
  return message;
}
