import { useEffect, useState } from "react";
import type { CapabilityDescriptor, Task } from "@jarvis/core";
import type { ActivityEntry, McpServerSummary } from "../lib/types.js";
import { ConversationFeed } from "./ConversationFeed.js";
import { TasksPanel } from "./TasksPanel.js";
import { SystemPanel } from "./SystemPanel.js";

type DrawerTab = "conversation" | "tasks" | "system";

const TABS: { id: DrawerTab; label: string }[] = [
  { id: "conversation", label: "Conversation" },
  { id: "tasks", label: "Tasks" },
  { id: "system", label: "System" },
];

/**
 * Everything that is not "what is Jarvis doing right now".
 *
 * Deliberately not a modal: it does not trap focus and it does not block the page, so
 * Escape closing it is a convenience rather than the only way out. This is also the one
 * surface allowed to show raw tool identifiers — it is the debug view.
 */
export function DetailDrawer({
  open,
  onClose,
  activity,
  tasks,
  capabilities,
  mcpServers,
  voice,
  voiceActive,
  disabled,
  onSend,
  onToggleVoice,
}: {
  open: boolean;
  onClose: () => void;
  activity: ActivityEntry[];
  tasks: Task[];
  capabilities: CapabilityDescriptor[];
  mcpServers: McpServerSummary[];
  voice: boolean;
  voiceActive: boolean;
  disabled: boolean;
  onSend: (text: string) => void;
  onToggleVoice: () => void;
}) {
  const [tab, setTab] = useState<DrawerTab>("conversation");

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <aside className="drawer" aria-label="Details">
      <div className="drawer-head">
        <div className="drawer-tabs">
          {TABS.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              className={`drawer-tab${tab === id ? " drawer-tab-active" : ""}`}
              aria-pressed={tab === id}
              onClick={() => setTab(id)}
            >
              {label}
            </button>
          ))}
        </div>
        <button type="button" className="drawer-close" onClick={onClose} aria-label="Close details (Escape)">
          ✕
        </button>
      </div>

      <div className="drawer-body">
        {tab === "conversation" && (
          <ConversationFeed
            activity={activity}
            onSend={onSend}
            disabled={disabled}
            liveTranscript=""
            voiceActive={voiceActive}
            onToggleVoice={onToggleVoice}
          />
        )}
        {tab === "tasks" && (
          <div className="drawer-scroll">
            <TasksPanel tasks={tasks} />
          </div>
        )}
        {tab === "system" && (
          <div className="drawer-scroll">
            <SystemPanel capabilities={capabilities} mcpServers={mcpServers} voice={voice} />
          </div>
        )}
      </div>
    </aside>
  );
}
