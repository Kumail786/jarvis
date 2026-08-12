import type { EventBus } from "@jarvis/events";
import type { Task } from "@jarvis/core";
import type { TaskManager } from "@jarvis/tasks";
import { AGENT_ROLES, type AgentRoleId } from "./roles.js";
import { Worker, type WorkerResult } from "./worker.js";

export interface SpawnParams {
  role: AgentRoleId;
  objective: string;
  context?: string;
  parentTaskId: string;
}

export interface SpawnResult {
  agentTaskId: string;
  role: AgentRoleId;
  status: "running";
}

interface ActiveEntry {
  promise: Promise<WorkerResult>;
  controller: AbortController;
}

/**
 * AgentRuntime (PLAN.md §10 — "Jarvis should be capable of spawning multiple
 * independent workers... both should work simultaneously when appropriate").
 * spawn() returns as soon as the child task exists — the Worker's loop runs in the
 * background, so the Supervisor (and the user) are never blocked waiting on it, and
 * multiple agents can genuinely run at the same time.
 */
export class AgentRuntime {
  private readonly active = new Map<string, ActiveEntry>();

  constructor(
    private readonly worker: Worker,
    private readonly tasks: TaskManager,
    private readonly events: EventBus,
  ) {}

  spawn(params: SpawnParams): SpawnResult {
    const role = AGENT_ROLES[params.role];
    if (!role) {
      throw new Error(`Unknown agent role: ${params.role}. Valid roles: ${Object.keys(AGENT_ROLES).join(", ")}`);
    }

    const task = this.tasks.create(params.objective, params.parentTaskId);
    const controller = new AbortController();
    this.events.emit("agent.started", { taskId: task.id, agentRole: role.id });

    const promise = this.worker
      .run(task, role, params.objective, params.context, controller.signal)
      .catch(
        (error): WorkerResult => ({
          taskId: task.id,
          success: false,
          summary: error instanceof Error ? error.message : String(error),
        }),
      )
      .then((result) => {
        this.events.emit("agent.completed", { taskId: task.id, agentRole: role.id });
        return result;
      });

    this.active.set(task.id, { promise, controller });
    return { agentTaskId: task.id, role: role.id, status: "running" };
  }

  status(agentTaskId: string): Task | undefined {
    return this.tasks.get(agentTaskId);
  }

  listActive(): Task[] {
    const running: Task[] = [];
    for (const id of this.active.keys()) {
      const task = this.tasks.get(id);
      if (task && !["completed", "failed", "cancelled"].includes(task.status)) {
        running.push(task);
      }
    }
    return running;
  }

  cancel(agentTaskId: string): boolean {
    const entry = this.active.get(agentTaskId);
    if (!entry) return false;
    entry.controller.abort();
    return true;
  }

  /** Await a specific agent's completion — used by tests/tools, not by the Supervisor loop itself. */
  async wait(agentTaskId: string): Promise<WorkerResult | undefined> {
    return this.active.get(agentTaskId)?.promise;
  }
}
