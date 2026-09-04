import { describe, expect, it } from "vitest";
import { activityToolLabel, isInternalTool, serviceNameFor, toolLabel, toolNameFromActivityText } from "./tool-labels.js";

describe("hiding internal tools", () => {
  it("hides bookkeeping tools entirely rather than relabelling them", () => {
    // The user cannot act on "the agent loaded a tool schema", so it must not
    // occupy the single line of status the ambient view has.
    expect(toolLabel("ToolSearch")).toBeNull();
    expect(toolLabel("TodoWrite")).toBeNull();
    expect(toolLabel("BashOutput")).toBeNull();
    expect(isInternalTool("ToolSearch")).toBe(true);
  });

  it("hides them behind an mcp prefix too", () => {
    expect(toolLabel("mcp__jarvis__test_echo")).toBeNull();
    expect(isInternalTool("mcp__jarvis__test_echo")).toBe(true);
  });

  it("does not hide real work", () => {
    expect(isInternalTool("Bash")).toBe(false);
    expect(isInternalTool("mcp__claude_ai_Linear__list_issues")).toBe(false);
  });

  it("hides an empty name instead of rendering a stray phrase", () => {
    expect(toolLabel("")).toBeNull();
    expect(toolLabel("   ")).toBeNull();
  });
});

describe("built-in Claude Code tools", () => {
  it("never leaks the identifier", () => {
    expect(toolLabel("Bash")).toBe("Running a command");
    expect(toolLabel("Read")).toBe("Reading a file");
    expect(toolLabel("Write")).toBe("Writing a file");
    expect(toolLabel("Edit")).toBe("Writing a file");
    expect(toolLabel("Grep")).toBe("Searching files");
    expect(toolLabel("Glob")).toBe("Looking through files");
    expect(toolLabel("WebSearch")).toBe("Searching the web");
    expect(toolLabel("WebFetch")).toBe("Reading a web page");
    expect(toolLabel("Task")).toBe("Delegating to Claude Code");
  });
});

describe("Jarvis capabilities", () => {
  it("labels the SDK tool name", () => {
    expect(toolLabel("mcp__jarvis__media_play_pause")).toBe("Playing media");
    expect(toolLabel("mcp__jarvis__shell_execute")).toBe("Running a command");
    expect(toolLabel("mcp__jarvis__memory_remember")).toBe("Remembering");
    expect(toolLabel("mcp__jarvis__claude_run_task")).toBe("Delegating to Claude Code");
    expect(toolLabel("mcp__jarvis__app_open")).toBe("Controlling an app");
    expect(toolLabel("mcp__jarvis__shortcuts_run")).toBe("Controlling an app");
    expect(toolLabel("mcp__jarvis__browser_navigate")).toBe("Browsing");
    expect(toolLabel("mcp__jarvis__system_info")).toBe("Checking the system");
    expect(toolLabel("mcp__jarvis__reminders_create")).toBe("Setting a reminder");
  });

  it("labels the dotted capability id the same way", () => {
    // Some paths report the registry id rather than the SDK tool name.
    expect(toolLabel("media.play_pause")).toBe("Playing media");
    expect(toolLabel("shell.execute")).toBe("Running a command");
    expect(toolLabel("memory.recall")).toBe("Remembering");
  });

  it("distinguishes reading, writing and deleting files", () => {
    expect(toolLabel("filesystem.read")).toBe("Reading a file");
    expect(toolLabel("filesystem.write")).toBe("Writing a file");
    expect(toolLabel("filesystem.mkdir")).toBe("Writing a file");
    expect(toolLabel("filesystem.trash")).toBe("Deleting a file");
    expect(toolLabel("filesystem.delete_permanently")).toBe("Deleting a file");
    expect(toolLabel("filesystem.search")).toBe("Looking through files");
  });

  it("falls back to a readable phrase for an unknown Jarvis capability", () => {
    expect(toolLabel("mcp__jarvis__thermostat_set_temperature")).toBe("Working on thermostat set temperature");
  });
});

describe("MCP services", () => {
  it("says Checking for reads", () => {
    expect(toolLabel("mcp__claude_ai_Linear__list_issues")).toBe("Checking Linear");
    expect(toolLabel("mcp__claude_ai_Linear__get_issue")).toBe("Checking Linear");
    expect(toolLabel("mcp__claude_ai_Gmail__search_threads")).toBe("Checking Gmail");
  });

  it("derives a sensible fallback for writes", () => {
    expect(toolLabel("mcp__claude_ai_Slack__slack_send_message")).toBe("Working with Slack");
    expect(toolLabel("mcp__claude_ai_Gmail__create_draft")).toBe("Working with Gmail");
    expect(toolLabel("mcp__claude_ai_Linear__save_issue")).toBe("Working with Linear");
  });

  it("recognises a browser driver whatever the server is called", () => {
    expect(toolLabel("mcp__playwright__browser_click")).toBe("Browsing");
    expect(toolLabel("mcp__cua-driver__browser_navigate")).toBe("Browsing");
  });

  it("handles a service it has never seen", () => {
    expect(toolLabel("mcp__plugin_hubspot_hubspot__list_contacts")).toBe("Checking Hubspot");
    expect(toolLabel("mcp__acme__do_the_thing")).toBe("Working with Acme");
  });

  it("survives a malformed name instead of showing the raw string", () => {
    const label = toolLabel("mcp__weird");
    expect(label).not.toBeNull();
    expect(label).not.toContain("mcp__");
  });
});

describe("service names", () => {
  it("strips wrapper prefixes and repeated words", () => {
    expect(serviceNameFor("claude_ai_Linear")).toBe("Linear");
    expect(serviceNameFor("plugin_slack_slack")).toBe("Slack");
    expect(serviceNameFor("github")).toBe("GitHub");
  });
});

describe("activity feed text", () => {
  it("reads the tool name back out of a feed entry", () => {
    expect(toolNameFromActivityText("→ mcp__claude_ai_Linear__list_issues")).toBe("mcp__claude_ai_Linear__list_issues");
    expect(toolNameFromActivityText("✓ Bash")).toBe("Bash");
    expect(toolNameFromActivityText("✗ Bash")).toBe("Bash");
  });

  it("labels a feed entry, hiding the internal ones", () => {
    expect(activityToolLabel("→ mcp__claude_ai_Linear__list_issues")).toBe("Checking Linear");
    expect(activityToolLabel("✓ ToolSearch")).toBeNull();
  });
});

describe("desktop capabilities", () => {
  it("says what each area of the desktop namespace is actually doing", () => {
    expect(toolLabel("desktop.screen.capture")).toBe("Looking at the screen");
    expect(toolLabel("desktop.window.focus")).toBe("Arranging windows");
    expect(toolLabel("desktop.input.type")).toBe("Using the keyboard and mouse");
    expect(toolLabel("desktop.clipboard.get")).toBe("Using the clipboard");
    expect(toolLabel("desktop.app.launch")).toBe("Controlling an app");
  });

  it("falls back to a sensible phrase for an unseen desktop action", () => {
    expect(toolLabel("desktop.something.new")).toBe("Controlling an app");
  });

  it("labels them the same whether they arrive dotted or as SDK tool names", () => {
    expect(toolLabel("mcp__jarvis__desktop_screen_capture")).toBe("Looking at the screen");
  });
});
