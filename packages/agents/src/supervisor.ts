import { randomUUID } from "node:crypto";
import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import { runClaudePrint } from "@jarvis/claude";
import type { CapabilityRegistry } from "@jarvis/capabilities";
import type { PermissionGateway } from "@jarvis/permissions";
import type { TaskManager } from "@jarvis/tasks";
import type { EventBus } from "@jarvis/events";
import type { Logger } from "@jarvis/shared";
import type { MemoryStore } from "@jarvis/memory";

const DECISION_SCHEMA = z.object({
  action: z.enum(["call_capability", "respond", "ask_user"]),
  capabilityId: z.string().optional(),
  input: z.record(z.string(), z.unknown()).optional(),
  message: z.string().optional(),
  reasoning: z.string().optional(),
});

type Decision = z.infer<typeof DECISION_SCHEMA>;

const DECISION_JSON_SCHEMA = zodToJsonSchema(DECISION_SCHEMA);

// See the identical note in worker.ts — raised after a real multi-step delegation
// scenario (Linear read + Slack navigation) ran out of budget.
const MAX_ITERATIONS = 18;
const MAX_TOOL_RESULT_CHARS = 3000;

function buildSystemPrompt(registry: CapabilityRegistry, memoryContext: string): string {
  const capabilityList = registry
    .describeAll()
    .map(
      (c) =>
        `- ${c.id} (risk: ${c.riskLevel}): ${c.description} — input schema: ${JSON.stringify(c.inputJsonSchema)}`,
    )
    .join("\n");

  return `You are Jarvis, a general-purpose AI operator for the user's Mac (not just a coding assistant).
${memoryContext}

You accomplish requests by choosing and calling capabilities from the list below — you operate
through capabilities, never hard-coded workflows, and you never claim an action happened without
actually calling the capability for it. Verify outcomes; don't assume a call worked.

On every turn, respond with exactly one JSON decision matching the provided schema:
- action "call_capability": call exactly one capability (by its exact id) with valid input to make progress.
- action "respond": you have enough information to give the user a final natural-language answer. Put it in "message".
- action "ask_user": you genuinely need clarification before proceeding (ambiguous or consequential). Put the question in "message".

Available capabilities:
${capabilityList}

Rules:
- Only call capability ids from the list above, exactly as written.
- Prefer the fewest steps that accomplish the request.
- After a tool result comes back, decide the next action based on what actually happened.
- If a capability call fails or is denied, adapt the plan or explain the blocker — don't repeat the same failing call.`;
}

export interface SupervisorDeps {
  registry: CapabilityRegistry;
  permissions: PermissionGateway;
  tasks: TaskManager;
  events: EventBus;
  logger: Logger;
  /** Claude model used for the Supervisor's own reasoning — cheap/fast by default. */
  model?: string;
  /** Optional — when present, relevant memory is injected per turn and episodes are recorded on completion (§26-27). */
  memory?: MemoryStore;
}

/**
 * The Jarvis Supervisor (PLAN.md §3) — the brain. Runs the understand → plan →
 * select tools → execute → observe → correct → report loop for one user message,
 * using the Claude Code CLI's headless mode as its reasoning engine (ADR 0001).
 */
export class Supervisor {
  constructor(private readonly deps: SupervisorDeps) {}

  async handleMessage(userMessage: string): Promise<string> {
    const { registry, permissions, tasks, events, logger, model, memory } = this.deps;
    const task = tasks.create(userMessage);
    tasks.setStatus(task.id, "planning");
    events.emit("jarvis.started_thinking", { taskId: task.id });

    const relevantMemories = memory?.recall({ query: userMessage, limit: 5 }) ?? [];
    const memoryContext = relevantMemories.length
      ? `\nRelevant memory (use it for context; don't just repeat it back):\n${relevantMemories.map((m) => `- [${m.type}] ${m.content}`).join("\n")}\n`
      : "";

    const systemPrompt = buildSystemPrompt(registry, memoryContext);
    let prompt = userMessage;
    let sessionId: string | undefined;
    tasks.setStatus(task.id, "running");

    for (let iteration = 0; iteration < MAX_ITERATIONS; iteration += 1) {
      let decision: Decision;
      try {
        const result = await runClaudePrint(prompt, {
          // Always re-sent, even on --resume: the CLI does not reliably carry a
          // custom system prompt forward across separate process invocations —
          // omitting it here caused resumed turns to silently fall back toward
          // Claude Code's own default assistant framing (discovered via a real
          // multi-agent Slack-automation run that mysteriously "forgot" its task).
          systemPrompt,
          jsonSchema: DECISION_JSON_SCHEMA,
          ...(model ? { model } : {}),
          ...(sessionId ? { resumeSessionId: sessionId } : {}),
        });
        sessionId = result.sessionId;
        const parsed = DECISION_SCHEMA.safeParse(result.structuredOutput);
        if (!parsed.success) {
          tasks.addLog(task.id, { level: "warn", message: `Malformed decision: ${parsed.error.message}` });
          prompt = `Your last response didn't match the required schema (${parsed.error.message}). Respond again with valid JSON.`;
          continue;
        }
        decision = parsed.data;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        tasks.setError(task.id, message);
        tasks.setStatus(task.id, "failed");
        events.emit("system.error", { message, meta: { taskId: task.id } });
        return `I hit an error while thinking about that: ${message}`;
      }

      tasks.addLog(task.id, { level: "info", message: `decision: ${decision.action}`, meta: { decision } });

      if (decision.action === "respond" || decision.action === "ask_user") {
        const message = decision.message ?? "(no message)";
        tasks.setResult(task.id, message);
        tasks.setStatus(task.id, decision.action === "ask_user" ? "waiting_for_user" : "completed");
        events.emit("jarvis.response", { taskId: task.id, text: message });
        if (decision.action === "respond") {
          memory?.remember({
            type: "episode",
            content: `User asked: "${userMessage}" → Jarvis: "${message}"`,
            source: "episode",
            confidence: 1,
          });
        }
        return message;
      }

      // action === "call_capability"
      const capabilityId = decision.capabilityId;
      const capability = capabilityId ? registry.get(capabilityId) : undefined;
      if (!capability) {
        prompt = `Capability "${capabilityId}" does not exist. Choose an exact id from the available capabilities list, or respond if you cannot proceed.`;
        continue;
      }

      const evaluation = await permissions.evaluate(capability, decision.input ?? {});
      if (!evaluation.allowed) {
        tasks.addLog(task.id, { level: "warn", message: `Permission denied for ${capability.id}: ${evaluation.reason}` });
        prompt = `The user denied permission for "${capability.id}" (${evaluation.reason}). Adapt your plan or explain the blocker to the user via "respond".`;
        continue;
      }

      const toolCallId = randomUUID();
      tasks.addToolCall(task.id, {
        id: toolCallId,
        capabilityId: capability.id,
        input: decision.input ?? {},
        status: "running",
        startedAt: new Date().toISOString(),
      });

      try {
        const output = await registry.execute(capability.id, decision.input ?? {}, {
          taskId: task.id,
          logger,
        });
        tasks.updateToolCall(task.id, toolCallId, {
          output,
          status: "completed",
          completedAt: new Date().toISOString(),
        });
        const preview = JSON.stringify(output);
        prompt = `Tool "${capability.id}" succeeded. Result: ${preview.length > MAX_TOOL_RESULT_CHARS ? `${preview.slice(0, MAX_TOOL_RESULT_CHARS)}…` : preview}`;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        tasks.updateToolCall(task.id, toolCallId, {
          error: message,
          status: "failed",
          completedAt: new Date().toISOString(),
        });
        prompt = `Tool "${capability.id}" failed: ${message}. Adapt your plan.`;
      }
    }

    tasks.setStatus(task.id, "failed");
    tasks.setError(task.id, "Exceeded maximum reasoning steps");
    return "I wasn't able to finish that within a reasonable number of steps — want me to keep going or try a different approach?";
  }
}
