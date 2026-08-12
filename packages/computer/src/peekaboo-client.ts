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
 */
export async function runPeekaboo<T = unknown>(args: string[]): Promise<T> {
  return new Promise((resolve, reject) => {
    execFile(
      "peekaboo",
      [...args, "--json"],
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
