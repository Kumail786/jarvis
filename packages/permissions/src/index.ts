import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { ApprovalDecision, ApprovalRequest, Capability, PermissionRule } from "@jarvis/core";

export interface ApprovalPrompter {
  /** Ask the human. The CLI implements this with a readline y/n; the dashboard (Phase 4) with a UI prompt. */
  requestApproval(request: ApprovalRequest): Promise<ApprovalDecision>;
}

export interface PermissionEvaluation {
  allowed: boolean;
  decision: ApprovalDecision | "auto";
  reason: string;
}

function summarize(capability: Capability, input: unknown): string {
  const inputPreview = JSON.stringify(input);
  const truncated = inputPreview.length > 160 ? `${inputPreview.slice(0, 160)}…` : inputPreview;
  return `${capability.name} (${capability.id}) with input ${truncated}`;
}

/**
 * Central permission gateway (PLAN.md §6/§22–23). No capability may bypass this —
 * the CapabilityRegistry only executes a call after the gateway approves it.
 */
export class PermissionGateway {
  private readonly sessionAllowed = new Set<string>();
  private persistentRules: PermissionRule[];

  constructor(
    private readonly prompter: ApprovalPrompter,
    private readonly rulesFilePath: string,
  ) {
    this.persistentRules = this.loadRules();
  }

  private loadRules(): PermissionRule[] {
    if (!existsSync(this.rulesFilePath)) return [];
    try {
      const raw = readFileSync(this.rulesFilePath, "utf8");
      return JSON.parse(raw) as PermissionRule[];
    } catch {
      return [];
    }
  }

  private persistRule(rule: PermissionRule): void {
    this.persistentRules.push(rule);
    mkdirSync(dirname(this.rulesFilePath), { recursive: true });
    writeFileSync(this.rulesFilePath, JSON.stringify(this.persistentRules, null, 2), "utf8");
  }

  async evaluate(capability: Capability, input: unknown): Promise<PermissionEvaluation> {
    if (capability.riskLevel === "read_safe") {
      return { allowed: true, decision: "auto", reason: "read/safe — always automatic" };
    }

    if (capability.riskLevel === "local_modification") {
      return { allowed: true, decision: "auto", reason: "local modification — automatic, logged" };
    }

    // external_consequential and dangerous both require approval by default. Dangerous
    // capabilities always prompt fresh — persistent/session rules never apply to them
    // (PLAN.md §6: "Strong explicit approval" every time).
    if (capability.riskLevel === "external_consequential") {
      if (this.sessionAllowed.has(capability.id)) {
        return { allowed: true, decision: "allow_for_session", reason: "approved earlier this session" };
      }
      const rule = this.persistentRules.find((r) => r.scope === "capability" && r.target === capability.id);
      if (rule) {
        return rule.decision === "deny"
          ? { allowed: false, decision: "deny", reason: "denied by persistent rule" }
          : { allowed: true, decision: rule.decision, reason: "allowed by persistent rule" };
      }
    }

    const request: ApprovalRequest = {
      id: randomUUID(),
      capabilityId: capability.id,
      riskLevel: capability.riskLevel,
      summary: summarize(capability, input),
      input,
      requestedAt: new Date().toISOString(),
    };

    const decision = await this.prompter.requestApproval(request);

    if (decision === "deny") {
      return { allowed: false, decision, reason: "denied by user" };
    }
    if (decision === "allow_for_session" && capability.riskLevel !== "dangerous") {
      this.sessionAllowed.add(capability.id);
    }
    if (decision === "persistent_allow" && capability.riskLevel !== "dangerous") {
      this.persistRule({
        scope: "capability",
        target: capability.id,
        decision,
        createdAt: new Date().toISOString(),
      });
    }
    return { allowed: true, decision, reason: "approved by user" };
  }
}
