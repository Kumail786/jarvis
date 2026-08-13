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
for the authoritative, up-to-date phase breakdown, including known gaps (voice is
single-language; the packaged `.app` runs on the machine it was built on, not yet a portable
installer for other machines).

## Requirements

- macOS (Jarvis is Mac-only by design — it drives the OS directly)
- Node.js >= 22
- pnpm (`packageManager` pinned in `package.json`)
- [Claude Code](https://claude.com/claude-code) installed and logged in — Jarvis reuses your
  existing Claude Code CLI session as its reasoning engine, no separate API key needed
- [Peekaboo](https://github.com/steipete/peekaboo) on `PATH` — the macOS automation layer
  (window/app control, screenshots, input) capabilities are built on
- Accessibility + Screen Recording permission granted to whatever terminal/app invokes Jarvis
  (System Settings → Privacy & Security) — `jarvis doctor` checks this for you
- Rust + the Tauri CLI, only if you want to build/run the desktop dashboard app

## Getting started

```bash
pnpm install
pnpm build
node apps/cli/dist/index.js doctor
```

`jarvis doctor` reports on every environment dependency above (macOS version, Node, Git,
Claude Code, Peekaboo, Accessibility/Screen Recording permissions, browser runtime, local DB,
MCP config, Keychain) with a fix hint for anything missing.

### Talk to it

```bash
node apps/cli/dist/index.js chat
```

This connects to the persistent Jarvis daemon, auto-launching it (`jarvis start`) if nothing's
listening on `ws://localhost:4317` yet. The daemon is the single shared brain — the CLI, the
dashboard, and voice all talk to the same running instance, so nothing gets duplicated or lost
switching between them.

### Run the daemon directly

```bash
node apps/cli/dist/index.js start
```

Useful if you want the daemon running persistently in its own terminal/service rather than
auto-launched by a client.

### Run the dashboard

```bash
cd apps/desktop
pnpm tauri:dev     # development
pnpm tauri:build   # produces a real, double-clickable .app (see the packaging caveat above)
```

The dashboard is a Tauri + React app that connects to the same daemon over WebSocket: live
task/agent state, tool-call history, approvals, and (if voice is configured) mic input and
spoken responses. It lives in the menu bar (tray icon) and auto-starts the daemon on launch if
one isn't already running.

## Repository layout

```
apps/
  cli/       jarvis <command> — doctor, chat, start, and (Phase 5, in progress) status/tasks/etc.
  server/    createJarvis() bootstrap + the WebSocket daemon every client connects to
  desktop/   Tauri + React dashboard

packages/
  core/          shared types (Task, Capability, RiskLevel, ...)
  events/        typed EventBus + the JarvisEventMap event catalog
  capabilities/  CapabilityRegistry — how Jarvis discovers/validates/executes everything
  permissions/   PermissionGateway — the 4-tier risk/approval system
  tasks/         task lifecycle, SQLite persistence, restart/orphan recovery
  computer/      macOS automation (Peekaboo-backed): apps, windows, input, screenshots
  browser/       Playwright-backed browser control (isolated profile, not your real Chrome)
  claude/        Claude Code CLI integration — both the locked-down reasoning calls and the
                 full-tools delegate-a-task capability
  mcp/           MCP server registry/connections
  agents/        Supervisor (the brain) + Worker (scoped specialist loop) + AgentRuntime
  memory/        semantic + episodic memory (SQLite + FTS5)
  skills/        teachable, reusable procedures
  integrations/  external service capabilities
  voice/         Azure Speech STT/TTS providers
  shared/        logging, common types
```

## Security model

Every capability call is evaluated by the `PermissionGateway` against a risk tier before it
runs — `read_safe` and `local_modification` auto-allow, `external_consequential` and
`dangerous` require your explicit approval (and `dangerous` never persists a standing "always
allow" rule — it asks fresh every time). Secrets (e.g. the Azure Speech key) are read from the
macOS Keychain at call time only and are never logged. See
[`PLAN.md` §6](./PLAN.md#6-security-model-summary) for the full model.

## Contributing / development

```bash
pnpm build       # turbo run build across every package/app
pnpm test        # turbo run test
pnpm lint        # turbo run lint
pnpm typecheck   # turbo run typecheck
```

Architecture decisions are recorded in [`docs/adr/`](./docs/adr/) as they're made, not
retrofitted after the fact.
