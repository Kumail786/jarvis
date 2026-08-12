import { z } from "zod";
import type { Capability } from "@jarvis/core";
import { ClaudeCodeAgent } from "./claude-code-agent.js";

function capability<TInput, TOutput>(def: Capability<TInput, TOutput>): Capability<TInput, TOutput> {
  return def;
}

export function createClaudeCapabilities(agent: ClaudeCodeAgent): Capability[] {
  return [
    capability({
      id: "claude.run_task",
      name: "Delegate to Claude Code",
      description:
        "Delegates a coding task to Claude Code in a target repository/directory: it inspects the repo, makes the requested change or investigation, and reports back what changed. Set useWorktree when another coding agent might be working in the same repo at the same time.",
      provider: "claude-code-cli",
      riskLevel: "local_modification",
      inputSchema: z.object({
        cwd: z.string().describe("Absolute path to the repository/working directory"),
        objective: z.string().describe("What Claude Code should do"),
        useWorktree: z.boolean().optional().describe("Isolate this run in its own git worktree/branch"),
      }),
      outputSchema: z.unknown(),
      execute: ({ cwd, objective, useWorktree }, ctx) =>
        agent.runTask(cwd, objective, {
          onProgress: (message) => ctx.logger.info(message),
          signal: ctx.signal,
          useWorktree,
        }),
    }),
  ];
}
