const CONNECTION_LABEL: Record<string, string> = {
  connecting: "Connecting",
  connected: "Connected",
  disconnected: "Offline",
};

/**
 * The only chrome the ambient view has: who this is, whether it is connected, and the one
 * control that opens everything else. The conversation controls live on the stage itself.
 */
export function StatusHeader({
  connectionStatus,
  detailsOpen,
  onToggleDetails,
}: {
  connectionStatus: "connecting" | "connected" | "disconnected";
  detailsOpen: boolean;
  onToggleDetails: () => void;
}) {
  return (
    <header className="header">
      <div className="header-brand">
        <span className={`header-mark connection-${connectionStatus}`} aria-hidden="true" />
        <span className="header-title">Jarvis</span>
      </div>

      <div className="header-meta">
        <span className="header-stat" role="status">
          {CONNECTION_LABEL[connectionStatus] ?? connectionStatus}
        </span>
        <button
          type="button"
          className={`header-button${detailsOpen ? " header-button-on" : ""}`}
          onClick={onToggleDetails}
          aria-expanded={detailsOpen}
          aria-label={detailsOpen ? "Hide details" : "Show details"}
        >
          Details
        </button>
      </div>
    </header>
  );
}
