import { query, type Query, type SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { Logger } from "@jarvis/shared";
import { MessageQueue, userMessage } from "./message-queue.js";

const SYSTEM_PROMPT = `You repair speech-to-text output. You are not an assistant and you never answer what the text says.

You receive one raw transcript of someone speaking, usually Urdu or mixed Urdu and English. Speech recognition mangles technical terms badly: ticket ids, project names, product names, and English words spoken inside an Urdu sentence come back as nonsense syllables. Your only job is to undo that.

Rules:
- Reply with the corrected transcript and nothing else. No quotes, no explanation, no preamble, no translation.
- Keep the speaker's language and script. If they spoke Urdu, the corrected text stays Urdu. Never translate.
- Fix only what is plainly a mis-hearing. Restore technical terms to their real spelling when the sounds clearly point at one from the glossary — for example syllables spelling out a ticket number become the real ticket id.
- Preserve meaning exactly. Never add information, never answer a question, never complete a half-finished sentence, never make it more polite or more formal.
- If nothing is clearly wrong, reply with the input unchanged.
- If the input is too garbled to interpret confidently, reply with it unchanged rather than guessing.`;

/** Terms recognition reliably mangles; also used to bias Azure at capture time. */
export const DEFAULT_GLOSSARY: readonly string[] = [
  "Jarvis",
  "Linear",
  "Slack",
  "Gmail",
  "GitHub",
  "Claude",
  "Claude Code",
  "Qove",
  "SureShip",
  "Expedey",
  "BFL",
  "PR",
  "pull request",
  "backlog",
  "in progress",
  "in review",
  "agentic quality loop",
  "ticket",
  "repo",
  "branch",
  "merge",
  "worktree",
  "Kumail",
];

export interface TranscriptRepairerOptions {
  logger: Logger;
  /** Domain terms the repairer should recognise. Defaults to DEFAULT_GLOSSARY. */
  glossary?: readonly string[];
  /** Cheap and fast — this sits in the path of every spoken utterance. */
  model?: string;
  /** Give up and use the raw transcript past this, so speech never stalls on repair. */
  timeoutMs?: number;
}

/**
 * Cleans up a raw speech transcript before the agent sees it.
 *
 * Recognition of an unfamiliar language is good enough for ordinary words and poor for
 * the technical vocabulary this assistant is mostly used for — "BFL-1318" came back as
 * "ف ل ون تری انے آٹھ", which no amount of downstream reasoning recovers reliably.
 *
 * The session is held open rather than spawned per utterance: a cold start would add
 * seconds to every spoken sentence, which defeats the point. Every failure mode — a slow
 * reply, an error, a suspicious result — falls back to the raw transcript, because a
 * mangled transcript is recoverable by asking again and a silent hang is not.
 *
 * MEASURED, and the reason this is opt-in rather than on by default: repair costs 3-4s per
 * utterance, and on the transcripts that actually needed help it either reconstructed the
 * wrong term or broke role and replied as an assistant instead of rewriting. The guard below
 * catches the role-breaking, which means the common outcome is several seconds spent to
 * return the input unchanged. Phrase-list biasing at capture time (see azure-stt.ts) is
 * cheaper and measurably better; enable this only if you want to experiment further.
 */
export class TranscriptRepairer {
  private stream?: Query;
  private queue?: MessageQueue;
  private pending: Array<(text: string) => void> = [];
  private readonly glossary: readonly string[];
  private readonly timeoutMs: number;

  constructor(private readonly options: TranscriptRepairerOptions) {
    this.glossary = options.glossary ?? DEFAULT_GLOSSARY;
    this.timeoutMs = options.timeoutMs ?? 8000;
  }

  private ensureStarted(): void {
    if (this.stream) return;
    const queue = new MessageQueue();
    this.queue = queue;
    this.stream = query({
      prompt: queue,
      options: {
        systemPrompt: `${SYSTEM_PROMPT}\n\nGlossary of terms that appear often:\n${this.glossary.join(", ")}`,
        model: this.options.model ?? "haiku",
        // No tools and no settings sources: this must never act, only rewrite text.
        allowedTools: [],
        settingSources: [],
        permissionMode: "default",
        maxTurns: 1,
        // Without this the model spends thousands of tokens deliberating over a one-line
        // rewrite — measured at 21s per utterance, against 3-4s with it off.
        thinking: { type: "disabled" },
      },
    });

    void this.consume(this.stream).catch((error: unknown) => {
      this.options.logger.debug("transcript repairer stream ended", {
        error: error instanceof Error ? error.message : String(error),
      });
      this.stream = undefined;
      this.queue = undefined;
      // Anything still waiting gets nothing; repair() has already armed its own fallback.
      this.pending.splice(0, this.pending.length);
    });
  }

  private async consume(stream: Query): Promise<void> {
    for await (const message of stream as AsyncIterable<SDKMessage>) {
      if (message.type !== "result") continue;
      const text = "result" in message && typeof message.result === "string" ? message.result : "";
      this.pending.shift()?.(text.trim());
    }
  }

  /**
   * Returns the repaired transcript, or the original whenever repair is unavailable,
   * too slow, or produced something that doesn't look like a faithful rewrite.
   */
  async repair(transcript: string): Promise<string> {
    const raw = transcript.trim();
    if (!raw) return transcript;

    try {
      this.ensureStarted();
      const repaired = await this.ask(raw);
      if (!repaired) return transcript;
      if (!isPlausibleRepair(raw, repaired)) {
        this.options.logger.debug("discarding implausible transcript repair", { raw, repaired });
        return transcript;
      }
      if (repaired !== raw) {
        this.options.logger.info(`Repaired transcript: "${raw}" -> "${repaired}"`);
      }
      return repaired;
    } catch (error) {
      this.options.logger.debug("transcript repair failed", {
        error: error instanceof Error ? error.message : String(error),
      });
      return transcript;
    }
  }

  private ask(text: string): Promise<string> {
    return new Promise<string>((resolve) => {
      const timer = setTimeout(() => {
        const index = this.pending.indexOf(settle);
        if (index >= 0) this.pending.splice(index, 1);
        resolve("");
      }, this.timeoutMs);

      const settle = (value: string): void => {
        clearTimeout(timer);
        resolve(value);
      };

      this.pending.push(settle);
      this.queue?.push(userMessage(text));
    });
  }

  stop(): void {
    this.queue?.close();
    this.stream?.close();
    this.stream = undefined;
    this.queue = undefined;
  }
}

/**
 * Guards against the repairer answering the question instead of rewriting it, which is
 * the failure that would silently replace what the user said with something else.
 */
export function isPlausibleRepair(raw: string, repaired: string): boolean {
  if (!repaired) return false;
  if (repaired.includes("\n")) return false;

  const rawLength = [...raw].length;
  const repairedLength = [...repaired].length;
  if (repairedLength > rawLength * 2 + 20) return false;
  if (repairedLength * 3 < rawLength) return false;

  return true;
}
