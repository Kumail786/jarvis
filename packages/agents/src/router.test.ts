import { describe, expect, it, vi } from "vitest";
import { matchFastPath } from "./router.js";
import { SentenceChunker } from "./sentence-chunker.js";
import type { CapabilityRegistry } from "@jarvis/capabilities";
import { createLogger } from "@jarvis/shared";

function contextWith(execute: ReturnType<typeof vi.fn>): Parameters<NonNullable<ReturnType<typeof matchFastPath>>["run"]>[0] {
  return {
    registry: { execute } as unknown as CapabilityRegistry,
    logger: createLogger("test"),
    taskId: "task-1",
  };
}

describe("matchFastPath", () => {
  it("matches direct playback commands in English", () => {
    expect(matchFastPath("pause")?.label).toBe("media.pause");
    expect(matchFastPath("pause the music")?.label).toBe("media.pause");
    expect(matchFastPath("next track")?.label).toBe("media.next");
    expect(matchFastPath("previous")?.label).toBe("media.previous");
  });

  it("matches the same commands in Urdu", () => {
    expect(matchFastPath("روکو")?.label).toBe("media.pause");
    expect(matchFastPath("اگلا گانا")?.label).toBe("media.next");
    expect(matchFastPath("آواز بڑھاؤ")?.label).toBe("system.volume.up");
  });

  it("strips wake words and politeness before matching", () => {
    expect(matchFastPath("hey jarvis, pause please")?.label).toBe("media.pause");
    expect(matchFastPath("could you pause")?.label).toBe("media.pause");
  });

  it("refuses compound requests so only half the intent isn't executed", () => {
    // "play music and check my calendar" must reach the agent — fast-pathing it
    // would silently drop the calendar half.
    expect(matchFastPath("play some music and then check my calendar")).toBeUndefined();
    expect(matchFastPath("pause and tell me what's next")).toBeUndefined();
    expect(matchFastPath("گانا چلاؤ اور پھر کیلنڈر دیکھو")).toBeUndefined();
  });

  it("leaves open-ended requests to the agent", () => {
    expect(matchFastPath("what should I work on today")).toBeUndefined();
    expect(matchFastPath("find the best linear issue for the billing project")).toBeUndefined();
    expect(matchFastPath("")).toBeUndefined();
  });

  it("parses an absolute volume level and clamps it", async () => {
    const execute = vi.fn().mockResolvedValue(null);
    const action = matchFastPath("set volume to 40");
    expect(action?.label).toBe("system.volume.set");
    await action?.run(contextWith(execute));
    expect(execute).toHaveBeenCalledWith("system.volume.set", { level: 40 }, expect.anything());

    const clamped = matchFastPath("volume 300");
    await clamped?.run(contextWith(execute));
    expect(execute).toHaveBeenLastCalledWith("system.volume.set", { level: 100 }, expect.anything());
  });

  it("adjusts the volume relatively in a single capability call", async () => {
    // One call, not a read followed by a write. The pair cost two round trips through a
    // platform helper — about 1.5s on Windows, where each is a PowerShell process that
    // compiles a Core Audio shim first — which is not a fast path by any reading.
    const execute = vi.fn().mockResolvedValue(40);
    const reply = await matchFastPath("volume up")?.run(contextWith(execute));
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledWith("system.volume.adjust", { delta: 10 }, expect.anything());
    expect(reply).toBe("Volume 40.");
  });

  it("still answers when the platform cannot report the resulting level", async () => {
    const execute = vi.fn().mockResolvedValue(undefined);
    const reply = await matchFastPath("quieter")?.run(contextWith(execute));
    expect(execute).toHaveBeenCalledWith("system.volume.adjust", { delta: -10 }, expect.anything());
    expect(reply).toBe("Volume changed.");
  });

  it("routes a search-and-play request with the spoken query", async () => {
    const execute = vi.fn().mockResolvedValue({
      started: true,
      nowPlaying: { track: "Pasoori", artist: "Ali Sethi" },
    });
    const action = matchFastPath("play pasoori");
    expect(action?.label).toBe("media.play_search");
    const reply = await action?.run(contextWith(execute));
    expect(execute).toHaveBeenCalledWith("media.play_search", { query: "pasoori" }, expect.anything());
    expect(reply).toBe("Playing Pasoori by Ali Sethi.");
  });

  it("passes the target app through when the user names one", async () => {
    const execute = vi.fn().mockResolvedValue({ started: true, nowPlaying: { track: "Pasoori" } });
    await matchFastPath("play pasoori on spotify")?.run(contextWith(execute));
    expect(execute).toHaveBeenCalledWith("media.play_search", { query: "pasoori", app: "spotify" }, expect.anything());
  });

  it("does not claim success when the player never actually started", async () => {
    // A library entry whose file is missing accepts `play` and stays stopped. The
    // capability reports that honestly via `started`, and the spoken reply must match
    // what the user can hear — which is silence.
    const execute = vi.fn().mockResolvedValue({
      started: false,
      matched: "Some Track",
      note: "Apple Music matched Some Track but the file is missing from your library.",
      nowPlaying: { track: null, artist: null },
    });
    const reply = await matchFastPath("play some track")?.run(contextWith(execute));
    expect(reply).toContain("file is missing");
    expect(reply).not.toContain("Playing");
  });

  it("falls back to a plain failure line when nothing was found at all", async () => {
    const execute = vi.fn().mockResolvedValue({ started: false, nowPlaying: { track: null } });
    const reply = await matchFastPath("play something obscure")?.run(contextWith(execute));
    expect(reply).toContain("couldn't play");
  });
});

describe("SentenceChunker", () => {
  it("emits complete sentences as they finish", () => {
    const chunks: string[] = [];
    const chunker = new SentenceChunker((c) => chunks.push(c));
    chunker.push("Playing Pasoori. ");
    expect(chunks).toEqual(["Playing Pasoori."]);
    chunker.push("Anything else? ");
    expect(chunks).toEqual(["Playing Pasoori.", "Anything else?"]);
  });

  it("does not split on a decimal point or abbreviation mid-sentence", () => {
    const chunks: string[] = [];
    const chunker = new SentenceChunker((c) => chunks.push(c));
    chunker.push("It costs 3.50 today. ");
    expect(chunks).toEqual(["It costs 3.50 today."]);
  });

  it("splits on the Urdu full stop", () => {
    const chunks: string[] = [];
    const chunker = new SentenceChunker((c) => chunks.push(c));
    chunker.push("گانا چل رہا ہے۔ ");
    expect(chunks).toEqual(["گانا چل رہا ہے۔"]);
  });

  it("flushes a trailing fragment when the turn ends", () => {
    const chunks: string[] = [];
    const chunker = new SentenceChunker((c) => chunks.push(c));
    chunker.push("No trailing punctuation");
    expect(chunks).toEqual([]);
    chunker.flush();
    expect(chunks).toEqual(["No trailing punctuation"]);
  });

  it("cuts unpunctuated output so speech never stalls waiting for a period", () => {
    const chunks: string[] = [];
    const chunker = new SentenceChunker((c) => chunks.push(c));
    chunker.push(`${"word ".repeat(60)}`);
    expect(chunks.length).toBeGreaterThan(0);
  });

  it("drops buffered text on reset so an interrupted reply isn't spoken later", () => {
    const chunks: string[] = [];
    const chunker = new SentenceChunker((c) => chunks.push(c));
    chunker.push("half a sentence");
    chunker.reset();
    chunker.flush();
    expect(chunks).toEqual([]);
  });
});
