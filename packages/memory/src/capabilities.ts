import { z } from "zod";
import type { Capability } from "@jarvis/core";
import { MemoryStore } from "./store.js";
import { MEMORY_TYPES } from "./types.js";

function capability<TInput, TOutput>(def: Capability<TInput, TOutput>): Capability<TInput, TOutput> {
  return def;
}

export function createMemoryCapabilities(store: MemoryStore): Capability[] {
  return [
    capability({
      id: "memory.remember",
      name: "Remember something",
      description: "Stores a fact, preference, or decision for later recall — use when the user says to remember something or shares durable information worth keeping.",
      provider: "memory",
      riskLevel: "local_modification",
      inputSchema: z.object({
        content: z.string(),
        type: z.enum(MEMORY_TYPES),
        confidence: z.number().min(0).max(1).optional(),
      }),
      outputSchema: z.unknown(),
      execute: ({ content, type, confidence }) =>
        Promise.resolve(store.remember({ content, type, confidence, source: "user_conversation" })),
    }),
    capability({
      id: "memory.recall",
      name: "Recall memory",
      description: "Searches remembered facts/preferences/episodes relevant to a query.",
      provider: "memory",
      riskLevel: "read_safe",
      inputSchema: z.object({
        query: z.string().optional(),
        type: z.enum(MEMORY_TYPES).optional(),
        limit: z.number().optional(),
      }),
      outputSchema: z.array(z.unknown()),
      execute: (options) => Promise.resolve(store.recall(options)),
    }),
    capability({
      id: "memory.forget",
      name: "Forget memory",
      description: "Deletes a specific remembered item by id.",
      provider: "memory",
      riskLevel: "local_modification",
      inputSchema: z.object({ id: z.string() }),
      outputSchema: z.boolean(),
      execute: ({ id }) => Promise.resolve(store.forget(id)),
    }),
    capability({
      id: "memory.clear",
      name: "Clear memory",
      description:
        'Permanently deletes everything remembered about the user, or everything of one type. Use only when the user explicitly asks to wipe memory ("forget everything", "clear your memory"). Cannot be undone. To remove a single item use memory.forget instead.',
      provider: "memory",
      // Unrecoverable and easy to ask for by accident, so it always confirms.
      riskLevel: "dangerous",
      inputSchema: z.object({
        type: z.enum(MEMORY_TYPES).optional().describe("Limit the wipe to one kind of memory; omit to clear all"),
      }),
      outputSchema: z.object({ removed: z.number() }),
      execute: ({ type }) => Promise.resolve({ removed: store.clear(type) }),
    }),
  ];
}
