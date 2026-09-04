import { describe, expect, it } from "vitest";
import { isWindows } from "@jarvis/shared";
import { runDoctorChecks } from "./doctor.js";

describe("runDoctorChecks", () => {
  it("returns a non-empty list of checks with valid statuses", () => {
    const checks = runDoctorChecks();
    expect(checks.length).toBeGreaterThan(0);
    for (const check of checks) {
      expect(["ok", "warn", "missing"]).toContain(check.status);
      expect(check.id).toBeTruthy();
      expect(check.label).toBeTruthy();
    }
  });

  it("always reports the platform, and reports it as supported when it is", () => {
    const platformCheck = runDoctorChecks().find((c) => c.id === "platform");
    expect(platformCheck).toBeDefined();
    // The suite only ever runs on a platform Jarvis supports, so an "unsupported" verdict
    // here means the detection itself is broken.
    expect(platformCheck?.status).toBe("ok");
  });

  it("checks the automation backend this platform actually uses", () => {
    const backend = runDoctorChecks().find((c) => c.id === "automation_backend");
    expect(backend).toBeDefined();
    expect(backend?.label).toContain(isWindows() ? "Windows" : "Peekaboo");
  });

  it("asks about UI Automation only on Windows", () => {
    const ids = new Set(runDoctorChecks().map((c) => c.id));
    expect(ids.has("ui_automation")).toBe(isWindows());
  });

  it("never blocks setup on an absent automation backend", () => {
    // Jarvis is still useful as text chat without a GUI tier, and on macOS Peekaboo is a
    // separate install — so a missing backend must stay a warning, not a hard stop.
    const backend = runDoctorChecks().find((c) => c.id === "automation_backend");
    expect(backend?.status === "missing" ? backend.fix : "has a fix").toBeTruthy();
  });
});
