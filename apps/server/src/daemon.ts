import { WebSocketServer, type WebSocket } from "ws";
import type { JarvisEventName } from "@jarvis/events";
import { createJarvis, type CreateJarvisOptions, type Jarvis } from "./bootstrap.js";
import { WebSocketApprovalPrompter } from "./approval-prompter.js";

const RELAYED_EVENTS: JarvisEventName[] = [
  "speech.partial",
  "speech.final",
  "jarvis.started_thinking",
  "jarvis.plan_created",
  "jarvis.response",
  "task.created",
  "task.started",
  "task.completed",
  "task.failed",
  "agent.started",
  "agent.progress",
  "agent.completed",
  "tool.started",
  "tool.completed",
  "computer.observed",
  "approval.requested",
  "approval.resolved",
  "memory.created",
  "integration.connected",
  "integration.failed",
  "system.error",
];

interface ClientMessage {
  kind: string;
  text?: string;
  requestId?: string;
  decision?: "allow_once" | "deny" | "allow_for_session" | "persistent_allow";
  agentTaskId?: string;
}

export interface DaemonOptions extends Omit<CreateJarvisOptions, "prompter"> {
  port?: number;
}

export interface Daemon {
  jarvis: Jarvis;
  port: number;
  close(): Promise<void>;
}

/**
 * The persistent Jarvis process (PLAN.md §17, §33-34) — the same Supervisor brain
 * `jarvis chat` runs in-process, but reachable by multiple simultaneous clients
 * (the dashboard, and eventually voice) over a plain WebSocket. Every EventBus
 * event is relayed verbatim; a client never has to poll for state.
 */
export async function startDaemon(options: DaemonOptions = {}): Promise<Daemon> {
  const port = options.port ?? 4317;
  const clients = new Set<WebSocket>();

  const broadcast = (message: unknown): void => {
    const data = JSON.stringify(message);
    for (const client of clients) {
      if (client.readyState === client.OPEN) client.send(data);
    }
  };

  const prompter = new WebSocketApprovalPrompter(broadcast);
  const jarvis = await createJarvis({ ...options, prompter });

  for (const eventName of RELAYED_EVENTS) {
    jarvis.events.on(eventName, (payload) => broadcast({ kind: "event", event: eventName, payload }));
  }

  const wss = new WebSocketServer({ port });

  wss.on("connection", (socket) => {
    clients.add(socket);
    socket.send(
      JSON.stringify({
        kind: "snapshot",
        data: {
          capabilities: jarvis.registry.describeAll(),
          recentTasks: jarvis.tasks.list({ limit: 20 }),
          activeAgents: jarvis.agentRuntime.listActive(),
          pendingApprovals: prompter.listPending(),
          mcpServers: jarvis.mcp.listServers(),
        },
      }),
    );

    socket.on("message", (raw) => {
      let message: ClientMessage;
      try {
        message = JSON.parse(raw.toString()) as ClientMessage;
      } catch {
        return;
      }

      if (message.kind === "chat.send" && typeof message.text === "string") {
        jarvis.supervisor.handleMessage(message.text).catch((error: unknown) => {
          broadcast({
            kind: "event",
            event: "system.error",
            payload: { message: error instanceof Error ? error.message : String(error) },
          });
        });
      } else if (message.kind === "approval.respond" && message.requestId && message.decision) {
        prompter.respond(message.requestId, message.decision);
      } else if (message.kind === "agent.cancel" && message.agentTaskId) {
        jarvis.agentRuntime.cancel(message.agentTaskId);
      }
    });

    socket.on("close", () => clients.delete(socket));
  });

  return {
    jarvis,
    port,
    async close() {
      for (const client of clients) client.close();
      await new Promise<void>((resolve, reject) => wss.close((err) => (err ? reject(err) : resolve())));
      await jarvis.shutdown();
    },
  };
}
