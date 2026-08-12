import { useJarvisConnection } from "./lib/useJarvisConnection.js";
import { StatusHeader } from "./components/StatusHeader.js";
import { ConversationFeed } from "./components/ConversationFeed.js";
import { TasksPanel } from "./components/TasksPanel.js";
import { ApprovalsPanel } from "./components/ApprovalsPanel.js";
import { SystemPanel } from "./components/SystemPanel.js";

const DAEMON_URL = "ws://localhost:4317";

export function App() {
  const jarvis = useJarvisConnection(DAEMON_URL);
  const tasks = Object.values(jarvis.tasks);
  const pendingApprovals = Object.values(jarvis.pendingApprovals);

  return (
    <div className="app">
      <StatusHeader
        phase={jarvis.phase}
        connectionStatus={jarvis.connectionStatus}
        capabilityCount={jarvis.capabilities.length}
      />
      <main className="app-body">
        <aside className="column column-left">
          <SystemPanel capabilities={jarvis.capabilities} mcpServers={jarvis.mcpServers} />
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
