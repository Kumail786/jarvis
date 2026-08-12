import { useCallback, useEffect, useReducer, useRef } from "react";
import type { ApprovalDecision, ApprovalRequest, CapabilityDescriptor, Task } from "@jarvis/core";
import type { ActivityEntry, JarvisPhase, McpServerSummary, ServerMessage } from "./types.js";

interface State {
  connectionStatus: "connecting" | "connected" | "disconnected";
  capabilities: CapabilityDescriptor[];
  mcpServers: McpServerSummary[];
  tasks: Record<string, Task>;
  pendingApprovals: Record<string, ApprovalRequest>;
  activity: ActivityEntry[];
  phase: JarvisPhase;
}

const INITIAL_STATE: State = {
  connectionStatus: "connecting",
  capabilities: [],
  mcpServers: [],
  tasks: {},
  pendingApprovals: {},
  activity: [],
  phase: "waiting",
};

const MAX_ACTIVITY = 200;

type Action =
  | { type: "connection"; status: State["connectionStatus"] }
  | { type: "message"; message: ServerMessage };

function pushActivity(activity: ActivityEntry[], entry: ActivityEntry): ActivityEntry[] {
  return [...activity, entry].slice(-MAX_ACTIVITY);
}

function upsertTask(tasks: Record<string, Task>, taskId: string, patch: Partial<Task>): Record<string, Task> {
  const existing = tasks[taskId];
  if (!existing) return tasks; // task.created always arrives first and seeds the full object
  return { ...tasks, [taskId]: { ...existing, ...patch } };
}

function reduce(state: State, action: Action): State {
  if (action.type === "connection") {
    return { ...state, connectionStatus: action.status };
  }

  const { message } = action;
  const now = new Date().toISOString();

  if (message.kind === "snapshot") {
    const tasks: Record<string, Task> = {};
    for (const task of [...message.data.recentTasks, ...message.data.activeAgents]) {
      tasks[task.id] = task;
    }
    const pendingApprovals: Record<string, ApprovalRequest> = {};
    for (const request of message.data.pendingApprovals) {
      pendingApprovals[request.id] = request;
    }
    return {
      ...state,
      capabilities: message.data.capabilities,
      mcpServers: message.data.mcpServers,
      tasks,
      pendingApprovals,
    };
  }

  const { event, payload } = message;

  switch (event) {
    case "task.created": {
      const { task } = payload as { task: Task };
      return {
        ...state,
        tasks: { ...state.tasks, [task.id]: task },
        activity: pushActivity(state.activity, {
          id: `${task.id}-created`,
          at: now,
          kind: task.parentTaskId ? "agent" : "user",
          text: task.userRequest,
          taskId: task.id,
        }),
      };
    }
    case "task.started": {
      const { taskId } = payload as { taskId: string };
      return { ...state, tasks: upsertTask(state.tasks, taskId, { status: "running" }) };
    }
    case "task.completed": {
      const { taskId, result } = payload as { taskId: string; result?: string };
      return {
        ...state,
        tasks: upsertTask(state.tasks, taskId, { status: "completed", ...(result ? { result } : {}) }),
      };
    }
    case "task.failed": {
      const { taskId, error } = payload as { taskId: string; error: string };
      return {
        ...state,
        tasks: upsertTask(state.tasks, taskId, { status: "failed", error }),
        activity: pushActivity(state.activity, { id: `${taskId}-failed`, at: now, kind: "error", text: error, taskId }),
      };
    }
    case "jarvis.started_thinking": {
      return { ...state, phase: "thinking" };
    }
    case "jarvis.response": {
      const { taskId, text } = payload as { taskId: string; text: string };
      return {
        ...state,
        phase: "waiting",
        activity: pushActivity(state.activity, { id: `${taskId}-response`, at: now, kind: "response", text, taskId }),
      };
    }
    case "tool.started": {
      const { taskId, toolCall } = payload as { taskId: string; toolCall: { id: string; capabilityId: string } };
      return {
        ...state,
        phase: "acting",
        activity: pushActivity(state.activity, {
          id: `${taskId}-${toolCall.id}-started`,
          at: now,
          kind: "tool",
          text: `→ ${toolCall.capabilityId}`,
          taskId,
        }),
      };
    }
    case "tool.completed": {
      const { taskId, toolCall } = payload as {
        taskId: string;
        toolCall: { id: string; capabilityId: string; status: string; error?: string };
      };
      return {
        ...state,
        activity: pushActivity(state.activity, {
          id: `${taskId}-${toolCall.id}-completed`,
          at: now,
          kind: "tool",
          text: `${toolCall.status === "completed" ? "✓" : "✗"} ${toolCall.capabilityId}`,
          detail: toolCall.error,
          taskId,
        }),
      };
    }
    case "agent.started": {
      const { taskId, agentRole } = payload as { taskId: string; agentRole: string };
      return {
        ...state,
        activity: pushActivity(state.activity, {
          id: `${taskId}-agent-started`,
          at: now,
          kind: "agent",
          text: `${agentRole} agent started`,
          taskId,
        }),
      };
    }
    case "agent.completed": {
      const { taskId, agentRole } = payload as { taskId: string; agentRole: string };
      return {
        ...state,
        activity: pushActivity(state.activity, {
          id: `${taskId}-agent-completed`,
          at: now,
          kind: "agent",
          text: `${agentRole} agent finished`,
          taskId,
        }),
      };
    }
    case "approval.requested": {
      const { request } = payload as { request: ApprovalRequest };
      return {
        ...state,
        pendingApprovals: { ...state.pendingApprovals, [request.id]: request },
        activity: pushActivity(state.activity, {
          id: `${request.id}-requested`,
          at: now,
          kind: "approval",
          text: `Approval needed: ${request.summary}`,
        }),
      };
    }
    case "approval.resolved": {
      const { requestId, decision } = payload as { requestId: string; decision: ApprovalDecision };
      const { [requestId]: _resolved, ...rest } = state.pendingApprovals;
      return {
        ...state,
        pendingApprovals: rest,
        activity: pushActivity(state.activity, {
          id: `${requestId}-resolved`,
          at: now,
          kind: "approval",
          text: `Approval ${decision}`,
        }),
      };
    }
    case "integration.connected": {
      const { name } = payload as { name: string };
      return {
        ...state,
        mcpServers: state.mcpServers.map((s) => (s.name === name ? { ...s, status: "connected" } : s)),
      };
    }
    case "integration.failed": {
      const { name, error } = payload as { name: string; error: string };
      return {
        ...state,
        mcpServers: state.mcpServers.map((s) => (s.name === name ? { ...s, status: "failed", error } : s)),
      };
    }
    case "system.error": {
      const { message: text } = payload as { message: string };
      return {
        ...state,
        activity: pushActivity(state.activity, { id: `err-${Date.now()}-${Math.random()}`, at: now, kind: "error", text }),
      };
    }
    default:
      return state;
  }
}

export interface JarvisConnection extends State {
  sendMessage(text: string): void;
  respondApproval(requestId: string, decision: ApprovalDecision): void;
}

export function useJarvisConnection(url: string): JarvisConnection {
  const [state, dispatch] = useReducer(reduce, INITIAL_STATE);
  const socketRef = useRef<WebSocket | null>(null);

  useEffect(() => {
    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;

    const connect = (): void => {
      if (cancelled) return;
      dispatch({ type: "connection", status: "connecting" });
      const socket = new WebSocket(url);
      socketRef.current = socket;

      socket.onopen = () => dispatch({ type: "connection", status: "connected" });
      socket.onmessage = (event: MessageEvent<string>) => {
        try {
          const message = JSON.parse(event.data) as ServerMessage;
          dispatch({ type: "message", message });
        } catch {
          // ignore malformed frames
        }
      };
      socket.onclose = () => {
        dispatch({ type: "connection", status: "disconnected" });
        if (!cancelled) retryTimer = setTimeout(connect, 2000);
      };
      socket.onerror = () => socket.close();
    };

    connect();
    return () => {
      cancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
      socketRef.current?.close();
    };
  }, [url]);

  const sendMessage = useCallback((text: string) => {
    socketRef.current?.send(JSON.stringify({ kind: "chat.send", text }));
  }, []);

  const respondApproval = useCallback((requestId: string, decision: ApprovalDecision) => {
    socketRef.current?.send(JSON.stringify({ kind: "approval.respond", requestId, decision }));
  }, []);

  return { ...state, sendMessage, respondApproval };
}
