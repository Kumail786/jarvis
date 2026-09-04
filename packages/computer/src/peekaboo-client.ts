import { execFile } from "node:child_process";

/**
 * Low-level Peekaboo CLI runner — the macOS automation backend (PLAN.md §6/§61).
 * Peekaboo always prints a JSON envelope on stdout, even on failure, and exits 1 on
 * failure — so both branches below need to look at stdout, not just the exit code.
 *
 * Always passes --no-remote: Peekaboo's default "onDemand" bridge daemon reported
 * Accessibility as ungranted no matter how it was granted in System Settings (fresh
 * reboot, fresh process, confirmed-correct binary path — still blocked), while
 * --no-remote's direct local execution correctly saw the real grant immediately.
 * Whatever's wrong with the bridge daemon's own trust check, bypassing it works.
 */
export async function runPeekabooRaw(args: string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      "peekaboo",
      [...args, "--json", "--no-remote"],
      { maxBuffer: 20 * 1024 * 1024, timeout: timeoutMs },
      (execError, stdout) => {
        if (!stdout) {
          reject(execError ?? new Error("peekaboo produced no output"));
          return;
        }
        resolve(stdout);
      },
    );
  });
}
