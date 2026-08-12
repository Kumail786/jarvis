import type { JarvisPhase } from "../lib/types.js";

const PHASE_LABEL: Record<JarvisPhase, string> = {
  waiting: "Waiting",
  thinking: "Thinking",
  acting: "Acting",
  responding: "Responding",
};

export function StatusHeader({
  phase,
  connectionStatus,
  capabilityCount,
}: {
  phase: JarvisPhase;
  connectionStatus: "connecting" | "connected" | "disconnected";
  capabilityCount: number;
}) {
  return (
    <header className="header">
      <div className="header-brand">
        <span className="header-mark" aria-hidden="true" />
        <span className="header-title">Jarvis</span>
      </div>
      <div className={`phase-indicator phase-${phase}`}>
        <span className="phase-dot" aria-hidden="true" />
        {PHASE_LABEL[phase]}
      </div>
      <div className="header-meta">
        <span className="header-stat">{capabilityCount} capabilities</span>
        <span className={`connection-dot connection-${connectionStatus}`} aria-hidden="true" />
        <span className="header-stat">{connectionStatus}</span>
      </div>
    </header>
  );
}
