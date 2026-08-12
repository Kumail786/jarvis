import { useEffect, useRef, useState } from "react";
import type { ActivityEntry } from "../lib/types.js";

const KIND_LABEL: Record<ActivityEntry["kind"], string> = {
  user: "you",
  response: "jarvis",
  task: "task",
  tool: "tool",
  agent: "agent",
  approval: "approval",
  error: "error",
  integration: "integration",
};

function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

export function ConversationFeed({
  activity,
  onSend,
  disabled,
}: {
  activity: ActivityEntry[];
  onSend: (text: string) => void;
  disabled: boolean;
}) {
  const [draft, setDraft] = useState("");
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [activity.length]);

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const text = draft.trim();
    if (!text) return;
    onSend(text);
    setDraft("");
  };

  return (
    <section className="feed">
      <div className="feed-list" ref={listRef}>
        {activity.length === 0 && <div className="feed-empty">No activity yet. Say something to Jarvis below.</div>}
        {activity.map((entry) => (
          <div key={entry.id} className={`feed-entry feed-entry-${entry.kind}`}>
            <span className="feed-time">{formatTime(entry.at)}</span>
            <span className="feed-kind">{KIND_LABEL[entry.kind]}</span>
            <span className="feed-text">{entry.text}</span>
            {entry.detail && <span className="feed-detail">{entry.detail}</span>}
          </div>
        ))}
      </div>
      <form className="feed-input" onSubmit={submit}>
        <input
          type="text"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          placeholder={disabled ? "Connecting to Jarvis…" : "Message Jarvis…"}
          disabled={disabled}
        />
        <button type="submit" disabled={disabled || !draft.trim()}>
          Send
        </button>
      </form>
    </section>
  );
}
