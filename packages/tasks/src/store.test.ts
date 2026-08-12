import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Task } from "@jarvis/core";
import { TaskStore } from "./store.js";

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: crypto.randomUUID(),
    userRequest: "do something",
    status: "pending",
    toolCalls: [],
    artifacts: [],
    logs: [],
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

describe("TaskStore", () => {
  let dir: string;
  let store: TaskStore;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "jarvis-taskstore-test-"));
    store = new TaskStore(join(dir, "jarvis.db"));
  });

  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("saves and retrieves a task by id", () => {
    const task = makeTask();
    store.save(task);
    expect(store.get(task.id)).toEqual(task);
  });

  it("returns undefined for an unknown id", () => {
    expect(store.get("does-not-exist")).toBeUndefined();
  });

  it("upserts on save — a second save with the same id overwrites", () => {
    const task = makeTask({ status: "pending" });
    store.save(task);
    store.save({ ...task, status: "completed", result: "done" });
    expect(store.get(task.id)?.status).toBe("completed");
    expect(store.get(task.id)?.result).toBe("done");
  });

  it("lists tasks filtered by status", () => {
    store.save(makeTask({ status: "pending" }));
    store.save(makeTask({ status: "completed" }));
    store.save(makeTask({ status: "completed" }));
    expect(store.list({ status: "completed" })).toHaveLength(2);
    expect(store.list({ status: "pending" })).toHaveLength(1);
  });

  it("lists tasks newest-first and respects limit", () => {
    const t1 = makeTask({ createdAt: "2024-01-01T00:00:00.000Z" });
    const t2 = makeTask({ createdAt: "2024-01-02T00:00:00.000Z" });
    const t3 = makeTask({ createdAt: "2024-01-03T00:00:00.000Z" });
    store.save(t1);
    store.save(t2);
    store.save(t3);
    const results = store.list({ limit: 2 });
    expect(results.map((t) => t.id)).toEqual([t3.id, t2.id]);
  });

  it("preserves parentTaskId across save/load", () => {
    const parent = makeTask();
    const child = makeTask({ parentTaskId: parent.id });
    store.save(parent);
    store.save(child);
    expect(store.get(child.id)?.parentTaskId).toBe(parent.id);
  });
});
