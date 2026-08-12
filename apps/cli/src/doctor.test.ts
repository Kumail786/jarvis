import { describe, expect, it } from "vitest";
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

  it("always includes a macOS check", () => {
    const checks = runDoctorChecks();
    expect(checks.some((c) => c.id === "macos")).toBe(true);
  });
});
