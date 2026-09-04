import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useJarvisConnection } from "./lib/useJarvisConnection.js";
import type { ActivityEntry, JarvisPhase } from "./lib/types.js";
import { StatusHeader } from "./components/StatusHeader.js";
import { AmbientStage } from "./components/AmbientStage.js";
import { ApprovalsPanel } from "./components/ApprovalsPanel.js";
import { DetailDrawer } from "./components/DetailDrawer.js";

const DAEMON_PORT = 4317;

/** How long a fresh reply keeps the orb in its outward "speaking" state. */
const RESPONDING_MS = 4500;

/** True inside the Tauri shell, false when this bundle is served to an ordinary browser. */
function runningInTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/**
 * The dashboard served over `vite dev`, for working on the UI without a Rust toolchain.
 *
 * The token is taken from this page's own query string, and that is the whole mechanism —
 * deliberately. It would be far more convenient for the dev server to read
 * `~/.jarvis/daemon-token` and hand it to the page, and that would also hand it to *any*
 * page: an endpoint that returns the token on request is one `fetch` away from any site
 * the browser happens to have open, which is precisely the attack the token exists to stop
 * (WebSockets ignore the same-origin policy, so a known localhost port is otherwise
 * reachable from anywhere). Requiring the token in the URL keeps the property that matters:
 * you cannot connect unless you already knew the secret.
 */
function tokenFromPageUrl(): string | undefined {
  if (typeof window === "undefined") return undefined;
  const token = new URLSearchParams(window.location.search).get("token");
  return token && token.trim().length > 0 ? token.trim() : undefined;
}

/**
 * The daemon writes its token on first start, which may be after this window appears
 * (the app spawns the daemon itself), so this retries rather than failing once.
 */
function useDaemonUrl(): string {
  const [url, setUrl] = useState("");

  useEffect(() => {
    let cancelled = false;

    if (!runningInTauri()) {
      const token = tokenFromPageUrl();
      if (token) setUrl(`ws://127.0.0.1:${DAEMON_PORT}/?token=${encodeURIComponent(token)}`);
      return;
    }

    const load = async (): Promise<void> => {
      for (let attempt = 0; attempt < 60 && !cancelled; attempt += 1) {
        try {
          const token = await invoke<string>("daemon_token");
          if (token && !cancelled) {
            setUrl(`ws://127.0.0.1:${DAEMON_PORT}/?token=${encodeURIComponent(token)}`);
            return;
          }
        } catch {
          // Daemon hasn't written the token yet.
        }
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, []);

  return url;
}

function lastResponseId(activity: ActivityEntry[]): string | null {
  for (let index = activity.length - 1; index >= 0; index -= 1) {
    const entry = activity[index];
    if (entry?.kind === "response") return entry.id;
  }
  return null;
}

/**
 * "Responding" as a display state, derived rather than stored.
 *
 * The daemon reports a reply and drops straight back to `waiting`, but a reply is spoken
 * aloud over several seconds — the orb should still look like it is talking. Derived here
 * so the connection hook's state machine stays exactly as it is (and as its tests expect).
 */
function useDisplayPhase(phase: JarvisPhase, activity: ActivityEntry[]): JarvisPhase {
  const responseId = lastResponseId(activity);
  const [speakingId, setSpeakingId] = useState<string | null>(null);

  useEffect(() => {
    if (!responseId) return;
    setSpeakingId(responseId);
    const timer = setTimeout(() => setSpeakingId(null), RESPONDING_MS);
    return () => clearTimeout(timer);
  }, [responseId]);

  return phase === "waiting" && speakingId !== null && speakingId === responseId ? "responding" : phase;
}

export function App() {
  const jarvis = useJarvisConnection(useDaemonUrl());
  const [detailsOpen, setDetailsOpen] = useState(false);

  const tasks = Object.values(jarvis.tasks);
  const pendingApprovals = Object.values(jarvis.pendingApprovals);
  const disabled = jarvis.connectionStatus !== "connected";
  const displayPhase = useDisplayPhase(jarvis.phase, jarvis.activity);

  const toggleVoice = useCallback(() => {
    if (jarvis.voiceActive) jarvis.stopVoice();
    else void jarvis.startVoice();
  }, [jarvis]);

  const closeDetails = useCallback(() => setDetailsOpen(false), []);

  return (
    <div className="app" data-phase={displayPhase}>
      <StatusHeader
        connectionStatus={jarvis.connectionStatus}
        detailsOpen={detailsOpen}
        onToggleDetails={() => setDetailsOpen((open) => !open)}
      />

      <main className="app-body">
        <AmbientStage
          phase={displayPhase}
          voiceActive={jarvis.voiceActive}
          liveTranscript={jarvis.liveTranscript}
          activity={jarvis.activity}
          disabled={disabled}
          onToggleVoice={toggleVoice}
          onNewConversation={jarvis.resetSession}
        />

        {/* Approvals block real work, so they surface over the ambient view rather than
            waiting behind the drawer for someone to go looking. A region rather than a
            dialog: announced and in normal tab order, but it never traps focus. */}
        {pendingApprovals.length > 0 && (
          <div className="approval-dock" role="region" aria-label="Approval needed" aria-live="assertive">
            <ApprovalsPanel requests={pendingApprovals} onRespond={jarvis.respondApproval} />
          </div>
        )}
      </main>

      <DetailDrawer
        open={detailsOpen}
        onClose={closeDetails}
        activity={jarvis.activity}
        tasks={tasks}
        capabilities={jarvis.capabilities}
        mcpServers={jarvis.mcpServers}
        voice={jarvis.voice}
        voiceActive={jarvis.voiceActive}
        disabled={disabled}
        onSend={jarvis.sendMessage}
        onToggleVoice={toggleVoice}
      />
    </div>
  );
}
