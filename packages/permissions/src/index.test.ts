import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { ApprovalDecision, Capability, RiskLevel } from "@jarvis/core";
import { PermissionGateway, type ApprovalPrompter } from "./index.js";

function makeCapability(id: string, riskLevel: RiskLevel): Capability {
  return {
    id,
    name: id,
    description: "test capability",
    provider: "test",
    riskLevel,
    inputSchema: z.object({}),
    outputSchema: z.unknown(),
    execute: async () => undefined,
  };
}

function makePrompter(decision: ApprovalDecision): ApprovalPrompter & { calls: number } {
  const prompter = {
    calls: 0,
    async requestApproval() {
      prompter.calls += 1;
      return decision;
    },
  };
  return prompter;
}

describe("PermissionGateway", () => {
  let dir: string;
  let rulesPath: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "jarvis-permissions-test-"));
    rulesPath = join(dir, "permissions.json");
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("auto-allows read_safe without prompting", async () => {
    const prompter = makePrompter("deny");
    const gateway = new PermissionGateway(prompter, rulesPath);
    const result = await gateway.evaluate(makeCapability("fs.read", "read_safe"), {});
    expect(result.allowed).toBe(true);
    expect(result.decision).toBe("auto");
    expect(prompter.calls).toBe(0);
  });

  it("auto-allows local_modification without prompting", async () => {
    const prompter = makePrompter("deny");
    const gateway = new PermissionGateway(prompter, rulesPath);
    const result = await gateway.evaluate(makeCapability("fs.write", "local_modification"), {});
    expect(result.allowed).toBe(true);
    expect(result.decision).toBe("auto");
    expect(prompter.calls).toBe(0);
  });

  it("denies external_consequential when the user denies", async () => {
    const prompter = makePrompter("deny");
    const gateway = new PermissionGateway(prompter, rulesPath);
    const result = await gateway.evaluate(makeCapability("git.push", "external_consequential"), {});
    expect(result.allowed).toBe(false);
    expect(prompter.calls).toBe(1);
  });

  it("allow_once approves this call but prompts again next time", async () => {
    const prompter = makePrompter("allow_once");
    const gateway = new PermissionGateway(prompter, rulesPath);
    const capability = makeCapability("git.push", "external_consequential");

    const first = await gateway.evaluate(capability, {});
    expect(first.allowed).toBe(true);
    const second = await gateway.evaluate(capability, {});
    expect(second.allowed).toBe(true);
    expect(prompter.calls).toBe(2);
  });

  it("allow_for_session skips prompting on subsequent calls in the same instance", async () => {
    const prompter = makePrompter("allow_for_session");
    const gateway = new PermissionGateway(prompter, rulesPath);
    const capability = makeCapability("git.push", "external_consequential");

    const first = await gateway.evaluate(capability, {});
    expect(first.allowed).toBe(true);
    expect(prompter.calls).toBe(1);

    const second = await gateway.evaluate(capability, {});
    expect(second.allowed).toBe(true);
    expect(second.decision).toBe("allow_for_session");
    expect(prompter.calls).toBe(1); // not prompted again
  });

  it("persistent_allow survives a new PermissionGateway instance pointed at the same file", async () => {
    const capability = makeCapability("git.push", "external_consequential");

    const firstGateway = new PermissionGateway(makePrompter("persistent_allow"), rulesPath);
    const firstResult = await firstGateway.evaluate(capability, {});
    expect(firstResult.allowed).toBe(true);

    const secondPrompter = makePrompter("deny");
    const secondGateway = new PermissionGateway(secondPrompter, rulesPath);
    const secondResult = await secondGateway.evaluate(capability, {});
    expect(secondResult.allowed).toBe(true);
    expect(secondResult.decision).toBe("persistent_allow");
    expect(secondPrompter.calls).toBe(0); // never asked — the persisted rule short-circuited it
  });

  it("dangerous-tier capabilities always prompt fresh, ignoring session and persistent rules", async () => {
    const capability = makeCapability("infra.destroy", "dangerous");

    // Even a "persistent_allow" answer must not be persisted or remembered for dangerous tier.
    const prompter = makePrompter("persistent_allow");
    const gateway = new PermissionGateway(prompter, rulesPath);
    await gateway.evaluate(capability, {});
    await gateway.evaluate(capability, {});
    expect(prompter.calls).toBe(2); // prompted every time, no session/persistent shortcut

    const freshGateway = new PermissionGateway(makePrompter("deny"), rulesPath);
    const result = await freshGateway.evaluate(capability, {});
    expect(result.allowed).toBe(false); // no rule was ever persisted for the dangerous capability
  });

  it("includes a truncated input preview in the approval request summary", async () => {
    const capture = vi.fn(async () => "deny" as ApprovalDecision);
    const gateway = new PermissionGateway({ requestApproval: capture }, rulesPath);
    await gateway.evaluate(makeCapability("git.push", "external_consequential"), { branch: "main" });
    expect(capture).toHaveBeenCalledWith(
      expect.objectContaining({ summary: expect.stringContaining("branch") }),
    );
  });
});
