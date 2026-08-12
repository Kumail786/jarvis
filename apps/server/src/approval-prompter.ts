import type { ApprovalDecision, ApprovalRequest } from "@jarvis/core";
import type { ApprovalPrompter } from "@jarvis/permissions";

/**
 * Approval flow over the wire (PLAN.md §23) — a headless daemon has no terminal to
 * prompt, so it broadcasts the request to every connected client (the dashboard
 * renders it in its Approvals panel) and waits for any client to respond. Requests
 * also stay in `listPending()` so a client that connects *after* the broadcast can
 * still discover and answer them, instead of only reacting live.
 */
export class WebSocketApprovalPrompter implements ApprovalPrompter {
  private readonly pending = new Map<string, (decision: ApprovalDecision) => void>();
  private readonly requests = new Map<string, ApprovalRequest>();

  constructor(private readonly broadcast: (message: unknown) => void) {}

  requestApproval(request: ApprovalRequest): Promise<ApprovalDecision> {
    this.requests.set(request.id, request);
    this.broadcast({ kind: "event", event: "approval.requested", payload: { request } });
    return new Promise((resolve) => {
      this.pending.set(request.id, resolve);
    });
  }

  respond(requestId: string, decision: ApprovalDecision): boolean {
    const resolver = this.pending.get(requestId);
    if (!resolver) return false;
    this.pending.delete(requestId);
    this.requests.delete(requestId);
    resolver(decision);
    this.broadcast({ kind: "event", event: "approval.resolved", payload: { requestId, decision } });
    return true;
  }

  listPending(): ApprovalRequest[] {
    return [...this.requests.values()];
  }
}
