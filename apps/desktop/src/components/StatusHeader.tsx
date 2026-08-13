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
  onNewConversation,
}: {
  phase: JarvisPhase;
  connectionStatus: "connecting" | "connected" | "disconnected";
  capabilityCount: number;
  onNewConversation: () => void;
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
        <button
          type="button"
          className="header-button"
          onClick={onNewConversation}
          disabled={connectionStatus !== "connected"}
          title="Start a new conversation. Saved memory is kept — ask Jarvis to clear that."
        >
          New conversation
        </button>
        <span className="header-stat">{capabilityCount} capabilities</span>
        <span className={`connection-dot connection-${connectionStatus}`} aria-hidden="true" />
        <span className="header-stat">{connectionStatus}</span>
      </div>
    </header>
  );
}
