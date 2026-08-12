import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { WebSocketServer, type WebSocket } from "ws";
import type { JarvisEventName } from "@jarvis/events";
import type { SpeechToTextSession, VoiceProviders } from "@jarvis/voice";
import { createAzureVoiceProviders } from "@jarvis/voice";
import { createLogger } from "@jarvis/shared";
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

interface ClientVoiceState {
  session: SpeechToTextSession;
  /** True while we've sent synthesized audio the client should still be playing — the barge-in window. */
  speaking: boolean;
}

export interface DaemonOptions extends Omit<CreateJarvisOptions, "prompter"> {
  port?: number;
}

function loadAzureRegion(dataDir: string): string | undefined {
  const path = join(dataDir, "voice.json");
  if (!existsSync(path)) return undefined;
  try {
    const config = JSON.parse(readFileSync(path, "utf8")) as { azureRegion?: string };
    return config.azureRegion;
  } catch {
    return undefined;
  }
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
  const dataDir = options.dataDir ?? join(homedir(), ".jarvis");
  const clients = new Set<WebSocket>();

  const broadcast = (message: unknown): void => {
    const data = JSON.stringify(message);
    for (const client of clients) {
      if (client.readyState === client.OPEN) client.send(data);
    }
  };
  const send = (socket: WebSocket, message: unknown): void => {
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
  };

  const prompter = new WebSocketApprovalPrompter(broadcast);
  const jarvis = await createJarvis({ ...options, prompter });

  for (const eventName of RELAYED_EVENTS) {
    jarvis.events.on(eventName, (payload) => broadcast({ kind: "event", event: eventName, payload }));
  }

  // Voice (PLAN.md §16, §56) is optional — a fresh install with no Azure key
  // configured yet should still run everything else fine.
  let voice: VoiceProviders | undefined;
  const azureRegion = loadAzureRegion(dataDir);
  if (azureRegion) {
    try {
      voice = await createAzureVoiceProviders(azureRegion, createLogger("voice"));
    } catch (error) {
      jarvis.events.emit("system.error", {
        message: `Voice unavailable: ${error instanceof Error ? error.message : String(error)}`,
      });
    }
  }
  const voiceStates = new WeakMap<WebSocket, ClientVoiceState>();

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

    const stopVoiceSession = (): void => {
      const state = voiceStates.get(socket);
      if (!state) return;
      voiceStates.delete(socket);
      void state.session.stop();
    };

    socket.on("message", (raw, isBinary) => {
      if (isBinary) {
        // A chunk of mic PCM audio for whatever voice session this client has open.
        const state = voiceStates.get(socket);
        if (!state) return;
        const buffer = raw as Buffer;
        const chunk = new Uint8Array(buffer.byteLength);
        chunk.set(buffer);
        state.session.pushAudio(chunk.buffer);
        return;
      }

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
      } else if (message.kind === "voice.start") {
        if (!voice) {
          send(socket, { kind: "event", event: "system.error", payload: { message: "Voice isn't configured (no Azure Speech key in Keychain)." } });
          return;
        }
        stopVoiceSession();
        const session = voice.stt.startSession({
          onTranscript: (event) => {
            send(socket, { kind: "event", event: event.isFinal ? "speech.final" : "speech.partial", payload: { transcript: event.text } });
            if (!event.isFinal || !event.text.trim()) return;

            jarvis.supervisor
              .handleMessage(event.text)
              .then(async (responseText) => {
                if (!voice) return;
                const audio = await voice.tts.synthesize(responseText, "en-US");
                const state = voiceStates.get(socket);
                if (state) state.speaking = true;
                if (socket.readyState === socket.OPEN) socket.send(Buffer.from(audio));
              })
              .catch((error: unknown) => {
                send(socket, { kind: "event", event: "system.error", payload: { message: error instanceof Error ? error.message : String(error) } });
              });
          },
          onSpeechStart: () => {
            // Barge-in (PLAN.md §16): the user started talking while Jarvis's
            // response audio might still be playing — tell the client to stop.
            const state = voiceStates.get(socket);
            if (state?.speaking) {
              state.speaking = false;
              send(socket, { kind: "voice.interrupt" });
            }
          },
          onError: (message2) => send(socket, { kind: "event", event: "system.error", payload: { message: message2 } }),
        });
        voiceStates.set(socket, { session, speaking: false });
      } else if (message.kind === "voice.stop") {
        stopVoiceSession();
      } else if (message.kind === "voice.playback_ended") {
        const state = voiceStates.get(socket);
        if (state) state.speaking = false;
      }
    });

    socket.on("close", () => {
      clients.delete(socket);
      stopVoiceSession();
    });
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
