import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { ApprovalDecision, ApprovalRequest, PermissionRule } from "@jarvis/core";

export interface ApprovalPrompter {
  /** Ask the human. The CLI implements this with a readline prompt; the daemon over the wire. */
  requestApproval(request: ApprovalRequest): Promise<ApprovalDecision>;
}

/**
 * Persistent "always allow" rules, kept across restarts.
 *
 * Enforcement itself lives in the agent's permission callback (`@jarvis/agents`
 * policy.ts) rather than here. The previous PermissionGateway sat in front of the
 * one loop we controlled, which meant any path that didn't go through that loop —
 * notably a full-tools Claude Code delegation — skipped policy entirely. The callback
 * is invoked by the agent harness for every tool call it makes, so there is no
 * longer a second path to protect.
 */
export class PermissionRuleStore {
  private rules: PermissionRule[];

  constructor(private readonly filePath: string) {
    this.rules = this.load();
  }

  private load(): PermissionRule[] {
    if (!existsSync(this.filePath)) return [];
    try {
      return JSON.parse(readFileSync(this.filePath, "utf8")) as PermissionRule[];
    } catch {
      return [];
    }
  }

  /** Dangerous actions are never covered by a standing rule — they ask every time. */
  isAllowed(target: string): boolean {
    return this.rules.some(
      (rule) => rule.scope === "capability" && rule.target === target && rule.decision !== "deny",
    );
  }

  isDenied(target: string): boolean {
    return this.rules.some(
      (rule) => rule.scope === "capability" && rule.target === target && rule.decision === "deny",
    );
  }

  add(rule: PermissionRule): void {
    this.rules.push(rule);
    mkdirSync(dirname(this.filePath), { recursive: true });
    writeFileSync(this.filePath, JSON.stringify(this.rules, null, 2), "utf8");
  }

  list(): readonly PermissionRule[] {
    return this.rules;
  }
}
