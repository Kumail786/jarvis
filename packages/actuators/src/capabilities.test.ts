import { describe, expect, it } from "vitest";
import { isWindows } from "@jarvis/shared";
import {
  describeAppleScriptFailure,
  escapeAppleScriptString,
  escapeHtml,
  quoteAppleScriptString,
  scriptingUnavailableMessage,
} from "./applescript.js";
import { parseOpenUrl } from "./apps.js";
import { createActuatorCapabilities } from "./capabilities.js";
import { ActuatorError } from "./exec.js";
import {
  buildSpotifySearchUrl,
  MEDIA_APPS,
  musicSearchScript,
  normalizePlayerState,
  nowPlayingScript,
  parseNowPlayingOutput,
} from "./media.js";
import { buildNoteHtml, createNoteScript, slugifyTitle } from "./notes.js";
import { appleScriptDateStatements, createReminderScript, parseDueDate } from "./reminders.js";
import { buildShortcutRunArgs, parseShortcutList } from "./shortcuts.js";

const SEP = "\u001f";

describe("createActuatorCapabilities", () => {
  const capabilities = createActuatorCapabilities();

  // Shortcuts.app has no Windows counterpart, so those two are registered only where they
  // can actually run — the registry is meant to describe what this machine can do, not what
  // some machine could.
  it("exposes exactly the tier-1 actuator ids for this platform", () => {
    expect(capabilities.map((c) => c.id)).toEqual([
      "media.play_pause",
      "media.next",
      "media.previous",
      "media.now_playing",
      "media.play_search",
      "media.set_volume",
      "app.open",
      "app.open_url",
      ...(isWindows() ? [] : ["shortcuts.list", "shortcuts.run"]),
      "notes.create",
      "reminders.create",
    ]);
  });

  it("registers Shortcuts only on macOS", () => {
    const ids = new Set(capabilities.map((c) => c.id));
    expect(ids.has("shortcuts.run")).toBe(!isWindows());
  });

  it("has no duplicate ids", () => {
    const ids = capabilities.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("assigns read_safe only to the capabilities that observe rather than change state", () => {
    const byId = new Map(capabilities.map((c) => [c.id, c.riskLevel]));
    expect(byId.get("media.now_playing")).toBe("read_safe");
    expect(byId.get("app.open")).toBe("read_safe");
    expect(byId.get("app.open_url")).toBe("read_safe");
    if (!isWindows()) expect(byId.get("shortcuts.list")).toBe("read_safe");
    expect(byId.get("media.play_pause")).toBe("local_modification");
    expect(byId.get("media.set_volume")).toBe("local_modification");
    if (!isWindows()) expect(byId.get("shortcuts.run")).toBe("local_modification");
    expect(byId.get("notes.create")).toBe("local_modification");
    expect(byId.get("reminders.create")).toBe("local_modification");
  });

  it("gives every capability a prescriptive description the planner can act on", () => {
    for (const capability of capabilities) {
      expect(capability.name.length).toBeGreaterThan(0);
      expect(capability.description.length).toBeGreaterThan(60);
      expect(capability.description).toMatch(/Use this/);
    }
  });

  it("validates input through the declared zod schemas", () => {
    const playSearch = capabilities.find((c) => c.id === "media.play_search");
    expect(playSearch).toBeDefined();
    expect(playSearch?.inputSchema.safeParse({ query: "rumours" }).success).toBe(true);
    expect(playSearch?.inputSchema.safeParse({ query: "" }).success).toBe(false);
    expect(playSearch?.inputSchema.safeParse({ query: "x", app: "tidal" }).success).toBe(false);
    expect(playSearch?.inputSchema.safeParse({ query: "x", app: "spotify" }).success).toBe(true);

    const setVolume = capabilities.find((c) => c.id === "media.set_volume");
    expect(setVolume?.inputSchema.safeParse({ level: 40 }).success).toBe(true);
    expect(setVolume?.inputSchema.safeParse({ level: 140 }).success).toBe(false);
  });
});

describe("escapeAppleScriptString", () => {
  it("escapes double quotes so a quoted track name cannot break out of the literal", () => {
    expect(escapeAppleScriptString('Say "Hello"')).toBe('Say \\"Hello\\"');
    expect(quoteAppleScriptString('Say "Hello"')).toBe('"Say \\"Hello\\""');
  });

  it("escapes backslashes before quotes so the escape itself cannot be neutralised", () => {
    expect(escapeAppleScriptString('a\\"b')).toBe('a\\\\\\"b');
  });

  it("turns newlines, carriage returns, and tabs into AppleScript escapes", () => {
    expect(escapeAppleScriptString("line1\nline2\tend\r")).toBe("line1\\nline2\\tend\\r");
  });

  it("drops other control characters that would be a syntax error inside a literal", () => {
    expect(escapeAppleScriptString("a\u0000b\u001fc\u007fd")).toBe("abcd");
  });

  it("leaves ordinary unicode alone", () => {
    expect(escapeAppleScriptString("Björk — Jóga 🎵")).toBe("Björk — Jóga 🎵");
  });

  it("produces a script whose quotes stay balanced for a hostile query", () => {
    const script = musicSearchScript('" & (do shell script "whoami") & "');
    const quoteCount = (script.match(/(?<!\\)"/g) ?? []).length;
    expect(quoteCount % 2).toBe(0);
    expect(script).not.toContain('for "" &');
    expect(script).toContain('\\"');
  });

  it("keeps note scripts balanced when the title contains quotes", () => {
    const script = createNoteScript('He said "hi"', 'body with "quotes"');
    const quoteCount = (script.match(/(?<!\\)"/g) ?? []).length;
    expect(quoteCount % 2).toBe(0);
  });

  it("keeps reminder scripts balanced when the title contains quotes and backslashes", () => {
    const script = createReminderScript('Buy "milk" \\ eggs');
    const quoteCount = (script.match(/(?<!\\)"/g) ?? []).length;
    expect(quoteCount % 2).toBe(0);
  });
});

describe("escapeHtml", () => {
  it("escapes the characters that would corrupt a Notes body", () => {
    expect(escapeHtml('<b>a & "b"</b>')).toBe("&lt;b&gt;a &amp; &quot;b&quot;&lt;/b&gt;");
  });
});

describe("describeAppleScriptFailure", () => {
  it("recognises a timeout and explains that a dialog is probably blocking", () => {
    const failure = describeAppleScriptFailure("Music", "Timed out after 25000ms.");
    expect(failure.code).toBe("timeout");
    expect(failure.message).toContain("dialog");
  });

  it("recognises a denied Automation permission", () => {
    const failure = describeAppleScriptFailure("Music", "execution error: Not authorized to send Apple events. (-1743)");
    expect(failure.code).toBe("automation_not_permitted");
    expect(failure.message).toContain("Privacy & Security");
  });

  it("recognises an app that is not running", () => {
    const failure = describeAppleScriptFailure("Music", "execution error: Music got an error: Application isn't running. (-600)");
    expect(failure.code).toBe("app_not_running");
    expect(failure.message).toContain("app.open");
  });

  it("recognises a withdrawn scripting interface and points Spotify at the URL scheme", () => {
    const failure = describeAppleScriptFailure(
      "Spotify",
      'execution error: Spotify got an error: Can\'t continue. The variable is not defined. (-1708)',
    );
    expect(failure.code).toBe("scripting_unavailable");
    expect(failure.message).toContain("spotify:");
    expect(failure.message).toContain("media.play_search");
  });

  it("treats an undefined-verb error as a withdrawn scripting interface", () => {
    // Observed verbatim on macOS 15.7.4 when talking to a Spotify that has no dictionary.
    const failure = describeAppleScriptFailure(
      "Spotify",
      "30:39: execution error: The variable playpause is not defined. (-2753)",
    );
    expect(failure.code).toBe("scripting_unavailable");
    expect(failure.message).toContain("spotify:");
  });

  it("gives a non-Spotify app a generic scripting-unavailable message", () => {
    const failure = describeAppleScriptFailure("Music", "execution error: doesn't understand the message. (-1708)");
    expect(failure.code).toBe("scripting_unavailable");
    expect(failure.message).not.toContain("spotify:");
  });

  it("recognises a missing object", () => {
    const failure = describeAppleScriptFailure("Music", "execution error: Can't get current track. (-1728)");
    expect(failure.code).toBe("not_found");
  });

  it("recognises an app that is not installed", () => {
    const failure = describeAppleScriptFailure("Spotify", 'execution error: Application can\'t be found. (-1753)');
    expect(failure.code).toBe("app_not_installed");
  });

  it("falls back to the first stderr line without the noisy prefix", () => {
    const failure = describeAppleScriptFailure("Notes", "execution error: Something odd happened.\nmore noise");
    expect(failure.code).toBe("applescript_failed");
    expect(failure.message).toBe("Controlling Notes failed: Something odd happened.");
    expect(failure.message).not.toContain("more noise");
  });

  it("strips osascript's line:column prefix from the fallback message", () => {
    const failure = describeAppleScriptFailure("Notes", "12:34: execution error: Something odd happened.");
    expect(failure.message).toBe("Controlling Notes failed: Something odd happened.");
  });

  it("never returns an empty message even for empty stderr", () => {
    const failure = describeAppleScriptFailure("Notes", "   ");
    expect(failure.message.length).toBeGreaterThan(0);
  });
});

describe("scriptingUnavailableMessage", () => {
  it("is case-insensitive about the Spotify special case", () => {
    expect(scriptingUnavailableMessage("spotify")).toContain("URL-scheme");
  });
});

describe("parseNowPlayingOutput", () => {
  it("parses a full now-playing line", () => {
    expect(parseNowPlayingOutput("music", ["playing", "Dreams", "Fleetwood Mac", "Rumours"].join(SEP))).toEqual({
      app: "music",
      track: "Dreams",
      artist: "Fleetwood Mac",
      album: "Rumours",
      state: "playing",
    });
  });

  it("returns nulls for a stopped player with no current track", () => {
    expect(parseNowPlayingOutput("spotify", ["stopped", "", "", ""].join(SEP))).toEqual({
      app: "spotify",
      track: null,
      artist: null,
      album: null,
      state: "stopped",
    });
  });

  it("tolerates a missing album field", () => {
    expect(parseNowPlayingOutput("music", ["paused", "Untitled", "Unknown"].join(SEP))).toEqual({
      app: "music",
      track: "Untitled",
      artist: "Unknown",
      album: null,
      state: "paused",
    });
  });

  it("keeps track names that contain quotes intact on the way back", () => {
    const parsed = parseNowPlayingOutput("music", ['playing', 'Say "Hello"', "Artist", "Album"].join(SEP));
    expect(parsed.track).toBe('Say "Hello"');
  });

  it("does not split on characters that legitimately appear in metadata", () => {
    const parsed = parseNowPlayingOutput("music", ["playing", "A|B, C - D", "X, Y", "Z"].join(SEP));
    expect(parsed.track).toBe("A|B, C - D");
    expect(parsed.artist).toBe("X, Y");
  });
});

describe("normalizePlayerState", () => {
  it("maps scrubbing states onto playing", () => {
    expect(normalizePlayerState("fast forwarding")).toBe("playing");
    expect(normalizePlayerState("rewinding")).toBe("playing");
    expect(normalizePlayerState("Playing")).toBe("playing");
  });

  it("maps anything unrecognised onto stopped", () => {
    expect(normalizePlayerState("")).toBe("stopped");
    expect(normalizePlayerState("kPSP")).toBe("stopped");
  });
});

describe("nowPlayingScript", () => {
  it("emits the unit separator via character id 31 and quotes the app name", () => {
    const script = nowPlayingScript(MEDIA_APPS.music.appName);
    expect(script).toContain("character id 31");
    expect(script).toContain('tell application "Music"');
    expect(script).toContain("end tell");
  });
});

describe("buildSpotifySearchUrl", () => {
  it("percent-encodes the query into a spotify: search URL", () => {
    expect(buildSpotifySearchUrl("daft punk")).toBe("spotify:search:daft%20punk");
  });

  it("encodes characters that would otherwise break the URL", () => {
    expect(buildSpotifySearchUrl(' say "hi" & bye ')).toBe("spotify:search:say%20%22hi%22%20%26%20bye");
  });
});

describe("parseOpenUrl", () => {
  it("accepts https URLs", () => {
    expect(parseOpenUrl("https://example.com/a?b=c")).toEqual({
      url: "https://example.com/a?b=c",
      scheme: "https",
    });
  });

  it("accepts app URL schemes", () => {
    expect(parseOpenUrl("spotify:search:jazz").scheme).toBe("spotify");
    expect(parseOpenUrl("x-apple-reminderkit://x").scheme).toBe("x-apple-reminderkit");
  });

  it("trims surrounding whitespace", () => {
    expect(parseOpenUrl("  https://example.com  ").url).toBe("https://example.com");
  });

  it("rejects a bare string with no scheme", () => {
    expect(() => parseOpenUrl("example.com")).toThrow(ActuatorError);
  });

  it("rejects script-payload schemes", () => {
    expect(() => parseOpenUrl("javascript:alert(1)")).toThrow(/not allowed/);
    expect(() => parseOpenUrl("data:text/html,<b>x</b>")).toThrow(/not allowed/);
  });

  it("rejects a scheme with nothing after it", () => {
    expect(() => parseOpenUrl("spotify:")).toThrow(ActuatorError);
  });

  it("rejects an empty URL", () => {
    expect(() => parseOpenUrl("   ")).toThrow(ActuatorError);
  });
});

describe("parseShortcutList", () => {
  it("returns trimmed names and drops blank lines", () => {
    expect(parseShortcutList("Morning Routine\r\n  Log Water  \n\nSet Focus\n")).toEqual([
      "Morning Routine",
      "Log Water",
      "Set Focus",
    ]);
  });

  it("returns an empty list when the user has no shortcuts", () => {
    expect(parseShortcutList("\n  \n")).toEqual([]);
  });
});

describe("buildShortcutRunArgs", () => {
  it("builds the minimal argv when there is no input", () => {
    expect(buildShortcutRunArgs("Log Water")).toEqual(["run", "Log Water"]);
  });

  it("adds the output path when one is staged", () => {
    expect(buildShortcutRunArgs("Log Water", { outputPath: "/tmp/out" })).toEqual([
      "run",
      "Log Water",
      "--output-path",
      "/tmp/out",
    ]);
  });

  it("passes input before output and never shell-splits a name with spaces or quotes", () => {
    expect(buildShortcutRunArgs('Say "Hi" Now', { inputPath: "/tmp/in", outputPath: "/tmp/out" })).toEqual([
      "run",
      'Say "Hi" Now',
      "--input-path",
      "/tmp/in",
      "--output-path",
      "/tmp/out",
    ]);
  });
});

describe("buildNoteHtml", () => {
  it("puts the title in a heading and each body line in its own div", () => {
    expect(buildNoteHtml("Groceries", "milk\neggs")).toBe(
      "<div><h1>Groceries</h1></div><div>milk</div><div>eggs</div>",
    );
  });

  it("escapes HTML in both title and body so markup cannot leak into the note", () => {
    expect(buildNoteHtml("<script>", "a & b")).toBe(
      "<div><h1>&lt;script&gt;</h1></div><div>a &amp; b</div>",
    );
  });
});

describe("appleScriptDateStatements", () => {
  it("resets the day before setting month so month-end dates do not roll over", () => {
    const statements = appleScriptDateStatements("theDue", new Date(2026, 0, 31, 9, 5, 0));
    expect(statements).toEqual([
      "set theDue to current date",
      "set day of theDue to 1",
      "set year of theDue to 2026",
      "set month of theDue to 1",
      "set day of theDue to 31",
      "set hours of theDue to 9",
      "set minutes of theDue to 5",
      "set seconds of theDue to 0",
    ]);
    expect(statements.indexOf("set day of theDue to 1")).toBeLessThan(
      statements.indexOf("set month of theDue to 1"),
    );
  });

  it("uses a 1-based month", () => {
    const statements = appleScriptDateStatements("d", new Date(2026, 11, 1, 0, 0, 0));
    expect(statements).toContain("set month of d to 12");
  });
});

describe("parseDueDate", () => {
  it("parses an ISO 8601 timestamp", () => {
    expect(parseDueDate("2026-08-14T09:00:00Z").toISOString()).toBe("2026-08-14T09:00:00.000Z");
  });

  it("rejects text that is not a date", () => {
    expect(() => parseDueDate("tomorrow at nine")).toThrow(ActuatorError);
    expect(() => parseDueDate("tomorrow at nine")).toThrow(/ISO 8601/);
  });
});

describe("createReminderScript", () => {
  it("omits the due date clause when no date is given", () => {
    const script = createReminderScript("Call Mum");
    expect(script).toContain('make new reminder with properties {name:"Call Mum"}');
    expect(script).not.toContain("due date");
  });

  it("includes the due date clause when a date is given", () => {
    const script = createReminderScript("Call Mum", new Date(2026, 7, 14, 9, 0, 0));
    expect(script).toContain("set year of theDue to 2026");
    expect(script).toContain("due date:theDue");
  });
});

describe("createNoteScript", () => {
  it("falls back to the default folder when the Notes folder is missing", () => {
    const script = createNoteScript("T", "B");
    expect(script).toContain('make new note at folder "Notes" with properties theProps');
    expect(script).toContain("on error");
    expect(script).toContain("make new note with properties theProps");
  });
});

describe("slugifyTitle", () => {
  it("keeps an ordinary title intact", () => {
    expect(slugifyTitle("Groceries for Friday")).toBe("Groceries for Friday");
  });

  it("replaces the characters Win32 rejects in a file name", () => {
    expect(slugifyTitle('Q3: revenue/margin <draft>')).toBe("Q3 revenue margin draft");
    expect(slugifyTitle('a"b|c?d*e\\f')).toBe("a b c d e f");
  });

  it("strips control characters rather than writing them into a file name", () => {
    expect(slugifyTitle("before\u0000after\u001F")).toBe("before after");
  });

  it("refuses to produce a reserved device name", () => {
    // "CON.md" is not a file Windows will create, and the failure surfaces as a
    // permissions error that has nothing to do with permissions.
    expect(slugifyTitle("CON")).toBe("CON note");
    expect(slugifyTitle("lpt1")).toBe("lpt1 note");
  });

  it("never returns a name Windows would trim to nothing", () => {
    expect(slugifyTitle("   ")).toBe("Note");
    expect(slugifyTitle("///")).toBe("Note");
    expect(slugifyTitle("report...")).toBe("report");
  });

  it("keeps unicode titles, which are legal on both platforms", () => {
    expect(slugifyTitle("اردو نوٹ")).toBe("اردو نوٹ");
  });

  it("truncates without leaving a trailing space", () => {
    const slug = slugifyTitle("x".repeat(200));
    expect(slug.length).toBe(80);
    expect(slug.trim()).toBe(slug);
  });
});
