import { z } from "zod";
import type { Capability } from "@jarvis/core";
import { AGENT_ROLES, AGENT_ROLE_IDS } from "./roles.js";
import type { AgentRuntime } from "./runtime.js";

function capability<TInput, TOutput>(def: Capability<TInput, TOutput>): Capability<TInput, TOutput> {
  return def;
}

export function createAgentCapabilities(runtime: AgentRuntime): Capability[] {
  const roleDescriptions = Object.values(AGENT_ROLES)
    .map((r) => `${r.id} (${r.description})`)
    .join("; ");

  return [
    capability({
      id: "agent.delegate",
      name: "Delegate to specialist agent",
      description: `Delegates a narrowly-scoped task to a specialist agent that runs in the background — returns immediately with a task id, does not block. Roles: ${roleDescriptions}`,
      provider: "jarvis-agents",
      riskLevel: "local_modification",
      inputSchema: z.object({
        role: z.enum(AGENT_ROLE_IDS),
        objective: z.string().describe("The specific, scoped task for this agent — not the whole conversation"),
        context: z.string().optional().describe("Any relevant background the agent needs, kept short"),
      }),
      outputSchema: z.unknown(),
      execute: ({ role, objective, context }, ctx) =>
        Promise.resolve(runtime.spawn({ role, objective, context, parentTaskId: ctx.taskId })),
    }),
    capability({
      id: "agent.status",
      name: "Check agent status",
      description: "Checks the status/result of a previously delegated agent task by its task id.",
      provider: "jarvis-agents",
      riskLevel: "read_safe",
      inputSchema: z.object({ agentTaskId: z.string() }),
      outputSchema: z.unknown(),
      execute: ({ agentTaskId }) => Promise.resolve(runtime.status(agentTaskId) ?? { error: "unknown agent task id" }),
    }),
    capability({
      id: "agent.list",
      name: "List active agents",
      description: "Lists currently running delegated agents.",
      provider: "jarvis-agents",
      riskLevel: "read_safe",
      inputSchema: z.object({}),
      outputSchema: z.array(z.unknown()),
      execute: () => Promise.resolve(runtime.listActive()),
    }),
    capability({
      id: "agent.cancel",
      name: "Cancel agent",
      description: "Cancels a running delegated agent by its task id.",
      provider: "jarvis-agents",
      riskLevel: "local_modification",
      inputSchema: z.object({ agentTaskId: z.string() }),
      outputSchema: z.boolean(),
      execute: ({ agentTaskId }) => Promise.resolve(runtime.cancel(agentTaskId)),
    }),
  ];
}
