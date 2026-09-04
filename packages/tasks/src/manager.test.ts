import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventBus } from "@jarvis/events";
import { TaskManager } from "./manager.js";
import { TaskStore } from "./store.js";

describe("TaskManager", () => {
  let dir: string;
  let store: TaskStore;
  let events: EventBus;
  let manager: TaskManager;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "jarvis-taskmanager-test-"));
    store = new TaskStore(join(dir, "jarvis.db"));
    events = new EventBus();
    manager = new TaskManager(store, events);
  });

  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("create() persists a pending task and emits task.created", () => {
    const events_seen: string[] = [];
    events.on("task.created", ({ task }) => events_seen.push(task.id));

    const task = manager.create("open Calculator");
    expect(task.status).toBe("pending");
    expect(manager.get(task.id)).toEqual(task);
    expect(events_seen).toEqual([task.id]);
  });

  it("setStatus transitions to running sets startedAt and emits task.started", () => {
    const task = manager.create("do a thing");
    let started = false;
    events.on("task.started", ({ taskId }) => {
      started = taskId === task.id;
    });

    const updated = manager.setStatus(task.id, "running");
    expect(updated.startedAt).toBeDefined();
    expect(started).toBe(true);
  });

  it("setStatus to completed sets completedAt and emits task.completed with the result", () => {
    const task = manager.create("do a thing");
    manager.setResult(task.id, "all done");
    let result: string | undefined;
    events.on("task.completed", (payload) => {
      result = payload.result;
    });

    const updated = manager.setStatus(task.id, "completed");
    expect(updated.completedAt).toBeDefined();
    expect(result).toBe("all done");
  });

  it("setStatus to failed emits task.failed with the error", () => {
    const task = manager.create("do a thing");
    manager.setError(task.id, "boom");
    let error: string | undefined;
    events.on("task.failed", (payload) => {
      error = payload.error;
    });
    manager.setStatus(task.id, "failed");
    expect(error).toBe("boom");
  });

  it("addToolCall records the call and emits tool.started", () => {
    const task = manager.create("do a thing");
    let started = false;
    events.on("tool.started", ({ taskId }) => {
      started = taskId === task.id;
    });

    const updated = manager.addToolCall(task.id, {
      id: "call-1",
      capabilityId: "desktop.app.launch",
      input: { app: "Calculator" },
      status: "running",
      startedAt: new Date().toISOString(),
    });
    expect(updated.toolCalls).toHaveLength(1);
    expect(started).toBe(true);
  });

  it("updateToolCall patches the call and emits tool.completed on completion", () => {
    const task = manager.create("do a thing");
    manager.addToolCall(task.id, {
      id: "call-1",
      capabilityId: "desktop.app.launch",
      input: {},
      status: "running",
      startedAt: new Date().toISOString(),
    });

    let completedOutput: unknown;
    events.on("tool.completed", ({ toolCall }) => {
      completedOutput = toolCall.output;
    });

    const updated = manager.updateToolCall(task.id, "call-1", {
      output: { pid: 123 },
      status: "completed",
      completedAt: new Date().toISOString(),
    });
    expect(updated.toolCalls[0]?.status).toBe("completed");
    expect(completedOutput).toEqual({ pid: 123 });
  });

  it("updateToolCall throws for an unknown tool call id", () => {
    const task = manager.create("do a thing");
    expect(() => manager.updateToolCall(task.id, "nope", { status: "completed" })).toThrow(/Unknown tool call/);
  });

  it("addLog appends a timestamped entry", () => {
    const task = manager.create("do a thing");
    const updated = manager.addLog(task.id, { level: "info", message: "hello" });
    expect(updated.logs).toHaveLength(1);
    expect(updated.logs[0]?.message).toBe("hello");
    expect(updated.logs[0]?.timestamp).toBeDefined();
  });

  it("addArtifact assigns an id and createdAt", () => {
    const task = manager.create("do a thing");
    const updated = manager.addArtifact(task.id, { kind: "file", description: "a screenshot", path: "/tmp/x.png" });
    expect(updated.artifacts).toHaveLength(1);
    expect(updated.artifacts[0]?.id).toBeDefined();
    expect(updated.artifacts[0]?.createdAt).toBeDefined();
  });

  it("throws when mutating an unknown task id", () => {
    expect(() => manager.setResult("unknown-id", "x")).toThrow(/Unknown task/);
  });

  it("list() supports filtering by status", () => {
    const a = manager.create("a");
    manager.create("b");
    manager.setStatus(a.id, "completed");
    expect(manager.list({ status: "completed" }).map((t) => t.id)).toEqual([a.id]);
  });

  it("recoverOrphanedTasks fails every non-terminal task and leaves terminal ones alone", () => {
    const pending = manager.create("still pending");
    const running = manager.create("was running");
    manager.setStatus(running.id, "running");
    const waitingForUser = manager.create("asked the user something");
    manager.setStatus(waitingForUser.id, "waiting_for_user");
    const completed = manager.create("already done");
    manager.setStatus(completed.id, "completed");
    const failed = manager.create("already failed");
    manager.setError(failed.id, "some earlier error");
    manager.setStatus(failed.id, "failed");

    const orphaned = manager.recoverOrphanedTasks("Interrupted by restart");
    expect(orphaned.map((t) => t.id).sort()).toEqual([pending.id, running.id, waitingForUser.id].sort());

    expect(manager.get(pending.id)?.status).toBe("failed");
    expect(manager.get(pending.id)?.error).toBe("Interrupted by restart");
    expect(manager.get(running.id)?.status).toBe("failed");
    expect(manager.get(waitingForUser.id)?.status).toBe("failed");

    // Already-terminal tasks are untouched, including the original error message.
    expect(manager.get(completed.id)?.status).toBe("completed");
    expect(manager.get(failed.id)?.status).toBe("failed");
    expect(manager.get(failed.id)?.error).toBe("some earlier error");
  });
});
