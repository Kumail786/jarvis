import type { ApprovalDecision, ApprovalRequest, CapabilityDescriptor, Task } from "@jarvis/core";
import type { JarvisEventMap, JarvisEventName } from "@jarvis/events";

export interface McpServerSummary {
  name: string;
  /** Widened to a string: the agent harness reports states the old registry never had
   *  (needs-auth, disabled), and an unknown one should render, not crash. */
  status: string;
  error?: string;
  toolCount: number;
}

/**
 * Fields are optional because the daemon's snapshot is a wire contract that has already
 * changed shape once (agents became SDK subagents; MCP moved under the agent harness).
 * Typing them as required makes the compiler agree with a server that may no longer send
 * them, which is how a missing field turned into a blank window rather than a type error.
 */
export interface SnapshotData {
  capabilities?: CapabilityDescriptor[];
  recentTasks?: Task[];
  activeAgents?: Task[];
  pendingApprovals?: ApprovalRequest[];
  mcpServers?: McpServerSummary[];
  voice?: boolean;
}

export type ServerMessage =
  | { kind: "snapshot"; data: SnapshotData }
  | { kind: "event"; event: JarvisEventName; payload: JarvisEventMap[JarvisEventName] }
  | { kind: "voice.interrupt" }
  | { kind: "session.reset" };

export type JarvisPhase = "waiting" | "thinking" | "acting" | "responding";

export interface ActivityEntry {
  id: string;
  at: string;
  kind:
    | "user"
    | "response"
    | "task"
    | "tool"
    | "agent"
    | "approval"
    | "error"
    | "integration";
  text: string;
  detail?: string | undefined;
  taskId?: string | undefined;
}

export type ApprovalResponder = (requestId: string, decision: ApprovalDecision) => void;
