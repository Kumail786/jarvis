import { spawn } from "node:child_process";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";

const execFileAsync = promisify(execFile);

export type ClaudeCodePermissionMode = "acceptEdits" | "auto" | "bypassPermissions" | "manual" | "plan";

export interface ClaudeCodeTaskOptions {
  permissionMode?: ClaudeCodePermissionMode;
  model?: string;
  onProgress?: (message: string) => void;
  signal?: AbortSignal;
  /**
   * Run in an isolated `git worktree` instead of `cwd` directly (PLAN.md §41 —
   * required whenever multiple coding agents might target the same repo
   * concurrently, so they never corrupt one shared working directory).
   */
  useWorktree?: boolean;
}

export interface ClaudeCodeTaskResult {
  resultText: string;
  sessionId: string;
  costUsd: number;
  isError: boolean;
  changedFiles: string[];
  gitDiff: string;
  /** Set when useWorktree was requested — the isolated checkout where changes live. */
  worktreePath?: string;
}

interface StreamAssistantMessage {
  type: "assistant";
  message: { content: Array<{ type: string; text?: string; name?: string; input?: unknown }> };
}

interface StreamResultMessage {
  type: "result";
  result: string;
  session_id: string;
  total_cost_usd: number;
  is_error: boolean;
}

interface StreamSystemMessage {
  type: "system";
  subtype: string;
  session_id?: string;
}

type StreamEvent = StreamAssistantMessage | StreamResultMessage | StreamSystemMessage | { type: string };

function describeAssistantEvent(event: StreamAssistantMessage): string | undefined {
  for (const block of event.message.content) {
    if (block.type === "text" && block.text) return block.text;
    if (block.type === "tool_use" && block.name) return `using tool: ${block.name}`;
  }
  return undefined;
}

async function createWorktree(repoPath: string): Promise<string> {
  const branch = `jarvis/${randomUUID().slice(0, 8)}`;
  const worktreePath = await mkdtemp(join(tmpdir(), "jarvis-worktree-"));
  await rm(worktreePath, { recursive: true, force: true }); // reserve a unique path, let `git worktree add` create it
  await execFileAsync("git", ["-C", repoPath, "worktree", "add", worktreePath, "-b", branch]);
  return worktreePath;
}

async function captureGitState(cwd: string): Promise<{ changedFiles: string[]; gitDiff: string }> {
  if (!existsSync(join(cwd, ".git"))) {
    return { changedFiles: [], gitDiff: "" };
  }
  try {
    const [statusResult, diffResult] = await Promise.all([
      execFileAsync("git", ["-C", cwd, "status", "--short"]),
      execFileAsync("git", ["-C", cwd, "diff"], { maxBuffer: 20 * 1024 * 1024 }),
    ]);
    const changedFiles = statusResult.stdout
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => line.replace(/^\S+\s+/, ""));
    return { changedFiles, gitDiff: diffResult.stdout };
  } catch {
    return { changedFiles: [], gitDiff: "" };
  }
}

/**
 * ClaudeCodeAgent (PLAN.md §8) — Jarvis's specialist coding worker. Claude Code is a
 * worker under the Supervisor, never the Supervisor itself: this class only ever
 * runs one delegated coding task at a time in a target directory and reports back
 * what changed, it never drives the overall conversation.
 */
export class ClaudeCodeAgent {
  async runTask(cwd: string, objective: string, options: ClaudeCodeTaskOptions = {}): Promise<ClaudeCodeTaskResult> {
    const worktreePath = options.useWorktree ? await createWorktree(cwd) : undefined;
    const runCwd = worktreePath ?? cwd;

    const args = [
      "-p",
      objective,
      "--output-format",
      "stream-json",
      "--verbose",
      "--permission-mode",
      options.permissionMode ?? "acceptEdits",
    ];
    if (options.model) args.push("--model", options.model);

    const child = spawn("claude", args, { cwd: runCwd });
    options.signal?.addEventListener("abort", () => child.kill("SIGTERM"));

    const rl = createInterface({ input: child.stdout });
    let finalResult: StreamResultMessage | undefined;

    rl.on("line", (line) => {
      if (!line.trim()) return;
      let event: StreamEvent;
      try {
        event = JSON.parse(line) as StreamEvent;
      } catch {
        return;
      }
      if (event.type === "assistant") {
        const description = describeAssistantEvent(event as StreamAssistantMessage);
        if (description) options.onProgress?.(description);
      } else if (event.type === "result") {
        finalResult = event as StreamResultMessage;
      }
    });

    const exitCode: number = await new Promise((resolve, reject) => {
      child.on("error", reject);
      child.on("close", (code) => resolve(code ?? 0));
    });

    if (!finalResult) {
      throw new Error(`Claude Code exited (code ${exitCode}) without producing a result`);
    }

    const { changedFiles, gitDiff } = await captureGitState(runCwd);

    return {
      resultText: finalResult.result,
      sessionId: finalResult.session_id,
      costUsd: finalResult.total_cost_usd,
      isError: finalResult.is_error,
      changedFiles,
      gitDiff,
      ...(worktreePath ? { worktreePath } : {}),
    };
  }
}
