import { EventEmitter } from "node:events";
import type { ApprovalRequest, ApprovalDecision, Task, ToolCallRecord } from "@jarvis/core";

/**
 * The realtime event catalog (PLAN.md §34). The desktop dashboard (Phase 4) and any
 * other UI consume this stream — it is the single source of truth for "what is
 * Jarvis doing right now."
 */
export interface JarvisEventMap {
  "speech.partial": { transcript: string };
  "speech.final": { transcript: string };
  "jarvis.started_thinking": { taskId: string };
  "jarvis.plan_created": { taskId: string; plan: string };
  "jarvis.response": { taskId: string; text: string };
  "task.created": { task: Task };
  "task.started": { taskId: string };
  "task.completed": { taskId: string; result?: string | undefined };
  "task.failed": { taskId: string; error: string };
  "agent.started": { taskId: string; agentRole: string };
  "agent.progress": { taskId: string; agentRole: string; message: string };
  "agent.completed": { taskId: string; agentRole: string };
  "tool.started": { taskId: string; toolCall: ToolCallRecord };
  "tool.completed": { taskId: string; toolCall: ToolCallRecord };
  "computer.observed": { summary: string };
  "approval.requested": { request: ApprovalRequest };
  "approval.resolved": { requestId: string; decision: ApprovalDecision };
  "memory.created": { id: string; summary: string };
  "integration.connected": { name: string };
  "integration.failed": { name: string; error: string };
  "system.error": { message: string; meta?: Record<string, unknown> };
}

export type JarvisEventName = keyof JarvisEventMap;

/** Thin typed wrapper over Node's EventEmitter — in-process only for now (PLAN.md §2). */
export class EventBus {
  private readonly emitter = new EventEmitter({ captureRejections: true });

  constructor() {
    // Many listeners are expected (task engine, CLI, future dashboard) — raise the cap
    // rather than silently truncating; this is not a leak, it's a fan-out bus.
    this.emitter.setMaxListeners(100);
  }

  emit<K extends JarvisEventName>(event: K, payload: JarvisEventMap[K]): void {
    this.emitter.emit(event, payload);
  }

  on<K extends JarvisEventName>(event: K, listener: (payload: JarvisEventMap[K]) => void): () => void {
    this.emitter.on(event, listener);
    return () => this.emitter.off(event, listener);
  }

  once<K extends JarvisEventName>(event: K, listener: (payload: JarvisEventMap[K]) => void): void {
    this.emitter.once(event, listener);
  }

  off<K extends JarvisEventName>(event: K, listener: (payload: JarvisEventMap[K]) => void): void {
    this.emitter.off(event, listener);
  }
}
