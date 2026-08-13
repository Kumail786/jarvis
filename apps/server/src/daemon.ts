import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { WebSocketServer, type WebSocket } from "ws";
import type { JarvisEventName } from "@jarvis/events";
import { matchFastPath, DEFAULT_GLOSSARY, TranscriptRepairer } from "@jarvis/agents";
import type { SpeechToTextSession, VoiceProviders } from "@jarvis/voice";
import { createAzureVoiceProviders } from "@jarvis/voice";
import { createLogger } from "@jarvis/shared";
import { createJarvis, type CreateJarvisOptions, type Jarvis } from "./bootstrap.js";
import { WebSocketApprovalPrompter } from "./approval-prompter.js";
import { extractToken, loadOrCreateDaemonToken, tokenMatches } from "./auth.js";
import { createOrderedSpeaker, type OrderedSpeaker } from "./ordered-speaker.js";
import { isDeliberateInterruption } from "./barge-in.js";

const RELAYED_EVENTS: JarvisEventName[] = [
  "speech.partial",
  "speech.final",
  "jarvis.started_thinking",
  "jarvis.response",
  "task.created",
  "task.started",
  "task.completed",
  "task.failed",
  "tool.started",
  "tool.completed",
  "approval.requested",
  "approval.resolved",
  "memory.created",
  "system.error",
];

interface ClientMessage {
  kind: string;
  text?: string;
  requestId?: string;
  decision?: "allow_once" | "deny" | "allow_for_session" | "persistent_allow";
}

interface ClientVoiceState {
  session: SpeechToTextSession;
  /** True while synthesized audio is still playing on the client — the barge-in window. */
  speaking: boolean;
  /** Speaker for the reply currently being generated, so barge-in can silence the rest. */
  speaker?: OrderedSpeaker;
}

export interface DaemonOptions extends Omit<CreateJarvisOptions, "prompter"> {
  port?: number;
}

interface VoiceConfig {
  azureRegion?: string;
  /** Experimental: run spoken transcripts through a model before the agent sees them. */
  repairTranscripts?: boolean;
}

function loadVoiceConfig(dataDir: string): VoiceConfig {
  const path = join(dataDir, "voice.json");
  if (!existsSync(path)) return {};
  try {
    return JSON.parse(readFileSync(path, "utf8")) as VoiceConfig;
  } catch {
    return {};
  }
}

export interface Daemon {
  jarvis: Jarvis;
  port: number;
  token: string;
  close(): Promise<void>;
}

/**
 * The persistent Jarvis process — one brain, many clients (CLI, dashboard, voice).
 *
 * Two things changed with the agent re-architecture. Utterances are now tried against
 * the fast-path router first, so "pause" dispatches straight to a capability instead of
 * paying a model round-trip. And replies are synthesized sentence-by-sentence as they
 * generate rather than after the whole response completes, which is what keeps spoken
 * latency tolerable.
 */
export async function startDaemon(options: DaemonOptions = {}): Promise<Daemon> {
  const port = options.port ?? 4317;
  const dataDir = options.dataDir ?? join(homedir(), ".jarvis");
  const logger = createLogger("daemon");
  const token = loadOrCreateDaemonToken(dataDir);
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

  let voice: VoiceProviders | undefined;
  const azureRegion = loadVoiceConfig(dataDir).azureRegion;
  if (azureRegion) {
    try {
      voice = await createAzureVoiceProviders(azureRegion, createLogger("voice"));
      logger.info(`Voice ready (Azure ${azureRegion})`);
    } catch (error) {
      logger.warn(`Voice unavailable: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const voiceStates = new WeakMap<WebSocket, ClientVoiceState>();

  // Cleans up mangled speech before the agent sees it. English recognition is good enough
  // to leave alone; the second language is where technical terms fall apart.
  // Off unless ~/.jarvis/voice.json sets "repairTranscripts": true — see TranscriptRepairer
  // for the measurements behind that default.
  const repairer =
    voice && loadVoiceConfig(dataDir).repairTranscripts
      ? new TranscriptRepairer({ logger: createLogger("transcript") })
      : undefined;
  const needsRepair = (language: string | undefined): boolean => Boolean(language) && !language!.startsWith("en");

  /**
   * One utterance, whether typed or spoken. Returns the reply text; `onSpeech` receives
   * speakable sentences as they are produced so audio can start before the turn ends.
   */
  const handleUtterance = async (
    text: string,
    onSpeech?: (chunk: string) => void,
  ): Promise<string> => {
    const fastPath = matchFastPath(text);
    if (fastPath) {
      const task = jarvis.tasks.create(text);
      jarvis.tasks.setStatus(task.id, "running");
      try {
        const reply = await fastPath.run({ registry: jarvis.registry, logger, taskId: task.id });
        jarvis.tasks.setResult(task.id, reply);
        jarvis.tasks.setStatus(task.id, "completed");
        jarvis.events.emit("jarvis.response", { taskId: task.id, text: reply });
        logger.info(`fast path: ${fastPath.label}`);
        onSpeech?.(reply);
        return reply;
      } catch (error) {
        // A fast-path miss shouldn't dead-end the request — fall through to the agent,
        // which can inspect the failure and find another route.
        const message = error instanceof Error ? error.message : String(error);
        logger.warn(`fast path ${fastPath.label} failed, deferring to agent`, { error: message });
        jarvis.tasks.setStatus(task.id, "failed");
        jarvis.tasks.setError(task.id, message);
      }
    }
    return jarvis.brain.send(text, onSpeech ? { onSpeech } : {});
  };

  /**
   * Starts a spoken reply for one client, superseding anything still being spoken.
   * Returns undefined when no speech provider is configured, in which case callers fall
   * back to a text-only reply.
   */
  const startSpeaking = (socket: WebSocket, language: string | undefined): OrderedSpeaker | undefined => {
    const activeVoice = voice;
    if (!activeVoice) return undefined;

    const state = voiceStates.get(socket);
    state?.speaker?.cancel();

    const speaker = createOrderedSpeaker({
      synthesize: (text, lang) => activeVoice.tts.synthesize(text, lang),
      language,
      deliver: (audio) => {
        const current = voiceStates.get(socket);
        if (current) current.speaking = true;
        if (socket.readyState === socket.OPEN) socket.send(Buffer.from(audio));
      },
      onError: (error: unknown) =>
        logger.warn("TTS failed", { error: error instanceof Error ? error.message : String(error) }),
    });
    if (state) state.speaker = speaker;
    return speaker;
  };

  /**
   * Pushes a spoken chunk to whichever speaker is live for this socket *now*, rather than
   * the one that existed when the turn started.
   *
   * Utterances that arrive close together are merged by the agent into a single answer, but
   * each one had already installed its own speaker and cancelled the previous. Capturing the
   * speaker meant the merged reply streamed into a cancelled one and was dropped in silence —
   * which looked like TTS randomly not working, with no interruption involved.
   */
  const speakTo = (socket: WebSocket) => (chunk: string): void => {
    voiceStates.get(socket)?.speaker?.push(chunk);
  };

  const wss = new WebSocketServer({
    port,
    host: "127.0.0.1",
    verifyClient: ({ req }, done) => {
      if (tokenMatches(token, extractToken(req.url))) {
        done(true);
        return;
      }
      logger.warn("Rejected unauthenticated connection", { origin: req.headers.origin ?? "none" });
      done(false, 401, "Unauthorized");
    },
  });

  // Open the agent session at boot rather than on first utterance: MCP servers connect
  // and their tools load up front, so the first thing the user says isn't slowed by it.
  jarvis.brain.warmup();

  wss.on("connection", (socket) => {
    clients.add(socket);

    void (async () => {
      const mcpServers = (await jarvis.brain.mcpServers()).map((server) => ({
        name: server.name,
        status: server.status,
        toolCount: "tools" in server && Array.isArray(server.tools) ? server.tools.length : 0,
      }));
      send(socket, {
        kind: "snapshot",
        data: {
          capabilities: jarvis.registry.describeAll(),
          recentTasks: jarvis.tasks.list({ limit: 20 }),
          pendingApprovals: prompter.listPending(),
          mcpServers,
          voice: Boolean(voice),
        },
      });
    })();

    const stopVoiceSession = (): void => {
      const state = voiceStates.get(socket);
      if (!state) return;
      voiceStates.delete(socket);
      void state.session.stop();
    };

    socket.on("message", (raw, isBinary) => {
      if (isBinary) {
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
        // Speak the reply when a voice session is open, whatever the input was. Typing a
        // follow-up mid-conversation shouldn't silently drop you out of a spoken exchange;
        // with no voice session running this stays undefined and the reply is text-only.
        const speaking = voiceStates.has(socket) ? startSpeaking(socket, undefined) : undefined;
        void handleUtterance(message.text, speaking ? speakTo(socket) : undefined).catch(
          (error: unknown) => {
            broadcast({
              kind: "event",
              event: "system.error",
              payload: { message: error instanceof Error ? error.message : String(error) },
            });
          },
        );
      } else if (message.kind === "approval.respond" && message.requestId && message.decision) {
        prompter.respond(message.requestId, message.decision);
      } else if (message.kind === "agent.cancel") {
        void jarvis.brain.interrupt();
      } else if (message.kind === "session.reset") {
        // Abandon anything still being spoken along with the transcript, otherwise the
        // tail of the previous conversation keeps arriving after the reset.
        voiceStates.get(socket)?.speaker?.cancel();
        void jarvis.brain
          .reset()
          .then(() => {
            logger.info("Conversation reset");
            broadcast({ kind: "session.reset" });
          })
          .catch((error: unknown) => {
            send(socket, {
              kind: "event",
              event: "system.error",
              payload: { message: error instanceof Error ? error.message : String(error) },
            });
          });
      } else if (message.kind === "voice.start") {
        if (!voice) {
          send(socket, {
            kind: "event",
            event: "system.error",
            payload: { message: "Voice isn't configured (no Azure Speech key in Keychain)." },
          });
          return;
        }
        stopVoiceSession();
        const activeVoice = voice;
        const session = activeVoice.stt.startSession({
          onTranscript: (event) => {
            send(socket, {
              kind: "event",
              event: event.isFinal ? "speech.final" : "speech.partial",
              payload: { transcript: event.text, language: event.language },
            });
            if (!event.isFinal || !event.text.trim()) return;

            const speaking = startSpeaking(socket, event.language);
            const spoken = event.text;

            const dispatch = async (): Promise<string> => {
              const text =
                repairer && needsRepair(event.language) ? await repairer.repair(spoken) : spoken;
              return handleUtterance(text, speaking ? speakTo(socket) : undefined);
            };

            void dispatch().catch((error: unknown) => {
              send(socket, {
                kind: "event",
                event: "system.error",
                payload: { message: error instanceof Error ? error.message : String(error) },
              });
            });
          },
          onSpeechStart: (partial) => {
            // Barge-in: the user started talking over the reply. Stop client playback and
            // abandon the in-flight turn rather than letting it keep generating unheard.
            // Gated on the hypothesis looking like speech, because cancelling discards the
            // whole rest of the answer — a stray blip would silence everything after it.
            if (!isDeliberateInterruption(partial)) return;
            const state = voiceStates.get(socket);
            if (state?.speaking) {
              state.speaking = false;
              // Drop anything still queued for synthesis as well as what's already playing,
              // otherwise the rest of the abandoned reply keeps arriving after the barge-in.
              state.speaker?.cancel();
              send(socket, { kind: "voice.interrupt" });
              void jarvis.brain.interrupt();
            }
          },
          onError: (message2) =>
            send(socket, { kind: "event", event: "system.error", payload: { message: message2 } }),
          phrases: DEFAULT_GLOSSARY,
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
    token,
    async close() {
      for (const client of clients) client.close();
      repairer?.stop();
      await new Promise<void>((resolve, reject) => wss.close((err) => (err ? reject(err) : resolve())));
      await jarvis.shutdown();
    },
  };
}
