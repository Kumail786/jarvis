import type { ActivityEntry, JarvisPhase } from "../lib/types.js";
import { activityToolLabel } from "../lib/tool-labels.js";
import { Orb } from "./Orb.js";

/** The most recent tool the user is allowed to see, as a phrase. */
function latestToolPhrase(activity: ActivityEntry[]): string | null {
  for (let index = activity.length - 1; index >= 0; index -= 1) {
    const entry = activity[index];
    if (!entry || entry.kind !== "tool") continue;
    const label = activityToolLabel(entry.text);
    if (label) return label;
  }
  return null;
}

/**
 * One short line, or nothing at all.
 *
 * Anything longer than a phrase belongs in the drawer — the point of the main view is
 * that a glance tells you whether to wait, and nothing else competes with the orb.
 */
function statusLine(phase: JarvisPhase, voiceActive: boolean, activity: ActivityEntry[]): string | null {
  if (phase === "acting") return latestToolPhrase(activity) ?? "Working on it";
  if (phase === "thinking") return "Thinking";
  if (phase === "responding") return "Speaking";
  if (voiceActive) return "Listening";
  return null;
}

function lastIndexOfKind(activity: ActivityEntry[], kinds: ActivityEntry["kind"][]): number {
  for (let index = activity.length - 1; index >= 0; index -= 1) {
    const entry = activity[index];
    if (entry && kinds.includes(entry.kind)) return index;
  }
  return -1;
}

function NewConversationGlyph() {
  return (
    <svg className="mic-glyph" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path
        d="M7 7l10 10M17 7L7 17"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
    </svg>
  );
}

function MicGlyph({ active }: { active: boolean }) {
  return (
    <svg className="mic-glyph" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      {active ? (
        <rect x="7" y="7" width="10" height="10" rx="2.5" fill="currentColor" />
      ) : (
        <>
          <rect x="9" y="3" width="6" height="11" rx="3" fill="currentColor" />
          <path
            d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
        </>
      )}
    </svg>
  );
}

export function AmbientStage({
  phase,
  voiceActive,
  liveTranscript,
  activity,
  disabled,
  onToggleVoice,
  onNewConversation,
}: {
  phase: JarvisPhase;
  voiceActive: boolean;
  liveTranscript: string;
  activity: ActivityEntry[];
  disabled: boolean;
  onToggleVoice: () => void;
  onNewConversation: () => void;
}) {
  const status = statusLine(phase, voiceActive, activity);
  const replyIndex = lastIndexOfKind(activity, ["response", "error"]);
  const userIndex = lastIndexOfKind(activity, ["user"]);
  const latest = replyIndex >= 0 ? activity[replyIndex] : undefined;
  const lastUser = userIndex >= 0 ? activity[userIndex] : undefined;
  // While a fresh utterance is being transcribed the whole exchange is stale, and a reply
  // older than the last thing the user said is an answer to a different question.
  const showUser = !liveTranscript && lastUser !== undefined;
  const showReply = !liveTranscript && latest !== undefined && replyIndex > userIndex;

  return (
    <div className="stage">
      <Orb phase={phase} voiceActive={voiceActive} liveTranscript={liveTranscript} />

      <div className="stage-copy">
        <p className="stage-status" aria-live="polite">
          {status ?? " "}
        </p>

        {liveTranscript && (
          <p className="stage-transcript script-aware" dir="auto">
            {liveTranscript}
          </p>
        )}

        {showUser && lastUser && (
          <p className="stage-you script-aware" dir="auto">
            {lastUser.text}
          </p>
        )}

        {showReply && latest && (
          <p
            className={`stage-reply script-aware${latest.kind === "error" ? " stage-reply-error" : ""}`}
            dir="auto"
            aria-live="polite"
          >
            {latest.text}
          </p>
        )}

        {!liveTranscript && activity.length === 0 && (
          <p className="stage-hint">Press the microphone, or open Details to type.</p>
        )}
      </div>

      <div className="stage-controls">
        <button
          type="button"
          className="round-button"
          onClick={onNewConversation}
          disabled={disabled}
          aria-label="New conversation"
          title="Start a new conversation. Saved memory is kept — ask Jarvis to clear that."
        >
          <NewConversationGlyph />
        </button>
        <button
          type="button"
          className={`mic-button${voiceActive ? " mic-button-active" : ""}`}
          onClick={onToggleVoice}
          disabled={disabled}
          aria-pressed={voiceActive}
          aria-label={voiceActive ? "Stop listening" : "Start listening"}
          title={voiceActive ? "Stop listening" : "Start listening"}
        >
          <MicGlyph active={voiceActive} />
        </button>
      </div>
    </div>
  );
}
