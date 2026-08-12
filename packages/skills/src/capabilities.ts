import { z } from "zod";
import type { Capability } from "@jarvis/core";
import type { AgentRuntime } from "@jarvis/agents";
import { SkillRegistry } from "./registry.js";

function capability<TInput, TOutput>(def: Capability<TInput, TOutput>): Capability<TInput, TOutput> {
  return def;
}

export function createSkillCapabilities(registry: SkillRegistry, agentRuntime: AgentRuntime): Capability[] {
  return [
    capability({
      id: "skill.list",
      name: "List taught skills",
      description: "Lists every taught skill/procedure with its trigger examples and description.",
      provider: "jarvis-skills",
      riskLevel: "read_safe",
      inputSchema: z.object({}),
      outputSchema: z.array(z.unknown()),
      execute: () => Promise.resolve(registry.list()),
    }),
    capability({
      id: "skill.create",
      name: "Teach a new skill",
      description:
        'Saves a new reusable skill/procedure. Use when the user teaches Jarvis a repeatable process (e.g. "whenever I say deploy staging, do these steps").',
      provider: "jarvis-skills",
      riskLevel: "local_modification",
      inputSchema: z.object({
        name: z.string(),
        description: z.string(),
        triggerExamples: z.array(z.string()),
        steps: z.array(z.string()),
        verification: z.string().optional(),
      }),
      outputSchema: z.unknown(),
      execute: (input) => Promise.resolve(registry.create(input)),
    }),
    capability({
      id: "skill.run",
      name: "Run a taught skill",
      description:
        "Runs a previously taught skill by exact name, optionally with parameters. Executes via a scoped worker agent in the background — still fully subject to normal permission checks per step.",
      provider: "jarvis-skills",
      riskLevel: "local_modification",
      inputSchema: z.object({ name: z.string(), parameters: z.record(z.string(), z.string()).optional() }),
      outputSchema: z.unknown(),
      execute: ({ name, parameters }, ctx) => {
        const skill = registry.get(name);
        if (!skill) {
          throw new Error(`Unknown skill: "${name}". Call skill.list to see available skills.`);
        }
        const objective = [
          `Execute the taught skill "${skill.name}": ${skill.description}`,
          "Steps:",
          ...skill.steps.map((step, index) => `${index + 1}. ${step}`),
          parameters ? `Parameters provided: ${JSON.stringify(parameters)}` : undefined,
          skill.verification ? `Verify success by: ${skill.verification}` : undefined,
        ]
          .filter(Boolean)
          .join("\n");
        return Promise.resolve(agentRuntime.spawn({ role: "general_worker", objective, parentTaskId: ctx.taskId }));
      },
    }),
  ];
}
