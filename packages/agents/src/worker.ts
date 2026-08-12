import { randomUUID } from "node:crypto";
import { z } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import { runClaudePrint } from "@jarvis/claude";
import type { CapabilityRegistry } from "@jarvis/capabilities";
import type { PermissionGateway } from "@jarvis/permissions";
import type { TaskManager } from "@jarvis/tasks";
import type { EventBus } from "@jarvis/events";
import type { Task } from "@jarvis/core";
import type { Logger } from "@jarvis/shared";
import { isCapabilityAllowedForRole, type AgentRole } from "./roles.js";

const WORKER_DECISION_SCHEMA = z.object({
  action: z.enum(["call_capability", "finish"]),
  capabilityId: z.string().optional(),
  input: z.record(z.string(), z.unknown()).optional(),
  success: z.boolean().optional(),
  summary: z.string().optional(),
});

type WorkerDecision = z.infer<typeof WORKER_DECISION_SCHEMA>;
const WORKER_DECISION_JSON_SCHEMA = zodToJsonSchema(WORKER_DECISION_SCHEMA);

// GUI-navigation tasks burn 2-3 iterations per observe→act→verify cycle (§44) —
// 8 was proven too tight by a real Slack-navigation run that ran out of budget one
// step before typing/sending, having already correctly reached the target channel.
const MAX_ITERATIONS = 20;
const MAX_TOOL_RESULT_CHARS = 3000;

export interface WorkerResult {
  taskId: string;
  success: boolean;
  summary: string;
}

export interface WorkerDeps {
  registry: CapabilityRegistry;
  permissions: PermissionGateway;
  tasks: TaskManager;
  events: EventBus;
  logger: Logger;
  model?: string;
}

function buildWorkerSystemPrompt(role: AgentRole, registry: CapabilityRegistry, objective: string, context?: string): string {
  const capabilityList = registry
    .describeAll()
    .filter((c) => isCapabilityAllowedForRole(role, c.id))
    .map((c) => `- ${c.id} (risk: ${c.riskLevel}): ${c.description} — input schema: ${JSON.stringify(c.inputJsonSchema)}`)
    .join("\n");

  return `You are a scoped Jarvis sub-agent — the ${role.name}. ${role.systemPromptAddition}

You were delegated this objective by the Supervisor: "${objective}"
${context ? `\nRelevant context:\n${context}\n` : ""}
You may ONLY use the capabilities listed below — nothing else exists for you. Never claim an
action happened without actually calling the capability for it; verify outcomes.

On every turn, respond with exactly one JSON decision matching the schema:
- action "call_capability": call exactly one capability (by its exact id) with valid input.
- action "finish": you are done. Set "success" (true/false) and "summary" (what you did/found, or why you're blocked).

Available capabilities for this role:
${capabilityList}

Rules:
- Only call capability ids from the list above, exactly as written.
- If you cannot make progress (missing permission, missing capability, blocked), finish with success=false and explain why in "summary" — do not pretend to succeed.
- Keep going until the objective is actually done, then finish.`;
}

/**
 * Worker (PLAN.md §10-11) — one generic scoped reasoning loop shared by every
 * specialist role. Scoping is enforced here in code (isCapabilityAllowedForRole),
 * not just suggested in the prompt, and every capability call still goes through
 * the same PermissionGateway as the Supervisor — a role can never bypass policy.
 */
export class Worker {
  constructor(private readonly deps: WorkerDeps) {}

  async run(task: Task, role: AgentRole, objective: string, context: string | undefined, signal?: AbortSignal): Promise<WorkerResult> {
    const { registry, permissions, tasks, events, logger, model } = this.deps;
    tasks.setStatus(task.id, "running");

    const systemPrompt = buildWorkerSystemPrompt(role, registry, objective, context);
    let prompt = "Begin.";
    let sessionId: string | undefined;

    for (let iteration = 0; iteration < MAX_ITERATIONS; iteration += 1) {
      if (signal?.aborted) {
        tasks.setStatus(task.id, "cancelled");
        return { taskId: task.id, success: false, summary: "Cancelled." };
      }

      let decision: WorkerDecision;
      try {
        const result = await runClaudePrint(prompt, {
          // Always re-sent — see the identical comment in supervisor.ts. Prompt
          // caching keeps the repeated cost near-zero after the first call.
          systemPrompt,
          jsonSchema: WORKER_DECISION_JSON_SCHEMA,
          ...(model ? { model } : {}),
          ...(sessionId ? { resumeSessionId: sessionId } : {}),
        });
        sessionId = result.sessionId;
        const parsed = WORKER_DECISION_SCHEMA.safeParse(result.structuredOutput);
        if (!parsed.success) {
          prompt = `Your last response didn't match the required schema (${parsed.error.message}). Respond again with valid JSON.`;
          continue;
        }
        decision = parsed.data;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        tasks.setError(task.id, message);
        tasks.setStatus(task.id, "failed");
        return { taskId: task.id, success: false, summary: `Error: ${message}` };
      }

      tasks.addLog(task.id, { level: "info", message: `decision: ${decision.action}`, meta: { decision } });

      if (decision.action === "finish") {
        const success = decision.success ?? false;
        const summary = decision.summary ?? "(no summary)";
        tasks.setResult(task.id, summary);
        tasks.setStatus(task.id, success ? "completed" : "failed");
        events.emit(success ? "task.completed" : "task.failed", success ? { taskId: task.id, result: summary } : { taskId: task.id, error: summary });
        return { taskId: task.id, success, summary };
      }

      const capabilityId = decision.capabilityId;
      const capability = capabilityId ? registry.get(capabilityId) : undefined;
      if (!capability || !isCapabilityAllowedForRole(role, capability.id)) {
        prompt = `Capability "${capabilityId}" is not available to the ${role.name} agent. Choose an exact id from your allowed list, or finish.`;
        continue;
      }

      const evaluation = await permissions.evaluate(capability, decision.input ?? {});
      if (!evaluation.allowed) {
        prompt = `Permission denied for "${capability.id}" (${evaluation.reason}). Adapt or finish with success=false explaining the blocker.`;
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
        const output = await registry.execute(capability.id, decision.input ?? {}, { taskId: task.id, logger, signal });
        tasks.updateToolCall(task.id, toolCallId, { output, status: "completed", completedAt: new Date().toISOString() });
        const preview = JSON.stringify(output);
        prompt = `Tool "${capability.id}" succeeded. Result: ${preview.length > MAX_TOOL_RESULT_CHARS ? `${preview.slice(0, MAX_TOOL_RESULT_CHARS)}…` : preview}`;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        tasks.updateToolCall(task.id, toolCallId, { error: message, status: "failed", completedAt: new Date().toISOString() });
        prompt = `Tool "${capability.id}" failed: ${message}. Adapt your plan.`;
      }
    }

    tasks.setStatus(task.id, "failed");
    tasks.setError(task.id, "Exceeded maximum reasoning steps");
    return { taskId: task.id, success: false, summary: "Exceeded maximum reasoning steps without finishing." };
  }
}
