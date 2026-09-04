import type { CapabilityRegistry } from "@jarvis/capabilities";
import type { Logger } from "@jarvis/shared";

export interface FastPathContext {
  registry: CapabilityRegistry;
  logger: Logger;
  taskId: string;
}

export interface FastPathAction {
  /** Short identifier for logging/telemetry, e.g. "media.pause". */
  label: string;
  run(ctx: FastPathContext): Promise<string>;
}

/**
 * Utterances that chain two requests ("play music and check my calendar") must not be
 * fast-pathed — only the first half would happen. Anything matching this is handed to
 * the full agent, in English or Urdu.
 */
const COMPOUND = /\b(and then|and also|then|after that)\b|\baur\b|، پھر|اور پھر/i;

/** Strips politeness and filler so "hey jarvis, could you pause please" still matches. */
function normalize(utterance: string): string {
  return utterance
    .toLowerCase()
    .replace(/[،,.!?۔؟]+$/g, "")
    .replace(/^(hey |ok |okay )?jarvis[,\s]+/i, "")
    .replace(/^(please|can you|could you|would you|plz)\s+/i, "")
    .replace(/\s+(please|plz|now)$/i, "")
    .trim();
}

async function call(ctx: FastPathContext, capabilityId: string, input: Record<string, unknown>): Promise<unknown> {
  return ctx.registry.execute(capabilityId, input, { taskId: ctx.taskId, logger: ctx.logger });
}

function simple(label: string, capabilityId: string, input: Record<string, unknown>, reply: string): FastPathAction {
  return {
    label,
    run: async (ctx) => {
      await call(ctx, capabilityId, input);
      return reply;
    },
  };
}

/**
 * One capability call, not a read followed by a write.
 *
 * The fast path exists to answer in milliseconds, and the read/write pair spent two
 * round trips through a platform helper to do it — about 1.5s on Windows, where each one
 * is a PowerShell process that compiles a Core Audio shim before it can do anything.
 * `system.volume.adjust` does the arithmetic on the far side of that boundary.
 */
function adjustVolume(delta: number): FastPathAction {
  return {
    label: delta > 0 ? "system.volume.up" : "system.volume.down",
    run: async (ctx) => {
      const next = await call(ctx, "system.volume.adjust", { delta });
      return typeof next === "number" ? `Volume ${next}.` : "Volume changed.";
    },
  };
}

interface Rule {
  pattern: RegExp;
  build(match: RegExpMatchArray): FastPathAction;
}

/**
 * Direct imperatives, matched against the whole utterance.
 *
 * Deliberately conservative: a miss costs nothing (the request falls through to the
 * agent, which handles it correctly, just slower), while a false positive runs the
 * wrong action. Anchored patterns only — no fuzzy or partial matching.
 */
const RULES: Rule[] = [
  {
    pattern: /^(pause|pause (the )?(music|song|track)|stop (the )?(music|song|track)|ruko|روکو|بند کرو)$/i,
    build: () => simple("media.pause", "media.play_pause", {}, "Paused."),
  },
  {
    pattern: /^(resume|unpause|continue (the )?(music|song)|play|chalao|چلاؤ|شروع کرو)$/i,
    build: () => simple("media.resume", "media.play_pause", {}, "Playing."),
  },
  {
    pattern: /^(next|next (song|track)|skip( this)?( song| track)?|agla|اگلا|اگلا گانا)$/i,
    build: () => simple("media.next", "media.next", {}, "Next track."),
  },
  {
    pattern: /^(previous|previous (song|track)|go back( a track)?|pichla|پچھلا|پچھلا گانا)$/i,
    build: () => simple("media.previous", "media.previous", {}, "Previous track."),
  },
  {
    pattern: /^(what('s| is) playing|now playing|what song is this|kya chal raha hai|کیا چل رہا ہے)$/i,
    build: () => ({
      label: "media.now_playing",
      run: async (ctx) => {
        const info = (await call(ctx, "media.now_playing", {})) as
          | { track?: string; artist?: string; state?: string }
          | undefined;
        if (!info?.track) return "Nothing is playing.";
        return info.artist ? `${info.track} by ${info.artist}.` : `${info.track}.`;
      },
    }),
  },
  {
    pattern: /^(turn (it )?up|volume up|louder|awaz barhao|آواز بڑھاؤ)$/i,
    build: () => adjustVolume(10),
  },
  {
    pattern: /^(turn (it )?down|volume down|quieter|awaz kam karo|آواز کم کرو)$/i,
    build: () => adjustVolume(-10),
  },
  {
    pattern: /^(set )?volume (to )?(\d{1,3})( percent)?$/i,
    build: (match) => {
      const level = Math.max(0, Math.min(100, Number(match[3])));
      return simple("system.volume.set", "system.volume.set", { level }, `Volume ${level}.`);
    },
  },
  {
    pattern: /^(mute|silence)$/i,
    build: () => simple("system.volume.mute", "system.volume.set", { level: 0 }, "Muted."),
  },
  {
    pattern: /^play (?:me )?(?:some )?(.{2,80}?)(?: on (spotify|music|apple music))?$/i,
    build: (match) => {
      const queryText = (match[1] ?? "").trim();
      const appHint = match[2]?.toLowerCase();
      const app = appHint?.includes("spotify") ? "spotify" : appHint ? "music" : undefined;
      return {
        label: "media.play_search",
        run: async (ctx) => {
          const result = (await call(ctx, "media.play_search", {
            query: queryText,
            ...(app ? { app } : {}),
          })) as
            | { started?: boolean; matched?: string; note?: string; nowPlaying?: { track?: string | null; artist?: string | null } }
            | undefined;

          // `started` is a read-back of the player, not an assumption that the play
          // command returned cleanly — a library entry whose file is missing accepts
          // `play` and then sits there stopped. Saying "playing" in that case would be
          // a lie the user hears immediately.
          if (!result?.started) {
            return result?.note ?? `I couldn't play ${queryText}.`;
          }
          const track = result.nowPlaying?.track ?? result.matched ?? queryText;
          const artist = result.nowPlaying?.artist;
          return artist ? `Playing ${track} by ${artist}.` : `Playing ${track}.`;
        },
      };
    },
  },
];

/**
 * Returns an action when the utterance is a plain command that maps to exactly one
 * near-instant capability, otherwise undefined so the caller falls through to the agent.
 *
 * The point is latency: "pause" should take milliseconds, not a model round-trip plus a
 * tool call. Anything ambiguous, compound, or open-ended is the agent's job.
 */
export function matchFastPath(utterance: string): FastPathAction | undefined {
  const text = normalize(utterance);
  if (!text || COMPOUND.test(text)) return undefined;

  for (const rule of RULES) {
    const match = text.match(rule.pattern);
    if (match) return rule.build(match);
  }
  return undefined;
}
