import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useJarvisConnection } from "./lib/useJarvisConnection.js";
import { StatusHeader } from "./components/StatusHeader.js";
import { ConversationFeed } from "./components/ConversationFeed.js";
import { TasksPanel } from "./components/TasksPanel.js";
import { ApprovalsPanel } from "./components/ApprovalsPanel.js";
import { SystemPanel } from "./components/SystemPanel.js";

const DAEMON_PORT = 4317;

/**
 * The daemon writes its token on first start, which may be after this window appears
 * (the app spawns the daemon itself), so this retries rather than failing once.
 */
function useDaemonUrl(): string {
  const [url, setUrl] = useState("");

  useEffect(() => {
    let cancelled = false;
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

export function App() {
  const jarvis = useJarvisConnection(useDaemonUrl());
  const tasks = Object.values(jarvis.tasks);
  const pendingApprovals = Object.values(jarvis.pendingApprovals);

  return (
    <div className="app">
      <StatusHeader
        phase={jarvis.phase}
        connectionStatus={jarvis.connectionStatus}
        capabilityCount={jarvis.capabilities.length}
        onNewConversation={jarvis.resetSession}
      />
      <main className="app-body">
        <aside className="column column-left">
          <SystemPanel
            capabilities={jarvis.capabilities}
            mcpServers={jarvis.mcpServers}
            voice={jarvis.voice}
          />
        </aside>

        <section className="column column-center">
          <ConversationFeed
            activity={jarvis.activity}
            onSend={jarvis.sendMessage}
            disabled={jarvis.connectionStatus !== "connected"}
            liveTranscript={jarvis.liveTranscript}
            voiceActive={jarvis.voiceActive}
            onToggleVoice={() => {
              if (jarvis.voiceActive) jarvis.stopVoice();
              else void jarvis.startVoice();
            }}
          />
        </section>

        <aside className="column column-right">
          <ApprovalsPanel requests={pendingApprovals} onRespond={jarvis.respondApproval} />
          <TasksPanel tasks={tasks} />
        </aside>
      </main>
    </div>
  );
}
