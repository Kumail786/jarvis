import type { CapabilityDescriptor, RiskLevel } from "@jarvis/core";
import type { McpServerSummary } from "../lib/types.js";

const RISK_ORDER: RiskLevel[] = ["read_safe", "local_modification", "external_consequential", "dangerous"];
const RISK_LABEL: Record<RiskLevel, string> = {
  read_safe: "Read/safe",
  local_modification: "Local mod.",
  external_consequential: "External",
  dangerous: "Dangerous",
};

function groupByProvider(capabilities: CapabilityDescriptor[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const c of capabilities) {
    counts.set(c.provider, (counts.get(c.provider) ?? 0) + 1);
  }
  return counts;
}

export function SystemPanel({
  capabilities,
  mcpServers,
}: {
  capabilities: CapabilityDescriptor[];
  mcpServers: McpServerSummary[];
}) {
  const byRisk = RISK_ORDER.map((risk) => ({
    risk,
    count: capabilities.filter((c) => c.riskLevel === risk).length,
  }));
  const byProvider = [...groupByProvider(capabilities).entries()].sort((a, b) => b[1] - a[1]);

  return (
    <div className="panel-section">
      <h2 className="panel-heading">Capabilities <span className="panel-count">{capabilities.length}</span></h2>
      <div className="risk-bars">
        {byRisk.map(({ risk, count }) => (
          <div key={risk} className="risk-bar-row">
            <span className="risk-bar-label">{RISK_LABEL[risk]}</span>
            <span className="risk-bar-count">{count}</span>
          </div>
        ))}
      </div>

      <div className="provider-list">
        {byProvider.map(([provider, count]) => (
          <div key={provider} className="provider-row">
            <span className="provider-name">{provider}</span>
            <span className="provider-count">{count}</span>
          </div>
        ))}
      </div>

      <h2 className="panel-heading panel-heading-spaced">MCP servers</h2>
      {mcpServers.length === 0 && <div className="panel-empty">None configured.</div>}
      {mcpServers.map((server) => (
        <div key={server.name} className="mcp-row">
          <span className={`mcp-dot mcp-${server.status}`} aria-hidden="true" />
          <span className="mcp-name">{server.name}</span>
          <span className="mcp-tools">{server.toolCount} tools</span>
        </div>
      ))}
    </div>
  );
}
