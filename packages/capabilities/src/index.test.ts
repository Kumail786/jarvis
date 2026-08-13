import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { Capability, ExecutionContext } from "@jarvis/core";
import { CapabilityInputError, CapabilityNotFoundError, CapabilityRegistry } from "./index.js";

function makeContext(): ExecutionContext {
  return {
    taskId: "task-1",
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  };
}

function makeCapability(overrides: Partial<Capability> = {}): Capability {
  return {
    id: "test.echo",
    name: "Echo",
    description: "Echoes its input back",
    provider: "test",
    riskLevel: "read_safe",
    inputSchema: z.object({ message: z.string() }),
    outputSchema: z.object({ message: z.string() }),
    execute: async (input) => input,
    ...overrides,
  };
}

describe("CapabilityRegistry", () => {
  it("registers and retrieves a capability by id", () => {
    const registry = new CapabilityRegistry();
    const capability = makeCapability();
    registry.register(capability);
    expect(registry.get("test.echo")).toBe(capability);
    expect(registry.has("test.echo")).toBe(true);
    expect(registry.has("nope")).toBe(false);
  });

  it("rejects registering a duplicate id", () => {
    const registry = new CapabilityRegistry();
    registry.register(makeCapability());
    expect(() => registry.register(makeCapability())).toThrow(/already registered/);
  });

  it("filters capabilities by risk level", () => {
    const registry = new CapabilityRegistry();
    registry.registerAll([
      makeCapability({ id: "a", riskLevel: "read_safe" }),
      makeCapability({ id: "b", riskLevel: "dangerous" }),
      makeCapability({ id: "c", riskLevel: "read_safe" }),
    ]);
    expect(registry.listByRisk("read_safe").map((c) => c.id).sort()).toEqual(["a", "c"]);
    expect(registry.listByRisk("dangerous").map((c) => c.id)).toEqual(["b"]);
  });

  it("describeAll strips handlers and exposes JSON Schema instead of zod", () => {
    const registry = new CapabilityRegistry();
    registry.register(makeCapability());
    const [descriptor] = registry.describeAll();
    expect(descriptor).toBeDefined();
    expect(descriptor).not.toHaveProperty("execute");
    expect(descriptor).not.toHaveProperty("inputSchema");
    expect(descriptor?.inputJsonSchema).toMatchObject({
      type: "object",
      properties: { message: { type: "string" } },
    });
  });

  it("execute() validates input against the zod schema before calling the handler", async () => {
    const registry = new CapabilityRegistry();
    const handler = vi.fn(async (input: { message: string }) => input);
    registry.register(makeCapability({ execute: handler }));

    await expect(registry.execute("test.echo", { message: "hi" }, makeContext())).resolves.toEqual({
      message: "hi",
    });
    expect(handler).toHaveBeenCalledTimes(1);

    await expect(registry.execute("test.echo", { message: 42 }, makeContext())).rejects.toThrow(
      CapabilityInputError,
    );
    expect(handler).toHaveBeenCalledTimes(1); // not called again for the invalid input
  });

  it("execute() throws CapabilityNotFoundError for an unknown id", async () => {
    const registry = new CapabilityRegistry();
    await expect(registry.execute("does.not.exist", {}, makeContext())).rejects.toThrow(CapabilityNotFoundError);
  });
});
