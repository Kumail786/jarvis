import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { homedir, platform, release } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ANTHROPIC_API_KEY_KEYCHAIN_SERVICE,
  currentPlatform,
  isWindows,
  machineNoun,
  platformLabel,
  readKeychainSecretSync,
  secretStoreName,
  type Logger,
} from "@jarvis/shared";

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
    return execFileSync(cmd, args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    }).trim();
  } catch {
    return undefined;
  }
}

/** `which` on macOS, `where` on Windows — same question, different spelling. */
function onPath(command: string): string | undefined {
  return isWindows() ? tryRun("where", [command])?.split(/\r?\n/)[0] : tryRun("which", [command]);
}

function checkPlatform(): DoctorCheck {
  const supported = currentPlatform() !== "unsupported";
  return {
    id: "platform",
    label: "Operating system",
    status: supported ? "ok" : "missing",
    detail: supported ? `${platformLabel()} (${platform()} ${release()})` : `unsupported platform: ${platform()}`,
    fix: supported ? undefined : "Jarvis supports macOS and Windows.",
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
    fix: ok ? undefined : "Install Node.js >= 22 (e.g. via nvm, fnm, or winget install OpenJS.NodeJS).",
  };
}

function checkGit(): DoctorCheck {
  const out = tryRun("git", ["--version"]);
  return {
    id: "git",
    label: "Git",
    status: out ? "ok" : "missing",
    detail: out ?? "not found on PATH",
    fix: out
      ? undefined
      : isWindows()
        ? "Install Git: winget install Git.Git"
        : "Install Git (e.g. `brew install git` or Xcode Command Line Tools).",
  };
}

function checkClaudeCode(): DoctorCheck {
  const out = tryRun("claude", ["--version"]);
  return {
    id: "claude_code",
    label: "Claude Code CLI",
    // This only proves the binary is on PATH, not that it's logged in — there is no
    // scriptable "claude whoami"; login state lives in the OS credential store. checkAuth()
    // below is what actually determines whether Jarvis can reach a model.
    status: out ? "ok" : "missing",
    detail: out ? `${out} (installed — login state can't be checked from here)` : "not found on PATH",
    fix: out
      ? undefined
      : "Install Claude Code: https://claude.com/claude-code — or run `jarvis setup` to use an Anthropic API key instead.",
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
      detail: `Anthropic API key configured (${secretStoreName()})`,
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

interface AutomationPermission {
  name: string;
  isGranted: boolean;
  isRequired: boolean;
  grantInstructions: string;
}

/**
 * Asks the platform's automation backend what it can and cannot do.
 *
 * Both backends answer the same `permissions` query with the same shape, which is the point
 * of the shared envelope — but they answer very different questions. macOS reports the TCC
 * grants the user has to click through in System Settings; Windows has no such gate and
 * instead reports whether UI Automation responds and whether Jarvis is elevated enough to
 * reach administrator windows.
 */
function readAutomationPermissions(): AutomationPermission[] | undefined {
  const raw = isWindows() ? readWindowsPermissions() : readPeekabooPermissions();
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as { data?: { permissions?: AutomationPermission[] } };
    return parsed.data?.permissions;
  } catch {
    return undefined;
  }
}

function readPeekabooPermissions(): string | undefined {
  // --no-remote: Peekaboo's bridge daemon reports stale/incorrect grant status —
  // see the comment in packages/computer/src/peekaboo-client.ts.
  return tryRun("peekaboo", ["permissions", "--json", "--no-remote"]);
}

/**
 * Locates the automation host that ships inside @jarvis/computer.
 *
 * Resolved from this module rather than the working directory, because `jarvis doctor` is
 * usually run from somewhere else entirely. `apps/cli/dist/doctor.js` reaches the package
 * through the workspace symlink in its own node_modules, which is also how the runtime finds
 * it — so if this lookup fails, the real thing would have failed too.
 */
function resolveHostScript(): string | undefined {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    join(here, "..", "node_modules", "@jarvis", "computer", "scripts", "jarvis-automation.ps1"),
    join(here, "..", "..", "..", "packages", "computer", "scripts", "jarvis-automation.ps1"),
    join(process.cwd(), "packages", "computer", "scripts", "jarvis-automation.ps1"),
  ];
  return candidates.find((candidate) => existsSync(candidate));
}

function readWindowsPermissions(): string | undefined {
  const script = resolveHostScript();
  if (!script) return undefined;
  const payload = Buffer.from(JSON.stringify({ argv: ["permissions"] }), "utf8").toString("base64");
  return tryRun("powershell.exe", [
    "-NoLogo",
    "-NoProfile",
    "-NonInteractive",
    "-ExecutionPolicy",
    "Bypass",
    "-File",
    script,
    "-Payload",
    payload,
  ]);
}

function checkAutomationBackend(): DoctorCheck {
  if (!isWindows()) {
    const out = onPath("peekaboo");
    return {
      id: "automation_backend",
      label: "Peekaboo (macOS automation)",
      status: out ? "ok" : "missing",
      detail: out ?? "not found on PATH",
      fix: out ? undefined : "Install with `brew install steipete/tap/peekaboo`, or run `jarvis setup`.",
    };
  }

  const powershell = onPath("powershell.exe");
  const script = resolveHostScript();
  if (!powershell) {
    return {
      id: "automation_backend",
      label: "Windows automation host",
      status: "missing",
      detail: "powershell.exe not found on PATH",
      fix: "Windows PowerShell ships with Windows; if it is missing, repair Windows with `sfc /scannow`.",
    };
  }
  if (!script) {
    return {
      id: "automation_backend",
      label: "Windows automation host",
      status: "missing",
      detail: "jarvis-automation.ps1 not found",
      fix: "Re-pull the repository — this script ships inside packages/computer.",
    };
  }
  return {
    id: "automation_backend",
    label: "Windows automation host",
    status: "ok",
    detail: `PowerShell + ${script}`,
  };
}

function checkAutomationPermission(
  id: string,
  label: string,
  permissions: AutomationPermission[] | undefined,
  permissionName: string,
): DoctorCheck {
  const permission = permissions?.find((p) => p.name === permissionName);
  if (!permission) {
    return {
      id,
      label,
      status: "warn",
      detail: "Cannot verify — the automation backend isn't available or didn't report this.",
      fix: isWindows()
        ? "Run `jarvis doctor` again once the automation host is working."
        : `System Settings → Privacy & Security → ${permissionName} → enable for your terminal/Jarvis.`,
    };
  }
  return {
    id,
    label,
    // A permission the platform does not require is informational: Windows reports
    // "Input to elevated windows" as ungranted on every normal install, and flagging that
    // as a problem would train the user to ignore the whole report.
    status: permission.isGranted ? "ok" : permission.isRequired ? "warn" : "ok",
    detail: permission.isGranted ? "granted" : permission.isRequired ? "not granted" : "not needed for normal use",
    fix: permission.isGranted ? undefined : permission.grantInstructions || undefined,
  };
}

function checkMicrophoneHint(): DoctorCheck {
  const voiceConfigured = existsSync(join(homedir(), ".jarvis", "voice.json"));
  return {
    id: "microphone_permission",
    label: "Microphone permission",
    status: "warn",
    // Neither backend reports Microphone — it is an OS grant tied to whatever process calls
    // getUserMedia (the dashboard), not something checkable from the CLI. This can only say
    // whether voice is set up, not whether the OS grant itself is present.
    detail: voiceConfigured
      ? "Voice is configured (~/.jarvis/voice.json) — grant Microphone to the dashboard app when prompted."
      : "Voice isn't configured yet (no ~/.jarvis/voice.json) — run the Azure Speech setup to enable it.",
    fix: isWindows()
      ? "Settings → Privacy & security → Microphone → allow desktop apps to access your microphone."
      : "System Settings → Privacy & Security → Microphone → enable for the Jarvis dashboard.",
  };
}

function checkBrowserRuntime(): DoctorCheck {
  // Playwright caches its browsers per platform: ~/Library/Caches on macOS,
  // %LOCALAPPDATA% on Windows.
  const cacheDir = isWindows()
    ? join(process.env["LOCALAPPDATA"] ?? join(homedir(), "AppData", "Local"), "ms-playwright")
    : join(homedir(), "Library", "Caches", "ms-playwright");
  const hasChromium =
    existsSync(cacheDir) && readdirSync(cacheDir).some((name) => name.startsWith("chromium"));
  return {
    id: "browser_runtime",
    label: "Browser automation runtime (Playwright)",
    status: hasChromium ? "ok" : "warn",
    detail: hasChromium ? `chromium installed (${cacheDir})` : `chromium browser not installed (looked in ${cacheDir})`,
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

/**
 * Which model the reasoning loop will actually use, and where that came from.
 *
 * Worth a line of its own because the answer is invisible otherwise: with nothing set,
 * Jarvis passes no model to the Agent SDK and inherits the account default. If that default
 * is Opus, then every step of a screenshot-and-click task is billed at Opus rates, and the
 * first sign of it is a usage limit disappearing.
 */
function checkModel(): DoctorCheck {
  const fromEnv = process.env["JARVIS_MODEL"]?.trim();
  let fromConfig: string | undefined;
  const configPath = join(homedir(), ".jarvis", "config.json");
  if (existsSync(configPath)) {
    try {
      fromConfig = (JSON.parse(readFileSync(configPath, "utf8")) as { model?: string }).model;
    } catch {
      fromConfig = undefined;
    }
  }

  const resolved = fromEnv || fromConfig;
  if (resolved) {
    return {
      id: "model",
      label: "Reasoning model",
      status: "ok",
      detail: `${resolved} (from ${fromEnv ? "JARVIS_MODEL" : configPath})`,
    };
  }
  return {
    id: "model",
    label: "Reasoning model",
    status: "warn",
    detail: "not set — inherits your Claude Code account default",
    fix:
      `Set one in ${configPath} as {"model": "claude-sonnet-5"} (or export JARVIS_MODEL). ` +
      "Worth doing if Jarvis drives the GUI much: the click-by-click loop runs on whatever this resolves to.",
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

/**
 * Whether the OS credential store answers at all.
 *
 * On macOS that is the `security` CLI. On Windows there is no CLI to look for — the store is
 * reached by P/Invoking advapi32 — so this probes it by reading a name that will not exist:
 * an absent credential is a working store, and a thrown error is a broken one.
 */
function checkSecretStore(): DoctorCheck {
  if (!isWindows()) {
    const out = onPath("security");
    return {
      id: "keychain",
      label: "macOS Keychain (`security` CLI)",
      status: out ? "ok" : "missing",
      detail: out ?? "not found on PATH",
      fix: out ? undefined : "The `security` CLI ships with macOS; this is unexpected.",
    };
  }
  try {
    readKeychainSecretSync("jarvis-doctor-probe-does-not-exist");
    return {
      id: "keychain",
      label: "Windows Credential Manager",
      status: "ok",
      detail: "reachable — secrets are stored under Windows Credentials",
    };
  } catch (error) {
    return {
      id: "keychain",
      label: "Windows Credential Manager",
      status: "missing",
      detail: error instanceof Error ? error.message : String(error),
      fix: "Credential Manager ships with Windows; check that the Credential Manager service is running.",
    };
  }
}

export function runDoctorChecks(): DoctorCheck[] {
  const permissions = readAutomationPermissions();
  return [
    checkPlatform(),
    checkNode(),
    checkGit(),
    checkClaudeCode(),
    checkAuth(),
    checkAutomationBackend(),
    checkAutomationPermission(
      "accessibility_permission",
      isWindows() ? "Input control" : "Accessibility permission",
      permissions,
      isWindows() ? "Accessibility" : "Accessibility",
    ),
    checkAutomationPermission(
      "screen_recording_permission",
      isWindows() ? "Screen capture" : "Screen Recording permission",
      permissions,
      "Screen Recording",
    ),
    ...(isWindows()
      ? [checkAutomationPermission("ui_automation", "UI Automation", permissions, "UI Automation")]
      : []),
    checkModel(),
    checkMicrophoneHint(),
    checkBrowserRuntime(),
    checkDatabase(),
    checkMcpConfig(),
    checkSecretStore(),
  ];
}

const STATUS_ICON: Record<CheckStatus, string> = {
  ok: "✔",
  warn: "!",
  missing: "✘",
};

export function printDoctorReport(checks: DoctorCheck[], logger: Logger): boolean {
  logger.info(`Jarvis environment check (${platformLabel()})`);
  for (const check of checks) {
    const icon = STATUS_ICON[check.status];
    console.log(`  ${icon} ${check.label}: ${check.detail}`);
    if (check.fix) {
      console.log(`      → ${check.fix}`);
    }
  }
  // claude_code missing on its own isn't fatal — auth covers whether Jarvis can actually
  // reach a model (Claude Code login OR an Anthropic API key), which is the real requirement.
  // The automation backend is non-blocking for the same reason it always was: Jarvis is
  // still useful as chat, and on macOS Peekaboo is a separate install.
  const NON_BLOCKING = new Set(["automation_backend", "claude_code"]);
  const hasBlocking = checks.some((c) => c.status === "missing" && !NON_BLOCKING.has(c.id));
  return !hasBlocking;
}

/** Exposed for the setup wizard, which words its prompts differently per platform. */
export { machineNoun };
