import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MemoryStore } from "./store.js";

describe("MemoryStore", () => {
  let dir: string;
  let store: MemoryStore;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "jarvis-memory-test-"));
    store = new MemoryStore(join(dir, "memory.db"));
  });

  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("remember() stores a record with sensible defaults", () => {
    const record = store.remember({ type: "preference", content: "prefers dark mode", source: "user_stated" });
    expect(record.id).toBeDefined();
    expect(record.confidence).toBe(0.8);
    expect(record.associations).toEqual([]);
    expect(record.createdAt).toBe(record.updatedAt);
  });

  it("recall() with no query returns most-recently-updated records first", () => {
    store.remember({ type: "preference", content: "first", source: "test" });
    store.remember({ type: "preference", content: "second", source: "test" });
    const results = store.recall();
    expect(results[0]?.content).toBe("second");
  });

  it("recall() filters by type", () => {
    store.remember({ type: "preference", content: "a preference", source: "test" });
    store.remember({ type: "person", content: "a person", source: "test" });
    const results = store.recall({ type: "person" });
    expect(results).toHaveLength(1);
    expect(results[0]?.content).toBe("a person");
  });

  it("recall() with a query finds matching content via full-text search", () => {
    store.remember({ type: "repository", content: "the jarvis monorepo lives at ~/Development/jarvis", source: "test" });
    store.remember({ type: "preference", content: "likes coffee in the morning", source: "test" });
    const results = store.recall({ query: "jarvis monorepo" });
    expect(results).toHaveLength(1);
    expect(results[0]?.content).toContain("jarvis monorepo");
  });

  it("recall() returns nothing for a query that matches no content", () => {
    store.remember({ type: "preference", content: "likes coffee", source: "test" });
    expect(store.recall({ query: "spaceships" })).toHaveLength(0);
  });

  it("recall() respects the limit option", () => {
    for (let i = 0; i < 10; i += 1) {
      store.remember({ type: "activity", content: `activity ${i}`, source: "test" });
    }
    expect(store.recall({ limit: 3 })).toHaveLength(3);
  });

  it("recall() touches lastUsedAt on returned records", () => {
    const record = store.remember({ type: "preference", content: "touch me", source: "test" });
    expect(record.lastUsedAt).toBeUndefined();
    const [recalled] = store.recall({ query: "touch me" });
    expect(recalled?.lastUsedAt).toBeDefined();
  });

  it("forget() deletes a record and it no longer shows up in recall", () => {
    const record = store.remember({ type: "preference", content: "temporary fact", source: "test" });
    expect(store.forget(record.id)).toBe(true);
    expect(store.recall({ query: "temporary" })).toHaveLength(0);
  });

  it("forget() returns false for an unknown id", () => {
    expect(store.forget("does-not-exist")).toBe(false);
  });
});

describe("clear", () => {
  let dir: string;
  let store: MemoryStore;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "jarvis-memory-clear-"));
    store = new MemoryStore(join(dir, "memory.db"));
  });
  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("removes everything and reports how many went", () => {
    store.remember({ content: "teal is the favourite colour", source: "test", type: "preference" });
    store.remember({ content: "works at Acme Corp", source: "test", type: "workspace" });
    expect(store.count()).toBe(2);

    expect(store.clear()).toBe(2);
    expect(store.count()).toBe(0);
    expect(store.recall({ query: "teal" })).toEqual([]);
  });

  it("clears the search index too, so a wiped record can't still match", () => {
    // The FTS index is a separate table; clearing only `memory` would leave rows that
    // match a query and then resolve to nothing on the join.
    store.remember({ content: "a distinctive phrase worth finding", source: "test", type: "preference" });
    store.clear();
    store.remember({ content: "something else entirely", source: "test", type: "preference" });

    expect(store.recall({ query: "distinctive phrase" })).toEqual([]);
    expect(store.count()).toBe(1);
  });

  it("can clear a single type and leave the rest", () => {
    store.remember({ content: "prefers dark mode", source: "test", type: "preference" });
    store.remember({ content: "the billing project is Ledger", source: "test", type: "terminology" });

    expect(store.clear("preference")).toBe(1);
    expect(store.count()).toBe(1);
    expect(store.recall({ query: "Ledger" })).toHaveLength(1);
  });
});
