import { z } from "zod";
import type { Capability } from "@jarvis/core";
import { SkillRegistry } from "./registry.js";

function capability<TInput, TOutput>(def: Capability<TInput, TOutput>): Capability<TInput, TOutput> {
  return def;
}

/**
 * Skills as data the agent reads, not a separate execution path.
 *
 * The old `skill.run` spawned a scoped Worker to follow the steps — a second reasoning
 * loop underneath the first. The agent is now the executor, so a taught skill is simply
 * a procedure it looks up and carries out with its ordinary tools, which also means each
 * step goes through the normal permission callback instead of a parallel one.
 */
export function createSkillCapabilities(registry: SkillRegistry): Capability[] {
  return [
    capability({
      id: "skill.list",
      name: "List taught skills",
      description:
        "Lists every taught skill with its trigger phrases and description. Check this when a request sounds like a routine the user has taught before.",
      provider: "jarvis-skills",
      riskLevel: "read_safe",
      inputSchema: z.object({}),
      outputSchema: z.array(z.unknown()),
      execute: () =>
        Promise.resolve(
          registry.list().map((skill) => ({
            name: skill.name,
            description: skill.description,
            triggerExamples: skill.triggerExamples,
          })),
        ),
    }),
    capability({
      id: "skill.get",
      name: "Read a taught skill",
      description:
        "Returns a taught skill's full steps and verification criteria by exact name. Call this after skill.list when you intend to carry the procedure out, then perform the steps yourself.",
      provider: "jarvis-skills",
      riskLevel: "read_safe",
      inputSchema: z.object({ name: z.string() }),
      outputSchema: z.unknown(),
      execute: ({ name }) => {
        const skill = registry.get(name);
        if (!skill) {
          throw new Error(`Unknown skill: "${name}". Call skill.list to see available skills.`);
        }
        return Promise.resolve(skill);
      },
    }),
    capability({
      id: "skill.create",
      name: "Teach a new skill",
      description:
        'Saves a new reusable procedure. Use when the user teaches a repeatable process (e.g. "whenever I say deploy staging, do these steps").',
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
  ];
}
