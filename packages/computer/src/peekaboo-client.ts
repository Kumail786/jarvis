import { execFile } from "node:child_process";

interface PeekabooEnvelope<T> {
  success: boolean;
  data: T | null;
  error?: { message: string; code?: string; details?: string };
}

function parseEnvelope<T>(stdout: string): PeekabooEnvelope<T> {
  return JSON.parse(stdout) as PeekabooEnvelope<T>;
}

/**
 * Low-level Peekaboo CLI runner (PLAN.md §6/§61 — the real macOS automation backend).
 * Peekaboo always prints a JSON envelope on stdout, even on failure, and exits 1 on
 * failure — so both branches below need to look at stdout, not just the exit code.
 *
 * Always passes --no-remote: Peekaboo's default "onDemand" bridge daemon reported
 * Accessibility as ungranted no matter how it was granted in System Settings (fresh
 * reboot, fresh process, confirmed-correct binary path — still blocked), while
 * --no-remote's direct local execution correctly saw the real grant immediately.
 * Whatever's wrong with the bridge daemon's own trust check, bypassing it works.
 */
export async function runPeekaboo<T = unknown>(args: string[]): Promise<T> {
  return new Promise((resolve, reject) => {
    execFile(
      "peekaboo",
      [...args, "--json", "--no-remote"],
      { maxBuffer: 20 * 1024 * 1024 },
      (execError, stdout) => {
        if (!stdout) {
          reject(execError ?? new Error("peekaboo produced no output"));
          return;
        }
        try {
          const envelope = parseEnvelope<T>(stdout);
          if (!envelope.success) {
            reject(new Error(envelope.error?.message ?? "peekaboo command failed"));
            return;
          }
          resolve(envelope.data as T);
        } catch (parseError) {
          reject(execError ?? parseError);
        }
      },
    );
  });
}
