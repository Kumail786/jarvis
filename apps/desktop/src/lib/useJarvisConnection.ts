import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import type { ApprovalDecision, ApprovalRequest, CapabilityDescriptor, Task, ToolCallRecord } from "@jarvis/core";
import { downsampleTo16kHzPCM } from "./audio.js";
import type { ActivityEntry, JarvisPhase, McpServerSummary, ServerMessage } from "./types.js";

export interface State {
  connectionStatus: "connecting" | "connected" | "disconnected";
  capabilities: CapabilityDescriptor[];
  mcpServers: McpServerSummary[];
  tasks: Record<string, Task>;
  pendingApprovals: Record<string, ApprovalRequest>;
  activity: ActivityEntry[];
  phase: JarvisPhase;
  liveTranscript: string;
  /** Whether the daemon has a working speech provider — drives the mic button's state. */
  voice: boolean;
}

export const INITIAL_STATE: State = {
  connectionStatus: "connecting",
  capabilities: [],
  mcpServers: [],
  tasks: {},
  pendingApprovals: {},
  activity: [],
  phase: "waiting",
  liveTranscript: "",
  voice: false,
};

const MAX_ACTIVITY = 200;

export type Action =
  | { type: "connection"; status: State["connectionStatus"] }
  | { type: "message"; message: ServerMessage }
  /** Local echo of a typed message, so the feed shows it without waiting for the server. */
  | { type: "local-user"; text: string };

function pushActivity(activity: ActivityEntry[], entry: ActivityEntry): ActivityEntry[] {
  return [...activity, entry].slice(-MAX_ACTIVITY);
}

function upsertTask(tasks: Record<string, Task>, taskId: string, patch: Partial<Task>): Record<string, Task> {
  const existing = tasks[taskId];
  if (!existing) return tasks; // task.created always arrives first and seeds the full object
  return { ...tasks, [taskId]: { ...existing, ...patch } };
}

export function reduce(state: State, action: Action): State {
  if (action.type === "connection") {
    return { ...state, connectionStatus: action.status };
  }

  if (action.type === "local-user") {
    return {
      ...state,
      activity: pushActivity(state.activity, {
        id: `typed-${Date.now()}-${Math.random()}`,
        at: new Date().toISOString(),
        kind: "user",
        text: action.text,
      }),
    };
  }

  const { message } = action;
  const now = new Date().toISOString();

  if (message.kind === "snapshot") {
    // Every field is treated as optional: the daemon's snapshot shape evolves (agents
    // became SDK subagents, MCP moved under the agent harness), and a UI that spreads a
    // field the server stopped sending throws and renders nothing at all.
    const tasks: Record<string, Task> = {};
    for (const task of [...(message.data.recentTasks ?? []), ...(message.data.activeAgents ?? [])]) {
      tasks[task.id] = task;
    }
    const pendingApprovals: Record<string, ApprovalRequest> = {};
    for (const request of message.data.pendingApprovals ?? []) {
      pendingApprovals[request.id] = request;
    }
    return {
      ...state,
      capabilities: message.data.capabilities ?? [],
      mcpServers: message.data.mcpServers ?? [],
      voice: message.data.voice ?? false,
      tasks,
      pendingApprovals,
    };
  }

  if (message.kind === "session.reset") {
    // Wipe the transcript the conversation is gone from, but keep what describes the
    // daemon itself (capabilities, MCP status, voice) — that did not change.
    return { ...state, activity: [], tasks: {}, phase: "waiting", liveTranscript: "" };
  }

  if (message.kind !== "event") {
    return state; // "voice.interrupt" is handled imperatively before dispatch — never reaches here
  }
  const { event, payload } = message;

  switch (event) {
    case "speech.partial": {
      const { transcript } = payload as { transcript: string };
      return { ...state, liveTranscript: transcript };
    }
    case "speech.final": {
      const { transcript } = payload as { transcript: string };
      return {
        ...state,
        liveTranscript: "",
        activity: pushActivity(state.activity, {
          id: `speech-${Date.now()}-${Math.random()}`,
          at: now,
          kind: "user",
          text: transcript,
        }),
      };
    }
    case "task.created": {
      const { task } = payload as { task: Task };
      // Only delegated sub-tasks get a feed entry. A top-level task's text is the user's
      // own utterance, which the feed already showed — from speech.final when spoken, or
      // from the local echo when typed. Echoing it again here made every voice message
      // appear twice with the same timestamp.
      return {
        ...state,
        tasks: { ...state.tasks, [task.id]: task },
        activity: task.parentTaskId
          ? pushActivity(state.activity, {
              id: `${task.id}-created`,
              at: now,
              kind: "agent",
              text: task.userRequest,
              taskId: task.id,
            })
          : state.activity,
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
      const { taskId, toolCall } = payload as { taskId: string; toolCall: ToolCallRecord };
      const existing = state.tasks[taskId];
      return {
        ...state,
        phase: "acting",
        // Also recorded on the task itself, not just the feed, so expanding a task shows
        // what it actually did rather than an empty detail view.
        tasks: existing
          ? { ...state.tasks, [taskId]: { ...existing, toolCalls: [...existing.toolCalls, toolCall] } }
          : state.tasks,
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
      const { taskId, toolCall } = payload as { taskId: string; toolCall: ToolCallRecord };
      const existing = state.tasks[taskId];
      return {
        ...state,
        tasks: existing
          ? {
              ...state.tasks,
              [taskId]: {
                ...existing,
                toolCalls: existing.toolCalls.map((call) => (call.id === toolCall.id ? toolCall : call)),
              },
            }
          : state.tasks,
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

interface MicCapture {
  stream: MediaStream;
  audioContext: AudioContext;
  source: MediaStreamAudioSourceNode;
  processor: ScriptProcessorNode;
  silentGain: GainNode;
}

export interface JarvisConnection extends State {
  voiceActive: boolean;
  sendMessage(text: string): void;
  resetSession(): void;
  respondApproval(requestId: string, decision: ApprovalDecision): void;
  startVoice(): Promise<void>;
  stopVoice(): void;
}

export function useJarvisConnection(url: string): JarvisConnection {
  const [state, dispatch] = useReducer(reduce, INITIAL_STATE);
  const [voiceActive, setVoiceActive] = useState(false);
  const socketRef = useRef<WebSocket | null>(null);
  const micRef = useRef<MicCapture | null>(null);

  /**
   * Sends only when the socket is actually open.
   *
   * `socketRef.current?.send(...)` guards against a missing socket but not a closing or
   * reconnecting one, and `send()` on a non-OPEN socket throws InvalidStateError. The mic
   * processor fires every few milliseconds, so a daemon restart turned into a stream of
   * unhandled errors out of an audio callback nobody was catching.
   */
  const socketSend = useCallback((payload: string | ArrayBuffer): boolean => {
    const socket = socketRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) return false;
    socket.send(payload);
    return true;
  }, []);
  const currentAudioRef = useRef<HTMLAudioElement | null>(null);

  // Replies are synthesized one sentence at a time, so several audio frames arrive in
  // quick succession. Playing each on arrival made them overlap — it sounded like two
  // or three people talking at once. They queue and play in order instead.
  const audioQueueRef = useRef<string[]>([]);
  const isPlayingRef = useRef(false);
  const playNextRef = useRef<() => void>(() => undefined);

  const playNext = useCallback((): void => {
    if (isPlayingRef.current) return;
    const next = audioQueueRef.current.shift();
    if (next === undefined) {
      // Queue drained — reopen the barge-in window on the server.
      socketSend(JSON.stringify({ kind: "voice.playback_ended" }));
      return;
    }
    isPlayingRef.current = true;
    const audio = new Audio(next);
    currentAudioRef.current = audio;
    const finish = (): void => {
      URL.revokeObjectURL(next);
      if (currentAudioRef.current === audio) currentAudioRef.current = null;
      isPlayingRef.current = false;
      playNextRef.current();
    };
    audio.onended = finish;
    audio.onerror = finish;
    audio.play().catch(finish);
  }, []);
  playNextRef.current = playNext;

  /** Barge-in: drop anything queued as well as what is currently playing. */
  const stopPlayback = useCallback((): void => {
    for (const url of audioQueueRef.current) URL.revokeObjectURL(url);
    audioQueueRef.current = [];
    currentAudioRef.current?.pause();
    currentAudioRef.current = null;
    isPlayingRef.current = false;
  }, []);

  const stopVoice = useCallback(() => {
    const mic = micRef.current;
    if (mic) {
      mic.processor.disconnect();
      mic.source.disconnect();
      mic.silentGain.disconnect();
      for (const track of mic.stream.getTracks()) track.stop();
      void mic.audioContext.close();
      micRef.current = null;
    }
    socketSend(JSON.stringify({ kind: "voice.stop" }));
    setVoiceActive(false);
  }, []);

  useEffect(() => {
    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;

    const connect = (): void => {
      if (cancelled) return;
      // Empty until the daemon token has been read — connecting to "" would throw.
      if (!url) return;
      dispatch({ type: "connection", status: "connecting" });
      const socket = new WebSocket(url);
      socket.binaryType = "arraybuffer";
      socketRef.current = socket;

      socket.onopen = () => dispatch({ type: "connection", status: "connected" });
      socket.onmessage = (event: MessageEvent<string | ArrayBuffer>) => {
        if (event.data instanceof ArrayBuffer) {
          // One sentence of synthesized speech. Queue it; the player drains in order.
          const blob = new Blob([event.data], { type: "audio/mpeg" });
          audioQueueRef.current.push(URL.createObjectURL(blob));
          playNextRef.current();
          return;
        }
        try {
          const message = JSON.parse(event.data) as ServerMessage;
          if (message.kind === "voice.interrupt") {
            stopPlayback();
            return;
          }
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
    dispatch({ type: "local-user", text });
    socketSend(JSON.stringify({ kind: "chat.send", text }));
  }, []);

  const resetSession = useCallback(() => {
    stopPlayback();
    socketSend(JSON.stringify({ kind: "session.reset" }));
  }, [stopPlayback]);

  const respondApproval = useCallback((requestId: string, decision: ApprovalDecision) => {
    socketSend(JSON.stringify({ kind: "approval.respond", requestId, decision }));
  }, []);

  const startVoice = useCallback(async () => {
    if (micRef.current) return;
    // Echo cancellation is requested explicitly rather than left to the browser default:
    // the microphone stays open while Jarvis is speaking, so without it the mic hears the
    // reply through the speakers, the recognizer reports speech, and Jarvis barges in on
    // itself and abandons the rest of its own answer. Headphones avoid this entirely.
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch (error) {
      // Silent failure here means clicking the mic button visibly does nothing — this is
      // the only place that error is ever seen, so it goes to the same activity feed a
      // server-reported system.error would.
      console.error("getUserMedia failed", error);
      dispatch({
        type: "message",
        message: {
          kind: "event",
          event: "system.error",
          payload: { message: "Couldn't access the microphone — check System Settings → Privacy & Security → Microphone." },
        },
      });
      return;
    }
    const audioContext = new AudioContext();
    const source = audioContext.createMediaStreamSource(stream);
    // ScriptProcessorNode only fires onaudioprocess while connected through to the
    // destination — route through a zero-gain node so we get the callback without
    // echoing the mic back out the speakers.
    const processor = audioContext.createScriptProcessor(4096, 1, 1);
    const silentGain = audioContext.createGain();
    silentGain.gain.value = 0;

    processor.onaudioprocess = (event) => {
      const input = event.inputBuffer.getChannelData(0);
      const pcm = downsampleTo16kHzPCM(input, audioContext.sampleRate);
      // Nothing is listening any more — stop feeding audio rather than throwing on every frame.
      socketSend(pcm.buffer as ArrayBuffer);
    };

    source.connect(processor);
    processor.connect(silentGain);
    silentGain.connect(audioContext.destination);

    micRef.current = { stream, audioContext, source, processor, silentGain };
    socketSend(JSON.stringify({ kind: "voice.start" }));
    setVoiceActive(true);
  }, []);

  return { ...state, voiceActive, sendMessage, resetSession, respondApproval, startVoice, stopVoice };
}
