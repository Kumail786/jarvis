import { describe, expect, it } from "vitest";
import { isDeliberateInterruption } from "./barge-in.js";

describe("isDeliberateInterruption", () => {
  it("ignores the fragments the recognizer emits when it is unsure", () => {
    // Each of these used to cancel the whole rest of the reply, which is why long
    // answers appeared never to be spoken at all.
    for (const noise of ["", "  ", "a", "uh", "mm", "the"]) {
      expect(isDeliberateInterruption(noise), JSON.stringify(noise)).toBe(false);
    }
  });

  it("treats a real sentence as an interruption", () => {
    expect(isDeliberateInterruption("no wait")).toBe(true);
    expect(isDeliberateInterruption("actually check Linear instead")).toBe(true);
  });

  it("still allows a deliberate single-word interruption", () => {
    for (const word of ["stop", "wait", "ruko", "nahi"]) {
      expect(isDeliberateInterruption(word), word).toBe(true);
    }
  });

  it("handles Urdu script", () => {
    expect(isDeliberateInterruption("روکو")).toBe(true);
    expect(isDeliberateInterruption("نہیں سنو")).toBe(true);
    expect(isDeliberateInterruption("اب")).toBe(false); // two characters, not a real utterance
  });

  it("ignores surrounding whitespace when judging length", () => {
    expect(isDeliberateInterruption("   stop   ")).toBe(true);
    expect(isDeliberateInterruption("   a   ")).toBe(false);
  });
});
