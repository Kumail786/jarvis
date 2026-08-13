import { useState } from "react";
import type { CapabilityDescriptor, RiskLevel } from "@jarvis/core";
import type { McpServerSummary } from "../lib/types.js";

const RISK_ORDER: RiskLevel[] = ["read_safe", "local_modification", "external_consequential", "dangerous"];
const RISK_LABEL: Record<RiskLevel, string> = {
  read_safe: "Read/safe",
  local_modification: "Local mod.",
  external_consequential: "External",
  dangerous: "Dangerous",
};
const RISK_CLASS: Record<RiskLevel, string> = {
  read_safe: "risk-safe",
  local_modification: "risk-local",
  external_consequential: "risk-external",
  dangerous: "risk-dangerous",
};

/** MCP states the agent harness reports, mapped to the three dot colours we render. */
function mcpDotClass(status: string): string {
  if (status === "connected") return "mcp-connected";
  if (status === "failed" || status === "disabled") return "mcp-failed";
  return "mcp-pending";
}

function ProviderGroup({ provider, capabilities }: { provider: string; capabilities: CapabilityDescriptor[] }) {
  const [open, setOpen] = useState(false);

  return (
    <div className={`provider-group ${open ? "provider-group-open" : ""}`}>
      <button type="button" className="provider-row" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className={`task-row-chevron ${open ? "task-row-chevron-open" : ""}`} aria-hidden="true">
          ›
        </span>
        <span className="provider-name">{provider}</span>
        <span className="provider-count">{capabilities.length}</span>
      </button>
      {open && (
        <div className="capability-list">
          {capabilities.map((capability) => (
            <div key={capability.id} className="capability-row" title={capability.description}>
              <span className={`risk-dot ${RISK_CLASS[capability.riskLevel]}`} aria-hidden="true" />
              <span className="capability-id">{capability.id}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function SystemPanel({
  capabilities,
  mcpServers,
  voice,
}: {
  capabilities: CapabilityDescriptor[];
  mcpServers: McpServerSummary[];
  voice: boolean;
}) {
  const [filter, setFilter] = useState("");
  const query = filter.trim().toLowerCase();
  const matching = query
    ? capabilities.filter((c) => c.id.toLowerCase().includes(query) || c.description.toLowerCase().includes(query))
    : capabilities;

  const byRisk = RISK_ORDER.map((risk) => ({
    risk,
    count: matching.filter((c) => c.riskLevel === risk).length,
  }));

  const byProvider = new Map<string, CapabilityDescriptor[]>();
  for (const capability of matching) {
    const group = byProvider.get(capability.provider) ?? [];
    group.push(capability);
    byProvider.set(capability.provider, group);
  }
  const providers = [...byProvider.entries()].sort((a, b) => b[1].length - a[1].length);

  return (
    <div className="panel-section">
      <h2 className="panel-heading">
        Capabilities <span className="panel-count">{matching.length}</span>
      </h2>

      <input
        className="capability-filter"
        type="search"
        placeholder="Filter capabilities…"
        value={filter}
        onChange={(event) => setFilter(event.target.value)}
        aria-label="Filter capabilities"
      />

      <div className="risk-bars">
        {byRisk.map(({ risk, count }) => (
          <div key={risk} className="risk-bar-row">
            <span className={`risk-dot ${RISK_CLASS[risk]}`} aria-hidden="true" />
            <span className="risk-bar-label">{RISK_LABEL[risk]}</span>
            <span className="risk-bar-count">{count}</span>
          </div>
        ))}
      </div>

      <div className="provider-list">
        {providers.length === 0 && <div className="panel-empty">Nothing matches.</div>}
        {providers.map(([provider, group]) => (
          <ProviderGroup key={provider} provider={provider} capabilities={group} />
        ))}
      </div>

      <h2 className="panel-heading panel-heading-spaced">
        MCP servers <span className="panel-count">{mcpServers.length}</span>
      </h2>
      {mcpServers.length === 0 && <div className="panel-empty">Connecting…</div>}
      {mcpServers.map((server) => (
        <div key={server.name} className="mcp-row" title={server.error ?? server.status}>
          <span className={`mcp-dot ${mcpDotClass(server.status)}`} aria-hidden="true" />
          <span className="mcp-name">{server.name}</span>
          <span className="mcp-tools">{server.status === "connected" ? `${server.toolCount} tools` : server.status}</span>
        </div>
      ))}

      <h2 className="panel-heading panel-heading-spaced">Voice</h2>
      <div className="mcp-row">
        <span className={`mcp-dot ${voice ? "mcp-connected" : "mcp-failed"}`} aria-hidden="true" />
        <span className="mcp-name">Azure Speech</span>
        <span className="mcp-tools">{voice ? "en-US · ur-IN" : "not configured"}</span>
      </div>
    </div>
  );
}
