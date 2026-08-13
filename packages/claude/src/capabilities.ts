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
        "Delegates a task to Claude Code in a target directory. Claude Code keeps its own full native tools plus whatever MCP servers are connected on the user's account (Linear, GitHub, etc.) — this is how Jarvis reaches integrations it has no dedicated capability for. Set useWorktree when another coding agent might be working in the same repo at the same time. Set permissionMode to 'bypassPermissions' for read-only investigative work (checking Linear/GitHub/etc, no file changes expected) so Claude Code's own internal tool-permission prompts don't block it — never use bypassPermissions when the objective involves writing/deleting files or anything consequential.",
      provider: "claude-code-cli",
      riskLevel: "local_modification",
      inputSchema: z.object({
        cwd: z.string().describe("Absolute path to the repository/working directory"),
        objective: z.string().describe("What Claude Code should do"),
        useWorktree: z.boolean().optional().describe("Isolate this run in its own git worktree/branch"),
        permissionMode: z
          .enum(["acceptEdits", "bypassPermissions", "plan"])
          .optional()
          .describe("'acceptEdits' (default) for code changes; 'bypassPermissions' only for read-only lookups via MCP/tools; 'plan' to have it propose without acting"),
      }),
      outputSchema: z.unknown(),
      execute: ({ cwd, objective, useWorktree, permissionMode }, ctx) =>
        agent.runTask(cwd, objective, {
          onProgress: (message) => ctx.logger.info(message),
          signal: ctx.signal,
          useWorktree,
          ...(permissionMode ? { permissionMode } : {}),
        }),
    }),
  ];
}
