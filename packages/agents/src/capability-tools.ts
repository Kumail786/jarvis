import { createSdkMcpServer, tool } from "@anthropic-ai/claude-agent-sdk";
import { ZodObject, type ZodRawShape } from "zod";
import type { CapabilityRegistry } from "@jarvis/capabilities";
import type { Capability, RiskLevel } from "@jarvis/core";
import type { Logger } from "@jarvis/shared";

/** MCP tool names allow [A-Za-z0-9_-]; capability ids use dots. */
function toToolName(capabilityId: string): string {
  return capabilityId.replace(/\./g, "_");
}

/**
 * The Agent SDK prefixes every in-process MCP tool with `mcp__<server>__`, so this
 * is the name the model calls and the name `canUseTool` is handed.
 */
export function toolNameFor(serverName: string, capabilityId: string): string {
  return `mcp__${serverName}__${toToolName(capabilityId)}`;
}

export interface CapabilityToolEntry {
  capability: Capability;
  riskLevel: RiskLevel;
}

/** Lets the permission callback recover a capability (and its risk tier) from the tool name the model used. */
export type CapabilityToolIndex = ReadonlyMap<string, CapabilityToolEntry>;

export interface CapabilityToolsResult {
  server: ReturnType<typeof createSdkMcpServer>;
  index: CapabilityToolIndex;
  serverName: string;
}

/**
 * Every capability is `z.object({...})`, so the raw shape is what `tool()` wants.
 * A non-object schema has no shape to expose and would be silently untyped to the
 * model, so it's rejected loudly rather than registered as a tool taking `{}`.
 */
function rawShapeOf(capability: Capability): ZodRawShape {
  const schema = capability.inputSchema;
  if (schema instanceof ZodObject) {
    return schema.shape as ZodRawShape;
  }
  throw new Error(
    `Capability "${capability.id}" has a non-object input schema; only z.object(...) can be exposed as an SDK tool.`,
  );
}

export interface CreateCapabilityToolsOptions {
  registry: CapabilityRegistry;
  logger: Logger;
  serverName?: string;
  /** Capability ids to leave out — e.g. MCP passthroughs the Agent SDK already connects to itself. */
  exclude?: (capability: Capability) => boolean;
  /** Resolves the task id recorded against each tool call, so activity still lands on a Task. */
  currentTaskId: () => string;
}

/**
 * Exposes the CapabilityRegistry to the Claude Agent SDK as an in-process MCP server.
 *
 * This is the seam of the whole re-architecture: capability *definitions* (typed
 * schemas, handlers, risk tiers) are kept, while the hand-rolled reasoning loop that
 * used to call them is replaced by the SDK's harness. Nothing here decides *whether*
 * a call is allowed — that stays with the permission callback (see policy.ts), so the
 * risk tier still gates execution exactly as it did under the old gateway.
 */
export function createCapabilityTools(options: CreateCapabilityToolsOptions): CapabilityToolsResult {
  const { registry, logger, exclude, currentTaskId } = options;
  const serverName = options.serverName ?? "jarvis";
  const index = new Map<string, CapabilityToolEntry>();

  const tools = registry
    .list()
    .filter((capability) => !exclude?.(capability))
    .map((capability) => {
      index.set(toolNameFor(serverName, capability.id), {
        capability,
        riskLevel: capability.riskLevel,
      });

      return tool(
        toToolName(capability.id),
        capability.description,
        rawShapeOf(capability),
        async (args) => {
          try {
            const output = await registry.execute(capability.id, args, {
              taskId: currentTaskId(),
              logger,
            });

            // A capability that produced an image gets to say so, and its bytes go back as
            // an image block rather than as base64 inside a text block. This is not a
            // formatting preference: a model cannot see base64 text, so before this the
            // agent was driving the GUI blind — taking a screenshot, receiving ~400,000
            // characters it could not interpret, and clicking on guesswork. It then had to
            // spend a second round trip calling Read on the file path to actually look at
            // the thing it had just captured.
            const presented = capability.presentImage?.(output);
            if (presented) {
              return {
                content: [
                  {
                    type: "image" as const,
                    data: presented.image.base64,
                    mimeType: presented.image.mimeType,
                  },
                  { type: "text" as const, text: JSON.stringify(presented.text ?? null) },
                ],
              };
            }

            return {
              content: [{ type: "text" as const, text: JSON.stringify(output ?? null) }],
            };
          } catch (error) {
            // Surfaced as tool content rather than thrown: the model should see the
            // failure and adapt, which it can't do if the SDK turns it into a crash.
            const message = error instanceof Error ? error.message : String(error);
            return {
              content: [{ type: "text" as const, text: `Error: ${message}` }],
              isError: true,
            };
          }
        },
        {
          annotations: {
            readOnlyHint: capability.riskLevel === "read_safe",
            destructiveHint: capability.riskLevel === "dangerous",
          },
        },
      );
    });

  return {
    server: createSdkMcpServer({ name: serverName, version: "0.1.0", tools }),
    index,
    serverName,
  };
}
