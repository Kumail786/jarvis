import type { ApprovalDecision, ApprovalRequest } from "@jarvis/core";

const RISK_LABEL: Record<ApprovalRequest["riskLevel"], string> = {
  read_safe: "read/safe",
  local_modification: "local",
  external_consequential: "external",
  dangerous: "dangerous",
};

export function ApprovalsPanel({
  requests,
  onRespond,
}: {
  requests: ApprovalRequest[];
  onRespond: (requestId: string, decision: ApprovalDecision) => void;
}) {
  if (requests.length === 0) return null;

  return (
    <div className="panel-section approvals">
      <h2 className="panel-heading">
        Approvals needed <span className="panel-count panel-count-alert">{requests.length}</span>
      </h2>
      {requests.map((request) => (
        <div key={request.id} className={`approval-card risk-${request.riskLevel}`}>
          <div className="approval-risk">{RISK_LABEL[request.riskLevel]}</div>
          <div className="approval-summary">{request.summary}</div>
          <div className="approval-actions">
            <button className="approve" onClick={() => onRespond(request.id, "allow_once")}>
              Allow once
            </button>
            <button className="approve-session" onClick={() => onRespond(request.id, "allow_for_session")}>
              Session
            </button>
            <button className="approve-persistent" onClick={() => onRespond(request.id, "persistent_allow")}>
              Always
            </button>
            <button className="deny" onClick={() => onRespond(request.id, "deny")}>
              Deny
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}
