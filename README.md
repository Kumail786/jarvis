# Jarvis

A general-purpose AI operator for macOS and Windows — not a coding assistant, not a
project-management bot. Jarvis controls your computer the way you would: it opens and drives
real apps, browses the web, edits code via Claude Code, and delegates to specialist
sub-agents, all through a single capability-based execution loop (observe → plan → act →
verify → report) instead of hard-coded per-task workflows.

The full architecture and phase-by-phase build plan live in [`PLAN.md`](./PLAN.md) — this
README is the practical "how do I run it" companion.

## Status

Phases 0–4 are built and verified against real usage (not just written). Phase 5
(hardening/docs/scheduling) is in progress. See [`PLAN.md` §7](./PLAN.md#7-phased-roadmap)
for the authoritative phase breakdown.

The reasoning loop was rewritten on top of the [Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk)
— see [ADR 0002](./docs/adr/0002-agent-sdk-as-the-brain.md). Jarvis no longer runs its own
plan/act loop; it hands its capabilities to the SDK as an in-process MCP server and lets the
agent harness drive. That fixed three things the hand-rolled loop couldn't do: conversations
now survive across turns, replies stream sentence-by-sentence into speech, and every tool
call — built-in, MCP, or Jarvis capability — passes through one permission callback with no
path around it.

Voice is bilingual English/Urdu with live language identification, verified audio-in to
audio-out, and entirely optional (see Requirements). Remaining known gap: the installed
app still runs its daemon from inside the folder it was built in — see "Install the app"
below — so it's a real local install, not yet a portable download-and-drag installer.

Windows is supported alongside macOS. Jarvis keeps one capability surface and swaps the
backend underneath it, so the agent, the fast-path router, and the permission gate are
identical on both. What differs is what each OS can genuinely do; that is recorded per
capability in [ADR 0003](./docs/adr/0003-cross-platform-backends.md) and summarised under
[Platform differences](#platform-differences) below.

## Requirements

Both platforms:

- Node.js >= 22 and pnpm (`packageManager` pinned in `package.json`). You don't need to
  already know these tools — the setup wizard below walks you through what's missing
- **Either** [Claude Code](https://claude.com/claude-code) installed and logged in (Jarvis
  reuses your existing session, no separate key needed) **or** an Anthropic API key — `jarvis
  setup` asks which you have and stores a key in your OS credential store if you go that route
- Rust + the Tauri CLI — only needed to build the installable desktop app; not required for
  the CLI/daemon alone
- Voice is optional and off by default. Turning it on requires your own [Azure Speech](https://azure.microsoft.com/en-us/products/ai-services/ai-speech)
  key — `jarvis setup` will ask if you want to configure it, or skip it entirely and use
  Jarvis as text-only chat

No C++ toolchain is needed on either platform — every native dependency ships prebuilt
binaries. If `pnpm install` fails with a `node-gyp` error, something has re-added
`better-sqlite3` to `onlyBuiltDependencies` in the root `package.json`; see
[ADR 0003](./docs/adr/0003-cross-platform-backends.md).

**macOS** additionally needs:

- macOS 15+
- [Homebrew](https://brew.sh), for installing Peekaboo
- [Peekaboo](https://github.com/steipete/peekaboo) on `PATH` — the macOS automation layer
  window/app control, screenshots, and input are built on; `jarvis setup` offers to
  `brew install steipete/tap/peekaboo` for you
- Accessibility + Screen Recording permission for whatever runs Jarvis (System Settings →
  Privacy & Security) — `jarvis setup` opens the right pane and waits for you to grant them

**Windows** additionally needs:

- Windows 10 1703+ or Windows 11
- Nothing else to install. The automation backend is a PowerShell host that ships in this
  repo and runs on the Windows PowerShell already on your machine, so there is no equivalent
  of Peekaboo to install — and because Windows doesn't gate synthetic input or screen capture
  per app, there is no equivalent of the Accessibility/Screen Recording grants either.
  `jarvis setup` verifies the host actually runs instead, which is the assurance that matters
- [WebView2](https://developer.microsoft.com/microsoft-edge/webview2/), but only to build the
  desktop app — preinstalled on Windows 11, otherwise
  `winget install Microsoft.EdgeWebView2Runtime`. The install script warns you if it's missing
- One real limit: Jarvis cannot control windows running as administrator. Windows blocks
  input from a lower-integrity process, so a UAC prompt or an elevated app is out of reach
  unless you run Jarvis elevated too — and leaving it unelevated is the safer default

## Getting started

```bash
git clone <this repo>
cd jarvis
pnpm install
pnpm build
node apps/cli/dist/index.js setup      # one-time interactive setup wizard
```

`jarvis setup` walks through everything in Requirements above — install Peekaboo, grant
permissions, configure auth (Claude Code or an API key), optionally configure voice, and
optionally tell Jarvis what to call you — and is safe to re-run any time. Prefer to do it by
hand instead? `node apps/cli/dist/index.js doctor` reports the same checks without changing
anything, with a fix hint for whatever's missing.

### Install the app

```bash
pnpm install:mac        # macOS   → /Applications/Jarvis.app
pnpm install:windows    # Windows → %LOCALAPPDATA%\Programs\Jarvis, plus a Start-menu shortcut
```

Builds the Tauri desktop app and installs it. Open it from Finder/Applications/Spotlight on
macOS or the Start menu on Windows — it lives in the menu bar (macOS) or notification area
(Windows), auto-starts the daemon on launch, and hides rather than quits when you close its
window.

**The one real constraint:** don't move or delete the folder you cloned Jarvis into after
running this. The installed app still finds its daemon inside that checkout — there's no
bundled Node runtime, since vendoring one alongside native modules like `better-sqlite3` and
Playwright's Chromium trades one honest, documented constraint for a much more fragile
install. Re-run the install script after pulling updates to refresh the installed copy.

### Talk to it without the app

```bash
node apps/cli/dist/index.js chat
```

This connects to the persistent Jarvis daemon, auto-launching it (`jarvis start`) if nothing's
listening on `ws://localhost:4317` yet. The daemon is the single shared brain — the CLI, the
installed app, and voice all talk to the same running instance, so nothing gets duplicated or
lost switching between them.

### Run the daemon directly

```bash
node apps/cli/dist/index.js start
```

Useful if you want the daemon running persistently in its own terminal/service rather than
auto-launched by a client.

## Repository layout

```
apps/
  cli/       jarvis <command> — setup, doctor, chat, start, and (Phase 5, in progress) status/tasks/etc.
  server/    createJarvis() bootstrap + the WebSocket daemon every client connects to
  desktop/   Tauri + React dashboard

packages/
  core/          shared types (Task, Capability, RiskLevel, ...)
  events/        typed EventBus + the JarvisEventMap event catalog
  capabilities/  CapabilityRegistry — how Jarvis discovers/validates/executes everything
  permissions/   ApprovalPrompter interface + persistent allow rules
  tasks/         task lifecycle, SQLite persistence, restart/orphan recovery
  actuators/     tier-1 actions: AppleScript/Shortcuts (macOS), SMTC/Task Scheduler (Windows)
  computer/      GUI automation: Peekaboo (macOS) or the bundled PowerShell host (Windows)
                 └ scripts/jarvis-automation.ps1 — the Windows backend
  browser/       Playwright-backed browser control (isolated profile, not your real Chrome)
  claude/        Claude Code delegation for long-running coding work
  agents/        the Brain (Agent SDK session), fast-path router, permission policy
  memory/        semantic + episodic memory (SQLite + FTS5)
  skills/        teachable, reusable procedures (data the agent reads and follows)
  voice/         Azure Speech STT/TTS providers
  shared/        logging, platform detection, OS credential store, PowerShell runner
```

Platform-specific code lives in `*-darwin.ts` / `*-win32.ts` files behind a dispatcher of the
same name, so `media.ts` exports one `playPause` regardless of which backend runs.

### How a request is handled

Capabilities are arranged as a ladder, and the agent is told to take the fastest rung that
works. "Play something" should be one scripted call, not a screenshot-and-click loop —
a GUI agent step costs seconds, an AppleScript call costs milliseconds.

1. **Fast path** (`packages/agents/router.ts`) — direct imperatives like "pause", "volume up",
   "play X" dispatch straight to a capability in ~200ms with no model round-trip. A miss is
   free; it falls through to the agent.
2. **Tier-1 actuators** — AppleScript, Shortcuts and URL schemes on macOS; the system media
   session, Core Audio and URL schemes on Windows. Sub-second.
3. **APIs and MCP** — Linear, Slack, GitHub, calendar, whatever the agent is connected to.
4. **Browser** — Playwright, for sites with no API.
5. **GUI automation** — screenshots, clicking, typing. Last resort.

## Platform differences

The capability *surface* is shared; what backs each rung is not. The registry only advertises
what this machine can actually do, so the agent is never offered a capability that would fail.

| | macOS | Windows |
| --- | --- | --- |
| Media transport & now-playing | Apple Music / Spotify via AppleScript | any player, via the system media session |
| System & per-app volume | AppleScript | Core Audio / the Volume Mixer |
| Launch app by name | `open -a` | Start-menu index → shortcuts → PATH |
| User automations | Shortcuts.app | *no counterpart — not registered* |
| Notes | Notes.app | Markdown files in `Documents\Jarvis Notes` |
| Reminders | Reminders.app | Task Scheduler entry that pops an alert |
| GUI control | Peekaboo (+ cua-driver, in background) | bundled PowerShell host (Win32 + UI Automation) |
| Secrets | Keychain | Credential Manager |
| Shell (`shell.execute`) | `zsh -lc` | `powershell.exe -Command` |
| Deleting to an undo bin | `~/.Trash` | Recycle Bin |

Two differences are worth knowing about before you use it:

- **Windows media control is broader.** Because it goes through the OS media session rather
  than per-app scripting, "what's playing?" and "skip" work with any player — Spotify, a
  YouTube tab, VLC — not a hardcoded list of two.
- **The Windows GUI tier is not invisible.** macOS can drive a window in the background via
  cua-driver without moving your cursor. The Windows host uses the real cursor and focus, so
  the agent is told to announce what it's doing, be quick, and hand control back. Clicking by
  element name reaches the control directly and does avoid the pointer where the app supports
  it, which is why the agent prefers it.

## Security model

Every tool call — a Jarvis capability, one of the agent's built-in tools, or anything from a
connected MCP server — passes through a single permission callback
(`packages/agents/policy.ts`). `read_safe` and `local_modification` run automatically;
`external_consequential` and `dangerous` ask, and `dangerous` never persists a standing
"always allow".

Two things are classified per call rather than per tool, because the tool name alone doesn't
tell you the risk:

- **`Bash`** is judged by its command text, against a denylist of destructive,
  privilege-escalating, and credential-reaching patterns — POSIX and PowerShell alike, since
  either shell can turn up on either OS. A denylist is knowingly incomplete; it's the
  deliberate trade for not training the user to approve reflexively (see the reasoning in
  `packages/agents/src/policy.ts`).
- **`claude.run_task`** is `dangerous` when it asks for `bypassPermissions`, since that mode
  gives the spawned Claude Code its full tool set and every MCP server on your account —
  the one call that could otherwise escape this file.

The daemon socket requires a shared secret, generated on first start at
`~/.jarvis/daemon-token` and bound to loopback. This matters more than it looks: WebSockets
are not subject to the same-origin policy, so an unauthenticated localhost port is reachable
from any web page you happen to visit. The file is mode 0600 on macOS; on Windows it gets a
real single-user ACL via `icacls`, because Node maps POSIX file modes onto the read-only
attribute there and `0600` would otherwise mean nothing.

Secrets (e.g. the Azure Speech key) are read from the OS credential store — Keychain on macOS,
Credential Manager on Windows — at call time only, are never written to a file Jarvis owns,
never passed on a command line, and never logged. (The command-line part is not pedantry on
Windows: `Get-CimInstance Win32_Process` exposes every process's arguments to any local user,
so the Credential Manager helper takes secrets on stdin.)

**Known residual risk, accepted deliberately:** launching apps (`desktop.app.launch`) and GUI
input (`desktop.input.type`, `desktop.input.click`) are auto-approved so the assistant can act
without constant interruption. A prompt-injected agent could therefore drive the UI without
asking. The mitigation in place is capability partitioning — the `researcher` subagent that
reads untrusted web content has read-only tools and cannot execute, write, or message anyone.

## Contributing / development

```bash
pnpm build       # turbo run build across every package/app
pnpm test        # turbo run test
pnpm lint        # turbo run lint
pnpm typecheck   # turbo run typecheck
```

Architecture decisions are recorded in [`docs/adr/`](./docs/adr/) as they're made, not
retrofitted after the fact.

## License

[MIT](./LICENSE)
