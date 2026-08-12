import type { ApprovalDecision, ApprovalRequest, CapabilityDescriptor, Task } from "@jarvis/core";
import type { JarvisEventMap, JarvisEventName } from "@jarvis/events";

export interface McpServerSummary {
  name: string;
  status: "pending" | "connected" | "failed";
  error?: string;
  toolCount: number;
}

export interface SnapshotData {
  capabilities: CapabilityDescriptor[];
  recentTasks: Task[];
  activeAgents: Task[];
  pendingApprovals: ApprovalRequest[];
  mcpServers: McpServerSummary[];
}

export type ServerMessage =
  | { kind: "snapshot"; data: SnapshotData }
  | { kind: "event"; event: JarvisEventName; payload: JarvisEventMap[JarvisEventName] }
  | { kind: "voice.interrupt" };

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
