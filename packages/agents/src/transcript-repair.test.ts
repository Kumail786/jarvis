import { describe, expect, it } from "vitest";
import { isPlausibleRepair, DEFAULT_GLOSSARY } from "./transcript-repair.js";

describe("isPlausibleRepair", () => {
  it("accepts a faithful rewrite", () => {
    expect(isPlausibleRepair("acme teraso atara linear ka ticket", "ACME-1318 لائنیر کا ٹکٹ")).toBe(true);
    expect(isPlausibleRepair("اچھا کیا حال ہے؟", "اچھا کیا حال ہے؟")).toBe(true);
  });

  it("rejects the repairer answering instead of rewriting", () => {
    // Observed in testing: given clean input the model replied as an assistant. Without
    // this guard that reply would have been sent to the agent as if the user had said it.
    const raw = "اچھا اور بتاؤ کیا حال ہے؟";
    const answered =
      "I'm here to repair speech-to-text output for Urdu transcripts.\nPlease provide the raw transcript that needs correction.";
    expect(isPlausibleRepair(raw, answered)).toBe(false);
  });

  it("rejects an empty result", () => {
    // Also observed: some configurations returned nothing at all.
    expect(isPlausibleRepair("Can you check my Linear backlog?", "")).toBe(false);
  });

  it("rejects a result that ballooned in length", () => {
    expect(isPlausibleRepair("pause", "pause".padEnd(200, " x"))).toBe(false);
  });

  it("rejects a result that collapsed to almost nothing", () => {
    expect(isPlausibleRepair("check my linear backlog and tell me what is in progress", "ok")).toBe(false);
  });

  it("measures length in code points, so Urdu is not mis-sized", () => {
    const urdu = "لائنیر اور سلیک دونوں کھولو";
    expect(isPlausibleRepair(urdu, urdu)).toBe(true);
  });
});

describe("DEFAULT_GLOSSARY", () => {
  it("covers the terms that were actually mis-heard in real use", () => {
    for (const term of ["Linear", "Slack", "Jarvis", "Claude Code"]) {
      expect(DEFAULT_GLOSSARY).toContain(term);
    }
  });

  it("has no duplicates or blanks, since it is fed to the recogniser verbatim", () => {
    expect(new Set(DEFAULT_GLOSSARY).size).toBe(DEFAULT_GLOSSARY.length);
    expect(DEFAULT_GLOSSARY.every((term) => term.trim().length > 0)).toBe(true);
  });
});
