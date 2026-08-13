import { describe, expect, it, vi } from "vitest";
import { createOrderedSpeaker } from "./ordered-speaker.js";

/** Encodes an index into the audio buffer so delivery order is checkable. */
function audioFor(index: number): ArrayBuffer {
  return new Uint8Array([index]).buffer;
}
const indexOf = (audio: ArrayBuffer): number => new Uint8Array(audio)[0] ?? -1;

function deferred(): { promise: Promise<ArrayBuffer>; resolve: (value: ArrayBuffer) => void } {
  let resolve!: (value: ArrayBuffer) => void;
  const promise = new Promise<ArrayBuffer>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe("createOrderedSpeaker", () => {
  it("delivers in queue order even when later chunks synthesize first", async () => {
    // The real failure: a short sentence comes back from the speech service before a long
    // one queued ahead of it, and the reply gets spoken out of order.
    const slow = deferred();
    const fast = deferred();
    const delivered: number[] = [];

    const speaker = createOrderedSpeaker({
      synthesize: (text) => (text === "first" ? slow.promise : fast.promise),
      deliver: (audio) => delivered.push(indexOf(audio)),
    });

    speaker.push("first");
    speaker.push("second");

    // Second finishes well ahead of first.
    fast.resolve(audioFor(2));
    await Promise.resolve();
    expect(delivered).toEqual([]); // nothing may go out while chunk one is outstanding

    slow.resolve(audioFor(1));
    await new Promise((r) => setTimeout(r, 0));

    expect(delivered).toEqual([1, 2]);
  });

  it("starts synthesis immediately rather than serializing it", () => {
    // Serializing synthesis too would make every sentence wait for the previous one's
    // round trip, which is exactly the latency chunking exists to avoid.
    const synthesize = vi.fn().mockReturnValue(new Promise<ArrayBuffer>(() => undefined));
    const speaker = createOrderedSpeaker({ synthesize, deliver: () => undefined });

    speaker.push("one");
    speaker.push("two");
    speaker.push("three");

    expect(synthesize).toHaveBeenCalledTimes(3);
  });

  it("delivers a long run in order", async () => {
    const delivered: number[] = [];
    // Later chunks resolve progressively sooner, so arrival order is the reverse of queue order.
    const speaker = createOrderedSpeaker({
      synthesize: (text) => {
        const index = Number(text);
        return new Promise((resolve) => setTimeout(() => resolve(audioFor(index)), (6 - index) * 5));
      },
      deliver: (audio) => delivered.push(indexOf(audio)),
    });

    for (let i = 1; i <= 5; i += 1) speaker.push(String(i));
    await new Promise((r) => setTimeout(r, 120));

    expect(delivered).toEqual([1, 2, 3, 4, 5]);
  });

  it("stops delivering once cancelled, for barge-in", async () => {
    const first = deferred();
    const second = deferred();
    const delivered: number[] = [];
    const speaker = createOrderedSpeaker({
      synthesize: (text) => (text === "a" ? first.promise : second.promise),
      deliver: (audio) => delivered.push(indexOf(audio)),
    });

    speaker.push("a");
    speaker.push("b");
    first.resolve(audioFor(1));
    await new Promise((r) => setTimeout(r, 0));
    expect(delivered).toEqual([1]);

    speaker.cancel();
    second.resolve(audioFor(2));
    await new Promise((r) => setTimeout(r, 0));

    expect(delivered).toEqual([1]); // the interrupted remainder is never spoken
  });

  it("ignores chunks pushed after cancellation", () => {
    const synthesize = vi.fn().mockResolvedValue(audioFor(1));
    const speaker = createOrderedSpeaker({ synthesize, deliver: () => undefined });

    speaker.cancel();
    speaker.push("late");

    expect(synthesize).not.toHaveBeenCalled();
  });

  it("keeps going after one chunk fails to synthesize", async () => {
    const delivered: number[] = [];
    const onError = vi.fn();
    const speaker = createOrderedSpeaker({
      synthesize: (text) => (text === "bad" ? Promise.reject(new Error("tts down")) : Promise.resolve(audioFor(2))),
      deliver: (audio) => delivered.push(indexOf(audio)),
      onError,
    });

    speaker.push("bad");
    speaker.push("good");
    await new Promise((r) => setTimeout(r, 10));

    expect(onError).toHaveBeenCalledTimes(1);
    expect(delivered).toEqual([2]); // one lost sentence must not mute the rest of the reply
  });
});
