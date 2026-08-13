import { randomUUID } from "node:crypto";
import type { EventBus } from "@jarvis/events";
import type { Task, TaskArtifact, TaskLogEntry, TaskStatus, ToolCallRecord } from "@jarvis/core";
import { TaskStore } from "./store.js";

const TERMINAL_STATUSES: readonly TaskStatus[] = ["completed", "failed", "cancelled"];

/**
 * Task lifecycle + persistence + events, all in one place (PLAN.md §12). Every
 * significant thing Jarvis does becomes a Task here — the Supervisor drives status
 * transitions through this manager rather than mutating tasks directly, so
 * persistence and the event bus never drift out of sync with each other.
 */
export class TaskManager {
  constructor(
    private readonly store: TaskStore,
    private readonly events: EventBus,
  ) {}

  create(userRequest: string, parentTaskId?: string): Task {
    const now = new Date().toISOString();
    const task: Task = {
      id: randomUUID(),
      ...(parentTaskId ? { parentTaskId } : {}),
      userRequest,
      status: "pending",
      toolCalls: [],
      artifacts: [],
      logs: [],
      createdAt: now,
    };
    this.store.save(task);
    this.events.emit("task.created", { task });
    return task;
  }

  get(id: string): Task | undefined {
    return this.store.get(id);
  }

  list(options?: { status?: TaskStatus; limit?: number }): Task[] {
    return this.store.list(options);
  }

  private mustGet(id: string): Task {
    const task = this.store.get(id);
    if (!task) throw new Error(`Unknown task: ${id}`);
    return task;
  }

  setStatus(id: string, status: TaskStatus): Task {
    const task = this.mustGet(id);
    task.status = status;
    if (status === "running" && !task.startedAt) task.startedAt = new Date().toISOString();
    if ((status === "completed" || status === "failed" || status === "cancelled") && !task.completedAt) {
      task.completedAt = new Date().toISOString();
    }
    this.store.save(task);
    if (status === "running") this.events.emit("task.started", { taskId: id });
    if (status === "completed") this.events.emit("task.completed", { taskId: id, result: task.result });
    if (status === "failed") this.events.emit("task.failed", { taskId: id, error: task.error ?? "unknown error" });
    return task;
  }

  setInterpretedObjective(id: string, objective: string): Task {
    const task = this.mustGet(id);
    task.interpretedObjective = objective;
    this.store.save(task);
    return task;
  }

  setResult(id: string, result: string): Task {
    const task = this.mustGet(id);
    task.result = result;
    this.store.save(task);
    return task;
  }

  setError(id: string, error: string): Task {
    const task = this.mustGet(id);
    task.error = error;
    this.store.save(task);
    return task;
  }

  addLog(id: string, entry: Omit<TaskLogEntry, "timestamp">): Task {
    const task = this.mustGet(id);
    task.logs.push({ ...entry, timestamp: new Date().toISOString() });
    this.store.save(task);
    return task;
  }

  addToolCall(id: string, toolCall: ToolCallRecord): Task {
    const task = this.mustGet(id);
    task.toolCalls.push(toolCall);
    this.store.save(task);
    this.events.emit("tool.started", { taskId: id, toolCall });
    return task;
  }

  updateToolCall(id: string, toolCallId: string, patch: Partial<ToolCallRecord>): Task {
    const task = this.mustGet(id);
    const call = task.toolCalls.find((c) => c.id === toolCallId);
    if (!call) throw new Error(`Unknown tool call: ${toolCallId}`);
    Object.assign(call, patch);
    this.store.save(task);
    if (patch.status === "completed" || patch.status === "failed") {
      this.events.emit("tool.completed", { taskId: id, toolCall: call });
    }
    return task;
  }

  addArtifact(id: string, artifact: Omit<TaskArtifact, "id" | "createdAt">): Task {
    const task = this.mustGet(id);
    task.artifacts.push({ ...artifact, id: randomUUID(), createdAt: new Date().toISOString() });
    this.store.save(task);
    return task;
  }

  /**
   * Called once at process startup (PLAN.md known limitation: background agents have
   * no durable owner across a daemon restart). Any task still in a non-terminal status
   * at this point necessarily belongs to a previous process that's no longer running —
   * nothing in the current process could have created it yet — so it can never actually
   * finish and is marked failed with a clear reason instead of hanging forever.
   */
  recoverOrphanedTasks(reason: string): Task[] {
    const orphaned = this.store.list().filter((task) => !TERMINAL_STATUSES.includes(task.status));
    for (const task of orphaned) {
      this.setError(task.id, reason);
      this.setStatus(task.id, "failed");
    }
    return orphaned;
  }
}
