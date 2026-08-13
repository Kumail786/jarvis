import { ActuatorError, run } from "./exec.js";

export interface OpenAppResult {
  app: string;
  launched: true;
}

/** Schemes that only make sense as script injection, never as "open this for the user". */
const BLOCKED_URL_SCHEMES = new Set(["javascript", "data", "vbscript", "blob", "about"]);

const SCHEME_PATTERN = /^([a-zA-Z][a-zA-Z0-9+.-]*):(.*)$/s;

export interface ParsedUrl {
  url: string;
  scheme: string;
}

/**
 * Validates a URL for `open`. Accepts web URLs and app schemes alike (`spotify:`,
 * `x-apple-reminderkit:`, `raycast:`, …) because handing an app its own URL is the
 * fastest actuator there is — but refuses schemes that are only ever code payloads.
 *
 * Pure, so the accept/reject policy is unit-testable without launching anything.
 */
export function parseOpenUrl(rawUrl: string): ParsedUrl {
  const url = rawUrl.trim();
  if (url.length === 0) {
    throw new ActuatorError("A URL is required.", "invalid_input");
  }
  const match = SCHEME_PATTERN.exec(url);
  if (match === null) {
    throw new ActuatorError(
      `"${rawUrl}" has no URL scheme. Pass a full URL such as https://example.com or an app URL such as spotify:search:jazz.`,
      "invalid_input",
    );
  }
  const scheme = (match[1] ?? "").toLowerCase();
  const rest = match[2] ?? "";
  if (BLOCKED_URL_SCHEMES.has(scheme)) {
    throw new ActuatorError(
      `The "${scheme}:" scheme is not allowed. Use an https URL or an app URL scheme instead.`,
      "invalid_input",
    );
  }
  if (rest.trim().length === 0) {
    throw new ActuatorError(`"${rawUrl}" is only a scheme with nothing after it.`, "invalid_input");
  }
  return { url, scheme };
}

/** Launches (or focuses) an app by its display name via `open -a`. */
export async function openApp(name: string): Promise<OpenAppResult> {
  const trimmed = name.trim();
  if (trimmed.length === 0) {
    throw new ActuatorError("An application name is required.", "invalid_input");
  }
  const result = await run("open", ["-a", trimmed], { timeoutMs: 15_000 });
  if (result.exitCode !== 0) {
    const stderr = result.stderr.trim();
    if (/unable to find application/i.test(stderr)) {
      throw new ActuatorError(
        `No application named "${trimmed}" is installed on this Mac. Check the exact name in /Applications.`,
        "app_not_installed",
      );
    }
    throw new ActuatorError(
      stderr.length > 0 ? `Could not open "${trimmed}": ${stderr}` : `Could not open "${trimmed}".`,
      "open_failed",
    );
  }
  return { app: trimmed, launched: true };
}

export interface OpenUrlResult {
  url: string;
  scheme: string;
  opened: true;
}

/** Hands a URL to whichever app owns its scheme, via `open`. */
export async function openUrl(rawUrl: string): Promise<OpenUrlResult> {
  const { url, scheme } = parseOpenUrl(rawUrl);
  const result = await run("open", [url], { timeoutMs: 15_000 });
  if (result.exitCode !== 0) {
    const stderr = result.stderr.trim();
    if (/no application knows how to open/i.test(stderr)) {
      throw new ActuatorError(
        `No app on this Mac handles "${scheme}:" URLs, so ${url} could not be opened.`,
        "no_url_handler",
      );
    }
    throw new ActuatorError(
      stderr.length > 0 ? `Could not open ${url}: ${stderr}` : `Could not open ${url}.`,
      "open_failed",
    );
  }
  return { url, scheme, opened: true };
}
