import { ActuatorError, run } from "./exec.js";

/**
 * Escapes a value for use inside an AppleScript double-quoted string literal.
 *
 * AppleScript literals only understand `\\`, `\"`, `\n`, `\r` and `\t`, so every
 * other control character is dropped rather than emitted raw (a stray newline
 * inside a literal is a syntax error, which is exactly how a track name like
 * `Say "Hello"` would otherwise break the script).
 */
export function escapeAppleScriptString(value: string): string {
  let escaped = "";
  for (const char of value) {
    switch (char) {
      case "\\":
        escaped += "\\\\";
        break;
      case '"':
        escaped += '\\"';
        break;
      case "\n":
        escaped += "\\n";
        break;
      case "\r":
        escaped += "\\r";
        break;
      case "\t":
        escaped += "\\t";
        break;
      default: {
        const code = char.codePointAt(0) ?? 0;
        if (code < 0x20 || code === 0x7f) break;
        escaped += char;
      }
    }
  }
  return escaped;
}

/** `foo "bar"` -> `"foo \"bar\""` — the literal you interpolate into a script. */
export function quoteAppleScriptString(value: string): string {
  return `"${escapeAppleScriptString(value)}"`;
}

/** Escapes a value for the HTML bodies that Notes.app expects. */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export interface AppleScriptFailure {
  message: string;
  code: string;
}

const ERROR_NUMBER_PATTERN = /\((-\d{2,5})\)/;

/** Strips osascript's `30:39: execution error:` line/column noise from a message. */
export function cleanStderrLine(line: string): string {
  return line
    .trim()
    .replace(/^\d+:\d+:\s*/, "")
    .replace(/^execution error:\s*/i, "")
    .trim();
}

/**
 * Turns an `osascript` stderr dump into a message the caller can act on.
 *
 * Everything here is pure so the mapping can be unit-tested without any of the
 * apps installed — which matters because the failure paths (app missing,
 * Automation denied, scripting dictionary withdrawn) are the ones a voice
 * assistant hits most often and can least afford to surface as noise.
 */
export function describeAppleScriptFailure(appName: string, stderr: string): AppleScriptFailure {
  const raw = stderr.trim();
  const errorNumber = ERROR_NUMBER_PATTERN.exec(raw)?.[1] ?? "";
  const lower = raw.toLowerCase();

  if (/timed out after \d+ms/.test(lower)) {
    return {
      code: "timeout",
      message:
        `${appName} did not respond in time. It is most likely showing a dialog that needs a human ` +
        `(a sign-in prompt, a purchase confirmation, or a permission request) — ask the user to check its window.`,
    };
  }

  if (errorNumber === "-1743" || lower.includes("not authorized") || lower.includes("not authorised")) {
    return {
      code: "automation_not_permitted",
      message:
        `macOS blocked this app from controlling ${appName}. Grant permission in ` +
        `System Settings > Privacy & Security > Automation, then try again.`,
    };
  }

  if (errorNumber === "-600" || lower.includes("isn't running") || lower.includes("is not running")) {
    return {
      code: "app_not_running",
      message: `${appName} is not running. Open it first (app.open with name "${appName}") and retry.`,
    };
  }

  // An app with no scripting dictionary makes osascript parse its verbs as bare
  // variables ("The variable playpause is not defined", -2753) rather than saying
  // anything about scripting — which is exactly how a Spotify build with the
  // interface withdrawn (or missing entirely) fails.
  if (
    errorNumber === "-1708" ||
    errorNumber === "-10000" ||
    errorNumber === "-2753" ||
    lower.includes("doesn't understand") ||
    lower.includes("does not understand") ||
    lower.includes("no scripting") ||
    lower.includes("not scriptable") ||
    /variable .+ is not defined/.test(lower)
  ) {
    return {
      code: "scripting_unavailable",
      message: scriptingUnavailableMessage(appName),
    };
  }

  if (errorNumber === "-1728" || lower.includes("can't get") || lower.includes("can’t get")) {
    return {
      code: "not_found",
      message: `${appName} could not find the item this action asked for. It may have no current track, or the name may not match anything.`,
    };
  }

  if (errorNumber === "-10004" || lower.includes("privilege violation")) {
    return {
      code: "privilege_violation",
      message: `${appName} refused the request as a privilege violation. Check the app's Automation permission in System Settings > Privacy & Security.`,
    };
  }

  if (errorNumber === "-128" || lower.includes("user canceled") || lower.includes("user cancelled")) {
    return {
      code: "cancelled",
      message: `The ${appName} action was cancelled before it completed.`,
    };
  }

  if (
    errorNumber === "-2700" ||
    errorNumber === "-2741" ||
    lower.includes("syntax error") ||
    lower.includes("expected end of line")
  ) {
    return {
      code: "script_error",
      message: `The script sent to ${appName} was rejected as invalid. This is a bug in the actuator, not something the user can fix.`,
    };
  }

  if (
    lower.includes("application can't be found") ||
    lower.includes("application can’t be found") ||
    lower.includes("can't be found") ||
    errorNumber === "-1753"
  ) {
    return {
      code: "app_not_installed",
      message: `${appName} does not appear to be installed on this Mac.`,
    };
  }

  const firstLine = cleanStderrLine(raw.split("\n").find((line) => line.trim().length > 0) ?? "");
  return {
    code: "applescript_failed",
    message:
      firstLine.length > 0
        ? `Controlling ${appName} failed: ${firstLine}`
        : `Controlling ${appName} failed for an unknown reason.`,
  };
}

/**
 * Some apps ship without a scripting dictionary, and recent Spotify builds for Mac
 * withdrew theirs entirely — so the caller needs to be told which alternative path
 * to take rather than being handed a dead end.
 */
export function scriptingUnavailableMessage(appName: string): string {
  if (appName.toLowerCase() === "spotify") {
    return (
      "This build of Spotify does not expose an AppleScript interface (recent Mac releases removed it). " +
      "Use the URL-scheme path instead: app.open_url with a spotify: URL (e.g. spotify:search:daft%20punk), " +
      "or media.play_search which already prefers that path."
    );
  }
  return `${appName} does not expose the AppleScript command this action needs on this version of macOS. Try driving it another way (app.open_url or a Shortcut).`;
}

export interface AppleScriptOptions {
  /** Name used in error messages, e.g. "Music". Defaults to a generic phrasing. */
  appName?: string;
  timeoutMs?: number;
}

/**
 * Runs an AppleScript and returns its trimmed stdout, translating any failure into
 * an {@link ActuatorError} with an actionable message.
 */
export async function runAppleScript(script: string, options: AppleScriptOptions = {}): Promise<string> {
  const appName = options.appName ?? "the target app";
  const result = await run("osascript", ["-e", script], { timeoutMs: options.timeoutMs ?? 20_000 });
  if (result.exitCode !== 0) {
    const failure = describeAppleScriptFailure(appName, result.stderr);
    throw new ActuatorError(failure.message, failure.code);
  }
  return result.stdout.trim();
}

/** Same as {@link runAppleScript} but hands the failure back instead of throwing. */
export async function tryAppleScript(
  script: string,
  options: AppleScriptOptions = {},
): Promise<{ ok: true; output: string } | { ok: false; failure: AppleScriptFailure }> {
  const appName = options.appName ?? "the target app";
  const result = await run("osascript", ["-e", script], { timeoutMs: options.timeoutMs ?? 20_000 });
  if (result.exitCode !== 0) {
    return { ok: false, failure: describeAppleScriptFailure(appName, result.stderr) };
  }
  return { ok: true, output: result.stdout.trim() };
}
