import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { homedir, platform, release } from "node:os";
import { join } from "node:path";
import { ANTHROPIC_API_KEY_KEYCHAIN_SERVICE, readKeychainSecretSync, type Logger } from "@jarvis/shared";

export type CheckStatus = "ok" | "warn" | "missing";

export interface DoctorCheck {
  id: string;
  label: string;
  status: CheckStatus;
  detail: string;
  fix?: string | undefined;
}

function tryRun(cmd: string, args: string[]): string | undefined {
  try {
    return execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return undefined;
  }
}

function checkMacOS(): DoctorCheck {
  const isMac = platform() === "darwin";
  return {
    id: "macos",
    label: "macOS",
    status: isMac ? "ok" : "missing",
    detail: isMac ? `darwin ${release()}` : `unsupported platform: ${platform()}`,
    fix: isMac ? undefined : "Jarvis targets macOS; other platforms are not supported.",
  };
}

function checkNode(): DoctorCheck {
  const version = process.version;
  const major = Number(version.slice(1).split(".")[0]);
  const ok = major >= 22;
  return {
    id: "node",
    label: "Node.js",
    status: ok ? "ok" : "warn",
    detail: version,
    fix: ok ? undefined : "Install Node.js >= 22 (e.g. via nvm or fnm).",
  };
}

function checkGit(): DoctorCheck {
  const out = tryRun("git", ["--version"]);
  return {
    id: "git",
    label: "Git",
    status: out ? "ok" : "missing",
    detail: out ?? "not found on PATH",
    fix: out ? undefined : "Install Git (e.g. `brew install git` or Xcode Command Line Tools).",
  };
}

function checkClaudeCode(): DoctorCheck {
  const out = tryRun("claude", ["--version"]);
  return {
    id: "claude_code",
    label: "Claude Code CLI",
    status: out ? "ok" : "missing",
    // This only proves the binary is on PATH, not that it's logged in — macOS has no
    // scriptable "claude whoami"; login state lives in Keychain. checkAuth() below is
    // what actually determines whether Jarvis can reach a model.
    detail: out ? `${out} (installed — login state can't be checked from here)` : "not found on PATH",
    fix: out ? undefined : "Install Claude Code: https://claude.com/claude-code — or run `jarvis setup` to use an Anthropic API key instead.",
  };
}

function checkAuth(): DoctorCheck {
  const claudeCodeInstalled = Boolean(tryRun("claude", ["--version"]));
  const apiKey = readKeychainSecretSync(ANTHROPIC_API_KEY_KEYCHAIN_SERVICE);

  if (apiKey) {
    return {
      id: "auth",
      label: "Jarvis auth",
      status: "ok",
      detail: "Anthropic API key configured (Keychain)",
    };
  }
  if (claudeCodeInstalled) {
    return {
      id: "auth",
      label: "Jarvis auth",
      status: "warn",
      detail: "Claude Code is installed — Jarvis will use it if it's logged in.",
      fix: "If chat doesn't work, run `claude` once to log in, or run `jarvis setup` to use an API key instead.",
    };
  }
  return {
    id: "auth",
    label: "Jarvis auth",
    status: "missing",
    detail: "No Claude Code installation and no Anthropic API key configured.",
    fix: "Run `jarvis setup` to configure Claude Code login or an Anthropic API key.",
  };
}

function checkPeekaboo(): DoctorCheck {
  const out = tryRun("which", ["peekaboo"]);
  return {
    id: "peekaboo",
    label: "Peekaboo (macOS automation)",
    status: out ? "ok" : "missing",
    detail: out ?? "not found on PATH",
    fix: out ? undefined : "Install with `brew install steipete/tap/peekaboo`, or run `jarvis setup`.",
  };
}

interface PeekabooPermission {
  name: string;
  isGranted: boolean;
  isRequired: boolean;
  grantInstructions: string;
}

function readPeekabooPermissions(): PeekabooPermission[] | undefined {
  // --no-remote: Peekaboo's bridge daemon reports stale/incorrect grant status —
  // see the comment in packages/computer/src/peekaboo-client.ts.
  const out = tryRun("peekaboo", ["permissions", "--json", "--no-remote"]);
  if (!out) return undefined;
  try {
    const parsed = JSON.parse(out) as { data?: { permissions?: PeekabooPermission[] } };
    return parsed.data?.permissions;
  } catch {
    return undefined;
  }
}

function checkTccPermission(
  id: string,
  label: string,
  permissions: PeekabooPermission[] | undefined,
  permissionName: string,
): DoctorCheck {
  const permission = permissions?.find((p) => p.name === permissionName);
  if (!permission) {
    return {
      id,
      label,
      status: "warn",
      detail: "Cannot verify — Peekaboo isn't installed or didn't report this permission.",
      fix: `System Settings → Privacy & Security → ${permissionName} → enable for your terminal/Jarvis.`,
    };
  }
  return {
    id,
    label,
    status: permission.isGranted ? "ok" : "warn",
    detail: permission.isGranted ? "granted" : "not granted",
    fix: permission.isGranted ? undefined : permission.grantInstructions,
  };
}

function checkMicrophoneHint(): DoctorCheck {
  const voiceConfigured = existsSync(join(homedir(), ".jarvis", "voice.json"));
  return {
    id: "microphone_permission",
    label: "Microphone permission",
    status: "warn",
    // Peekaboo (the only permission source this check has) doesn't report Microphone —
    // it's an OS grant tied to whatever process calls getUserMedia (the dashboard), not
    // something checkable from the CLI. This can only say whether voice is set up, not
    // whether the OS grant itself is present.
    detail: voiceConfigured
      ? "Voice is configured (~/.jarvis/voice.json) — grant Microphone to the dashboard app when prompted."
      : "Voice isn't configured yet (no ~/.jarvis/voice.json) — run the Azure Speech setup to enable it.",
    fix: "System Settings → Privacy & Security → Microphone → enable for the Jarvis dashboard.",
  };
}

function checkBrowserRuntime(): DoctorCheck {
  const cacheDir = join(homedir(), "Library", "Caches", "ms-playwright");
  const hasChromium = existsSync(cacheDir) && readdirSync(cacheDir).some((name) => name.startsWith("chromium"));
  return {
    id: "browser_runtime",
    label: "Browser automation runtime (Playwright)",
    status: hasChromium ? "ok" : "warn",
    detail: hasChromium ? "chromium installed" : "chromium browser not installed",
    fix: hasChromium ? undefined : "Run `pnpm exec playwright install chromium` in the repo.",
  };
}

function checkDatabase(): DoctorCheck {
  return {
    id: "database",
    label: "Local database (SQLite via better-sqlite3)",
    status: "ok",
    detail: "packages/tasks persists to ~/.jarvis/jarvis.db",
  };
}

function checkMcpConfig(): DoctorCheck {
  const configPath = join(homedir(), ".jarvis", "mcp.json");
  const exists = existsSync(configPath);
  return {
    id: "mcp_config",
    label: "MCP configuration",
    status: "warn",
    detail: exists
      ? `configured at ${configPath}`
      : `no MCP servers configured yet (${configPath} not found — this is fine, Jarvis runs with zero MCP servers)`,
    fix: exists ? undefined : "Add servers to ~/.jarvis/mcp.json to expand Jarvis's capabilities (PLAN.md §20).",
  };
}

function checkKeychain(): DoctorCheck {
  const out = tryRun("which", ["security"]);
  return {
    id: "keychain",
    label: "macOS Keychain (`security` CLI)",
    status: out ? "ok" : "missing",
    detail: out ?? "not found on PATH",
    fix: out ? undefined : "The `security` CLI ships with macOS; this is unexpected.",
  };
}

export function runDoctorChecks(): DoctorCheck[] {
  const peekabooPermissions = readPeekabooPermissions();
  return [
    checkMacOS(),
    checkNode(),
    checkGit(),
    checkClaudeCode(),
    checkAuth(),
    checkPeekaboo(),
    checkTccPermission("accessibility_permission", "Accessibility permission", peekabooPermissions, "Accessibility"),
    checkTccPermission(
      "screen_recording_permission",
      "Screen Recording permission",
      peekabooPermissions,
      "Screen Recording",
    ),
    checkMicrophoneHint(),
    checkBrowserRuntime(),
    checkDatabase(),
    checkMcpConfig(),
    checkKeychain(),
  ];
}

const STATUS_ICON: Record<CheckStatus, string> = {
  ok: "✔",
  warn: "!",
  missing: "✘",
};

export function printDoctorReport(checks: DoctorCheck[], logger: Logger): boolean {
  logger.info("Jarvis environment check");
  for (const check of checks) {
    const icon = STATUS_ICON[check.status];
    console.log(`  ${icon} ${check.label}: ${check.detail}`);
    if (check.fix) {
      console.log(`      → ${check.fix}`);
    }
  }
  // claude_code missing on its own isn't fatal — auth covers whether Jarvis can actually
  // reach a model (Claude Code login OR an Anthropic API key), which is the real requirement.
  const NON_BLOCKING = new Set(["peekaboo", "claude_code"]);
  const hasBlocking = checks.some((c) => c.status === "missing" && !NON_BLOCKING.has(c.id));
  return !hasBlocking;
}
