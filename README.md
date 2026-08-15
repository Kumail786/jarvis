# Jarvis

A general-purpose AI operator for macOS — not a coding assistant, not a project-management
bot. Jarvis controls your Mac the way you would: it opens and drives real apps, browses the
web, edits code via Claude Code, and delegates to specialist sub-agents, all through a single
capability-based execution loop (observe → plan → act → verify → report) instead of
hard-coded per-task workflows.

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
`.app` still runs its daemon from inside the folder it was built in — see "Install the app"
below — so it's a real local install, not yet a portable download-and-drag installer.

## Requirements

- macOS 15+ (Jarvis is Mac-only by design — it drives the OS directly)
- Xcode Command Line Tools (`xcode-select --install`) — needed to compile a couple of native
  modules during `pnpm install`. Already present on any Mac that's used Terminal/Git before;
  if `pnpm install` fails with a compiler error, this is almost certainly why
- [Homebrew](https://brew.sh), Node.js >= 22, and pnpm (`packageManager` pinned in
  `package.json`) — needed to build Jarvis; you don't need to already know these tools, the
  setup wizard below walks you through what's missing
- Rust + the Tauri CLI — only needed to build the installable `.app`; not required for the
  CLI/daemon alone
- **Either** [Claude Code](https://claude.com/claude-code) installed and logged in (Jarvis
  reuses your existing session, no separate key needed) **or** an Anthropic API key — `jarvis
  setup` asks which you have and stores a key in Keychain if you go that route
- [Peekaboo](https://github.com/steipete/peekaboo) on `PATH` — the macOS automation layer
  window/app control, screenshots, and input are built on; `jarvis setup` offers to
  `brew install steipete/tap/peekaboo` for you
- Accessibility + Screen Recording permission for whatever runs Jarvis (System Settings →
  Privacy & Security) — `jarvis setup` opens the right pane and waits for you to grant them
- Voice is optional and off by default. Turning it on requires your own [Azure Speech](https://azure.microsoft.com/en-us/products/ai-services/ai-speech)
  key — `jarvis setup` will ask if you want to configure it, or skip it entirely and use
  Jarvis as text-only chat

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
pnpm install:mac
```

Builds the Tauri desktop app and copies it to `/Applications/Jarvis.app`. Open it from Finder,
Applications, or Spotlight — it lives in the menu bar (tray icon), auto-starts the daemon on
launch, and hides rather than quits when you close its window.

**The one real constraint:** don't move or delete the folder you cloned Jarvis into after
running this. The installed app still finds its daemon inside that checkout — there's no
bundled Node runtime, since vendoring one alongside native modules like `better-sqlite3` and
Playwright's Chromium trades one honest, documented constraint for a much more fragile
install. Re-run `pnpm install:mac` after pulling updates to refresh the installed copy.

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
  actuators/     tier-1 macOS actions: AppleScript, Shortcuts, URL schemes, media control
  computer/      macOS automation (Peekaboo-backed): apps, windows, input, screenshots
  browser/       Playwright-backed browser control (isolated profile, not your real Chrome)
  claude/        Claude Code delegation for long-running coding work
  agents/        the Brain (Agent SDK session), fast-path router, permission policy
  memory/        semantic + episodic memory (SQLite + FTS5)
  skills/        teachable, reusable procedures (data the agent reads and follows)
  voice/         Azure Speech STT/TTS providers
  shared/        logging, common types
```

### How a request is handled

Capabilities are arranged as a ladder, and the agent is told to take the fastest rung that
works. "Play something" should be one scripted call, not a screenshot-and-click loop —
a GUI agent step costs seconds, an AppleScript call costs milliseconds.

1. **Fast path** (`packages/agents/router.ts`) — direct imperatives like "pause", "volume up",
   "play X" dispatch straight to a capability in ~200ms with no model round-trip. A miss is
   free; it falls through to the agent.
2. **Tier-1 actuators** — AppleScript, Shortcuts, URL schemes. Sub-second.
3. **APIs and MCP** — Linear, Slack, GitHub, calendar, whatever the agent is connected to.
4. **Browser** — Playwright, for sites with no API.
5. **GUI automation** — screenshots, clicking, typing. Last resort.

## Security model

Every tool call — a Jarvis capability, one of the agent's built-in tools, or anything from a
connected MCP server — passes through a single permission callback
(`packages/agents/policy.ts`). `read_safe` and `local_modification` run automatically;
`external_consequential` and `dangerous` ask, and `dangerous` never persists a standing
"always allow".

Two things are classified per call rather than per tool, because the tool name alone doesn't
tell you the risk:

- **`Bash`** is judged by its command against a read-only allowlist. Shell composition
  (`;`, `&&`, `|`, backticks, `$(...)`) is rejected before the command head is matched, so
  `ls` is automatic but `ls; rm -rf ~` is not.
- **`claude.run_task`** is `dangerous` when it asks for `bypassPermissions`, since that mode
  gives the spawned Claude Code its full tool set and every MCP server on your account —
  the one call that could otherwise escape this file.

The daemon socket requires a shared secret, generated on first start at
`~/.jarvis/daemon-token` (mode 0600) and bound to loopback. This matters more than it looks:
WebSockets are not subject to the same-origin policy, so an unauthenticated localhost port is
reachable from any web page you happen to visit.

Secrets (e.g. the Azure Speech key) are read from the macOS Keychain at call time only and are
never logged.

**Known residual risk, accepted deliberately:** launching apps (`mac.app.launch`) and GUI
input (`mac.input.type`, `mac.input.click`) are auto-approved so the assistant can act without
constant interruption. A prompt-injected agent could therefore drive the UI without asking.
The mitigation in place is capability partitioning — the `researcher` subagent that reads
untrusted web content has read-only tools and cannot execute, write, or message anyone.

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
