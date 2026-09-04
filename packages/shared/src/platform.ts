import { platform } from "node:os";

/** The platforms Jarvis has a real automation backend for. */
export type SupportedPlatform = "darwin" | "win32";

export const SUPPORTED_PLATFORMS: readonly SupportedPlatform[] = ["darwin", "win32"];

/**
 * Thrown when a capability exists on one platform and genuinely has no counterpart on
 * another (Shortcuts.app, say). Distinct from a runtime failure: the honest answer is
 * "this machine cannot do that", and the agent should route around it rather than retry.
 */
export class PlatformUnsupportedError extends Error {
  readonly code = "platform_unsupported";

  constructor(what: string) {
    super(`${what} is not available on ${platformLabel()}.`);
    this.name = "PlatformUnsupportedError";
  }
}

export function currentPlatform(): SupportedPlatform | "unsupported" {
  const value = platform();
  return value === "darwin" || value === "win32" ? value : "unsupported";
}

export function isMac(): boolean {
  return platform() === "darwin";
}

export function isWindows(): boolean {
  return platform() === "win32";
}

/**
 * How the machine should be *named* in anything a user reads or hears — "your Mac",
 * "your PC". The system prompt and every error message go through this so a Windows
 * user is never told to check System Settings.
 */
export function platformLabel(): string {
  switch (platform()) {
    case "darwin":
      return "macOS";
    case "win32":
      return "Windows";
    default:
      return platform();
  }
}

/** The noun for the machine itself, for sentences like "running on your PC". */
export function machineNoun(): string {
  return isMac() ? "Mac" : isWindows() ? "PC" : "computer";
}

/**
 * Picks the implementation for the current platform.
 *
 * Every platform-split module funnels through this instead of scattering
 * `process.platform === "darwin"` checks, so adding a third platform means adding one
 * branch per module rather than hunting for conditionals.
 */
export function selectByPlatform<T>(choices: { darwin: T; win32: T }): T {
  const current = currentPlatform();
  if (current === "unsupported") {
    throw new Error(
      `Jarvis supports macOS and Windows; this process is running on ${platform()}. ` +
        `See docs/adr/0003-cross-platform-backends.md for what a new platform has to provide.`,
    );
  }
  return choices[current];
}
