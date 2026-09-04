/**
 * Human phrases for the raw tool names the agent reports.
 *
 * The ambient view says what Jarvis is *doing*, never which tool it reached for:
 * `mcp__claude_ai_Linear__list_issues` reads as "Checking Linear". Raw identifiers stay
 * in the drawer's task drill-down, which is the debug surface and may show them verbatim.
 *
 * Nothing here depends on the daemon's wire types — a tool name is just a string, and the
 * mapping degrades to a derived phrase rather than failing when it meets one it has never
 * seen. Tools that are pure bookkeeping return `null` so callers hide them entirely; a
 * relabelled "Searching for tools" is noise the user cannot act on.
 */

/** Markers the activity feed prefixes tool entries with (`→ name`, `✓ name`, `✗ name`). */
const ACTIVITY_MARKER = /^[→✓✗·]+\s*/u;

/**
 * Bookkeeping tools: hidden, never relabelled. These describe the agent talking to
 * itself (loading tool schemas, tracking its own todos), not work the user asked for.
 */
const INTERNAL_TOOLS = new Set([
  "toolsearch",
  "todowrite",
  "todoread",
  "exitplanmode",
  "bashoutput",
  "killshell",
  "killbash",
  "listmcpresources",
  "readmcpresource",
  "enterworktree",
  "exitworktree",
  "test_echo",
]);

/** Claude Code's own tools, which arrive without an `mcp__` prefix. */
const BUILTIN_LABELS: Record<string, string> = {
  read: "Reading a file",
  write: "Writing a file",
  edit: "Writing a file",
  multiedit: "Writing a file",
  notebookedit: "Writing a file",
  bash: "Running a command",
  glob: "Looking through files",
  ls: "Looking through files",
  grep: "Searching files",
  websearch: "Searching the web",
  webfetch: "Reading a web page",
  task: "Delegating to Claude Code",
  agent: "Delegating to Claude Code",
  skill: "Using a skill",
  monitor: "Watching for changes",
  artifact: "Publishing a page",
};

/** Jarvis' own capabilities are namespaced (`media.play_pause` → `media_play_pause`). */
const NAMESPACE_LABELS: Record<string, string> = {
  shell: "Running a command",
  browser: "Browsing",
  app: "Controlling an app",
  shortcuts: "Controlling an app",
  osascript: "Controlling an app",
  media: "Playing media",
  memory: "Remembering",
  claude: "Delegating to Claude Code",
  notes: "Writing a note",
  reminders: "Setting a reminder",
  process: "Checking the system",
  system: "Checking the system",
  computer: "Looking at the screen",
  screen: "Looking at the screen",
  skill: "Using a skill",
  skills: "Using a skill",
};

/**
 * The `desktop.*` namespace spans several unrelated actions — launching an app, moving a
 * window, taking a screenshot, typing — so one label for the whole namespace would be wrong
 * most of the time. These are matched on the second segment instead.
 *
 * (Before the macOS/Windows split these were `mac.*` and had no entry at all, so the feed
 * showed "Working on mac screen capture".)
 */
const DESKTOP_LABELS: Record<string, string> = {
  app: "Controlling an app",
  window: "Arranging windows",
  screen: "Looking at the screen",
  input: "Using the keyboard and mouse",
  clipboard: "Using the clipboard",
};

/** Display spellings for service names that capitalisation alone would get wrong. */
const SERVICE_NAMES: Record<string, string> = {
  ai: "AI",
  asana: "Asana",
  calendar: "Calendar",
  drive: "Drive",
  figma: "Figma",
  github: "GitHub",
  gitlab: "GitLab",
  gmail: "Gmail",
  google: "Google",
  jira: "Jira",
  linear: "Linear",
  notion: "Notion",
  sentry: "Sentry",
  slack: "Slack",
  stripe: "Stripe",
  vercel: "Vercel",
};

/** Leading verbs that mean "went and looked", so the phrase can say "Checking X". */
const READ_VERBS = new Set([
  "list",
  "get",
  "search",
  "read",
  "find",
  "fetch",
  "describe",
  "view",
  "check",
  "show",
  "query",
  "outline",
  "count",
  "summarize",
  "download",
  "export",
]);

/** Servers that drive a browser, whatever their tools happen to be called. */
const BROWSER_SERVERS = /playwright|puppeteer|browser|cua/i;

interface ParsedTool {
  /** MCP server segment, or `null` for a built-in tool. */
  server: string | null;
  /** Tool segment, with dots normalised to underscores. */
  action: string;
}

function parseToolName(toolName: string): ParsedTool {
  const trimmed = toolName.trim();
  if (!trimmed.startsWith("mcp__")) return { server: null, action: normalize(trimmed) };
  const rest = trimmed.slice("mcp__".length);
  const separator = rest.indexOf("__");
  if (separator === -1) return { server: null, action: normalize(rest) };
  return { server: rest.slice(0, separator), action: normalize(rest.slice(separator + 2)) };
}

/** Capability ids arrive dotted (`media.play_pause`) and SDK tools underscored — same thing. */
function normalize(action: string): string {
  return action.replace(/\./g, "_");
}

function words(value: string): string[] {
  return value
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[\s_\-.]+/)
    .filter(Boolean);
}

function humanize(action: string): string {
  return words(action).join(" ").toLowerCase();
}

function prettyWord(word: string): string {
  const known = SERVICE_NAMES[word.toLowerCase()];
  if (known) return known;
  if (/[A-Z]/.test(word)) return word;
  return word.charAt(0).toUpperCase() + word.slice(1);
}

/**
 * `claude_ai_Linear` → "Linear", `plugin_slack_slack` → "Slack".
 *
 * Wrapper prefixes and the repeated service name are noise from how the servers are
 * registered, not something a person would ever say out loud.
 */
export function serviceNameFor(server: string): string {
  const stripped = server
    .replace(/^mcp[_-]/i, "")
    .replace(/^claude[_-]ai[_-]/i, "")
    .replace(/^plugin[_-]/i, "");
  const parts = words(stripped);
  const unique = parts.filter(
    (part, index) => parts.findIndex((other) => other.toLowerCase() === part.toLowerCase()) === index,
  );
  return unique.map(prettyWord).join(" ");
}

function filesystemLabel(action: string): string {
  if (/^(write|mkdir|copy|move|append|create)/.test(action)) return "Writing a file";
  if (/^(trash|delete|remove)/.test(action)) return "Deleting a file";
  if (/^(list|search|find|glob)/.test(action)) return "Looking through files";
  return "Reading a file";
}

/** Label from a namespaced capability id, or `null` when the namespace is unknown. */
function namespaceLabel(action: string): string | null {
  const separator = action.indexOf("_");
  if (separator === -1) return null;
  const namespace = action.slice(0, separator).toLowerCase();
  const rest = action.slice(separator + 1).toLowerCase();
  if (namespace === "filesystem" || namespace === "file" || namespace === "files") {
    return filesystemLabel(rest);
  }
  if (namespace === "desktop") {
    const area = rest.split("_")[0] ?? "";
    return DESKTOP_LABELS[area] ?? "Controlling an app";
  }
  return NAMESPACE_LABELS[namespace] ?? null;
}

/**
 * "Checking Linear" for reads, "Working with Slack" for everything else.
 *
 * The service name is dropped off the front of the tool when it repeats it
 * (`slack_send_message` under the Slack server), so the verb is the real verb.
 */
function servicePhrase(action: string, service: string): string {
  const serviceWords = new Set(words(service).map((word) => word.toLowerCase()));
  const actionWords = words(action).map((word) => word.toLowerCase());
  while (actionWords.length > 1 && serviceWords.has(actionWords[0] ?? "")) actionWords.shift();
  const verb = actionWords[0] ?? "";
  return `${READ_VERBS.has(verb) ? "Checking" : "Working with"} ${service}`;
}

/** Whether a tool is bookkeeping the user should never be shown. */
export function isInternalTool(toolName: string): boolean {
  const { action } = parseToolName(toolName);
  return INTERNAL_TOOLS.has(action.toLowerCase()) || INTERNAL_TOOLS.has(toolName.trim().toLowerCase());
}

/**
 * A short human phrase for a tool, or `null` when the tool must be hidden.
 *
 * Accepts both SDK tool names (`mcp__jarvis__media_play_pause`, `Bash`) and dotted
 * capability ids (`media.play_pause`).
 */
export function toolLabel(toolName: string): string | null {
  if (!toolName.trim()) return null;
  if (isInternalTool(toolName)) return null;

  const { server, action } = parseToolName(toolName);
  const lower = action.toLowerCase();

  if (lower.startsWith("browser_") || (server !== null && BROWSER_SERVERS.test(server))) return "Browsing";

  if (server === null || server.toLowerCase() === "jarvis") {
    return BUILTIN_LABELS[lower] ?? namespaceLabel(action) ?? `Working on ${humanize(action)}`;
  }

  const service = serviceNameFor(server);
  if (!service) return `Working on ${humanize(action)}`;
  return servicePhrase(action, service);
}

/** Strips the `→`/`✓`/`✗` marker the activity feed prefixes tool entries with. */
export function toolNameFromActivityText(text: string): string {
  return text.replace(ACTIVITY_MARKER, "").trim();
}

/** The phrase for a feed entry's tool text, or `null` when it should stay hidden. */
export function activityToolLabel(text: string): string | null {
  return toolLabel(toolNameFromActivityText(text));
}
