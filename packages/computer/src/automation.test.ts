import { describe, expect, it } from "vitest";
import { isWindows } from "@jarvis/shared";
import { backendName, runAutomation, AutomationError } from "./automation.js";
import { listScreens } from "./interaction.js";

describe("automation backend", () => {
  it("names the backend this platform actually uses", () => {
    expect(backendName()).toBe(isWindows() ? "PowerShell" : "Peekaboo");
  });
});

// These drive the real backend. On Windows that is the bundled PowerShell host, which needs
// nothing installed, so the tests are meaningful on any Windows machine. On macOS they are
// skipped unless Peekaboo happens to be present — a CI box without it should not fail here.
const canDriveBackend = isWindows();

// Every test here spawns at least one real PowerShell process — ~300ms warm, ~800ms on a
// cold assembly cache — and some make several calls. Vitest's 5s default is not a budget for
// that once other packages' suites are running alongside, so it is raised deliberately
// rather than left to flake.
describe.runIf(canDriveBackend)("the Windows automation host", { timeout: 60_000 }, () => {
  it("answers a ping through the shared envelope", async () => {
    const result = await runAutomation<{ ok: boolean; host: string }>(["ping"]);
    expect(result.ok).toBe(true);
    expect(result.host).toBe("jarvis-automation");
  });

  it("reports at least one screen with sane dimensions", async () => {
    const screens = await listScreens();
    expect(screens.length).toBeGreaterThan(0);
    const main = screens.find((screen) => screen.is_main) ?? screens[0];
    expect(main?.width).toBeGreaterThan(0);
    expect(main?.height).toBeGreaterThan(0);
  });

  it("round-trips non-ASCII text through the base64 payload and back out as JSON", async () => {
    // The encoding path has three hops that can each mangle text — Node argv, PowerShell's
    // parameter binding, and PowerShell 5.1's default output code page. Urdu proves all three.
    const text = "jarvis اردو — \"quoted\" & 100%";
    const previous = await runAutomation<{ text: string }>(["clipboard", "get"]);
    try {
      await runAutomation(["clipboard", "set", text]);
      const read = await runAutomation<{ text: string }>(["clipboard", "get"]);
      expect(read.text).toBe(text);
    } finally {
      await runAutomation(["clipboard", "set", previous.text]);
    }
  });

  it("surfaces a backend failure as an AutomationError with its code", async () => {
    await expect(runAutomation(["definitely-not-a-command"])).rejects.toBeInstanceOf(AutomationError);
    await expect(runAutomation(["definitely-not-a-command"])).rejects.toMatchObject({
      code: "unknown_command",
    });
  });

  // Regression: the host caches its compiled C# layer under LOCALAPPDATA, and that variable
  // is genuinely absent in some child-process environments (a Vitest worker's, for one).
  // A missing cache location must cost speed, never correctness — an optimisation that can
  // break the thing it optimises is worse than no optimisation.
  it("still works when the cache directory cannot be located", async () => {
    const saved = process.env["LOCALAPPDATA"];
    delete process.env["LOCALAPPDATA"];
    try {
      const result = await runAutomation<{ ok: boolean }>(["ping"]);
      expect(result.ok).toBe(true);
    } finally {
      if (saved !== undefined) process.env["LOCALAPPDATA"] = saved;
    }
  });

  it("reports which permissions the platform actually has", async () => {
    const result = await runAutomation<{ permissions: Array<{ name: string; isGranted: boolean }> }>([
      "permissions",
    ]);
    const names = result.permissions.map((permission) => permission.name);
    expect(names).toContain("UI Automation");
    // Windows does not gate input or capture per app, so these must report as granted —
    // if they ever report otherwise, the doctor's advice would send the user hunting for a
    // settings pane that does not exist.
    const capture = result.permissions.find((permission) => permission.name === "Screen Recording");
    expect(capture?.isGranted).toBe(true);
  });
});
