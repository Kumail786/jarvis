import { describe, expect, it } from "vitest";
import type { Task } from "@jarvis/core";
import { INITIAL_STATE, reduce, type Action, type State } from "./useJarvisConnection.js";

function task(overrides: Partial<Task> = {}): Task {
  return {
    id: "task-1",
    userRequest: "السلام علیکم کیا حال ہیں؟",
    status: "pending",
    toolCalls: [],
    artifacts: [],
    logs: [],
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

function apply(state: State, ...actions: Action[]): State {
  return actions.reduce(reduce, state);
}

const userEntries = (state: State): string[] =>
  state.activity.filter((entry) => entry.kind === "user").map((entry) => entry.text);

describe("conversation feed", () => {
  it("shows a spoken utterance exactly once", () => {
    // Regression: the feed listed every voice message twice with an identical timestamp,
    // because speech.final and the task.created that follows it both echoed the text.
    const transcript = "السلام علیکم کیا حال ہیں؟";
    const state = apply(
      INITIAL_STATE,
      { type: "message", message: { kind: "event", event: "speech.final", payload: { transcript } } as never },
      { type: "message", message: { kind: "event", event: "task.created", payload: { task: task({ userRequest: transcript }) } } as never },
    );

    expect(userEntries(state)).toEqual([transcript]);
  });

  it("shows a typed message exactly once", () => {
    const text = "what's on my calendar";
    const state = apply(
      INITIAL_STATE,
      { type: "local-user", text },
      { type: "message", message: { kind: "event", event: "task.created", payload: { task: task({ userRequest: text }) } } as never },
    );

    expect(userEntries(state)).toEqual([text]);
  });

  it("still records the task even though it no longer echoes it", () => {
    const state = apply(INITIAL_STATE, {
      type: "message",
      message: { kind: "event", event: "task.created", payload: { task: task() } } as never,
    });

    expect(Object.keys(state.tasks)).toEqual(["task-1"]);
  });

  it("does show delegated sub-tasks in the feed", () => {
    // Sub-agent work is not something the user said, so it is the one case that
    // should still surface as its own entry.
    const state = apply(INITIAL_STATE, {
      type: "message",
      message: {
        kind: "event",
        event: "task.created",
        payload: { task: task({ id: "sub-1", parentTaskId: "task-1", userRequest: "research the docs" }) },
      } as never,
    });

    const agentEntries = state.activity.filter((entry) => entry.kind === "agent");
    expect(agentEntries).toHaveLength(1);
    expect(agentEntries[0]?.text).toBe("research the docs");
  });

  it("clears the live transcript once the final one lands", () => {
    const state = apply(
      INITIAL_STATE,
      { type: "message", message: { kind: "event", event: "speech.partial", payload: { transcript: "السلام" } } as never },
      { type: "message", message: { kind: "event", event: "speech.final", payload: { transcript: "السلام علیکم" } } as never },
    );

    expect(state.liveTranscript).toBe("");
  });
});

describe("snapshot handling", () => {
  it("survives a snapshot missing fields the server no longer sends", () => {
    // Regression: the server dropped activeAgents/mcpServers and the UI spread them
    // anyway, which threw and rendered a blank window.
    const state = reduce(INITIAL_STATE, {
      type: "message",
      message: { kind: "snapshot", data: { capabilities: [], recentTasks: [] } } as never,
    });

    expect(state.mcpServers).toEqual([]);
    expect(state.tasks).toEqual({});
    expect(state.voice).toBe(false);
  });

  it("reads voice availability from the snapshot", () => {
    const state = reduce(INITIAL_STATE, {
      type: "message",
      message: { kind: "snapshot", data: { voice: true } } as never,
    });

    expect(state.voice).toBe(true);
  });
});

describe("tool calls", () => {
  it("attaches tool calls to their task so the detail view has content", () => {
    const call = { id: "call-1", capabilityId: "media.play_pause", input: {}, status: "running" as const };
    const state = apply(
      INITIAL_STATE,
      { type: "message", message: { kind: "event", event: "task.created", payload: { task: task() } } as never },
      { type: "message", message: { kind: "event", event: "tool.started", payload: { taskId: "task-1", toolCall: call } } as never },
    );

    expect(state.tasks["task-1"]?.toolCalls).toHaveLength(1);
  });

  it("replaces the running call in place when it completes rather than appending", () => {
    const started = { id: "call-1", capabilityId: "media.play_pause", input: {}, status: "running" as const };
    const done = { ...started, status: "completed" as const, output: { ok: true } };
    const state = apply(
      INITIAL_STATE,
      { type: "message", message: { kind: "event", event: "task.created", payload: { task: task() } } as never },
      { type: "message", message: { kind: "event", event: "tool.started", payload: { taskId: "task-1", toolCall: started } } as never },
      { type: "message", message: { kind: "event", event: "tool.completed", payload: { taskId: "task-1", toolCall: done } } as never },
    );

    const calls = state.tasks["task-1"]?.toolCalls ?? [];
    expect(calls).toHaveLength(1);
    expect(calls[0]?.status).toBe("completed");
  });
});

describe("session reset", () => {
  it("clears the transcript but keeps what describes the daemon", () => {
    const withHistory = apply(
      INITIAL_STATE,
      { type: "message", message: { kind: "snapshot", data: { capabilities: [], voice: true, mcpServers: [{ name: "linear", status: "connected", toolCount: 40 }] } } as never },
      { type: "local-user", text: "hello" },
      { type: "message", message: { kind: "event", event: "task.created", payload: { task: task() } } as never },
    );
    expect(withHistory.activity.length).toBeGreaterThan(0);

    const afterReset = reduce(withHistory, { type: "message", message: { kind: "session.reset" } as never });

    expect(afterReset.activity).toEqual([]);
    expect(afterReset.tasks).toEqual({});
    expect(afterReset.phase).toBe("waiting");
    expect(afterReset.liveTranscript).toBe("");
    // Connection-level facts are unchanged by starting a new conversation.
    expect(afterReset.voice).toBe(true);
    expect(afterReset.mcpServers).toHaveLength(1);
  });
});
