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
  liveTranscript,
  voiceActive,
  onToggleVoice,
}: {
  activity: ActivityEntry[];
  onSend: (text: string) => void;
  disabled: boolean;
  liveTranscript: string;
  voiceActive: boolean;
  onToggleVoice: () => void;
}) {
  const [draft, setDraft] = useState("");
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [activity.length, liveTranscript]);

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
        {activity.length === 0 && !liveTranscript && (
          <div className="feed-empty">No activity yet. Say something to Jarvis below.</div>
        )}
        {activity.map((entry) => (
          <div key={entry.id} className={`feed-entry feed-entry-${entry.kind}`}>
            <span className="feed-time">{formatTime(entry.at)}</span>
            <span className="feed-kind">{KIND_LABEL[entry.kind]}</span>
            <span className="feed-text">{entry.text}</span>
            {entry.detail && <span className="feed-detail">{entry.detail}</span>}
          </div>
        ))}
        {liveTranscript && (
          <div className="feed-entry feed-entry-user feed-entry-live">
            <span className="feed-time">now</span>
            <span className="feed-kind">you</span>
            <span className="feed-text">{liveTranscript}</span>
          </div>
        )}
      </div>
      <form className="feed-input" onSubmit={submit}>
        <button
          type="button"
          className={`mic-button${voiceActive ? " mic-button-active" : ""}`}
          onClick={onToggleVoice}
          disabled={disabled}
          title={voiceActive ? "Stop listening" : "Start listening"}
          aria-label={voiceActive ? "Stop listening" : "Start listening"}
        >
          {voiceActive ? "●" : "🎙"}
        </button>
        <input
          type="text"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          placeholder={disabled ? "Connecting to Jarvis…" : voiceActive ? "Listening…" : "Message Jarvis…"}
          disabled={disabled}
        />
        <button type="submit" disabled={disabled || !draft.trim()}>
          Send
        </button>
      </form>
    </section>
  );
}
