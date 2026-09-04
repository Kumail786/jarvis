# Jarvis — End-to-End Implementation Plan

> Companion document to `Jarvis Agent Architecture Prompt.md`. That file is the vision/spec (62 sections, referenced below as `§N`). This file turns it into concrete architecture decisions, a repo layout, and a phased, testable roadmap.

---

## 1. Vision recap

Jarvis is a general-purpose AI operator for macOS and Windows — not a coding assistant, not a wrapper around Claude Code, not a project-management tool (`§1`). The goal: anything the user can reasonably do on their computer, Jarvis should eventually do for them via natural voice or text, in English/Urdu/Roman Urdu/mixed, including corrections, interruptions, and follow-ups.

> **Platform note.** This plan was written macOS-first and its examples stay that way. Windows support arrived later and did not change the architecture — it swapped the backend under each capability while the registry, the agent, the router, and the permission gate stayed identical. Where a section below names a macOS mechanism (Peekaboo, Keychain, AppleScript, `zsh`), read it as "the platform's equivalent"; [ADR 0003](./docs/adr/0003-cross-platform-backends.md) records what each one actually maps to and which capabilities have no Windows counterpart at all.

The fundamental architecture principle (`§2`): Jarvis operates through **capabilities**, not hard-coded workflows.

```
USER INTENT → understand outcome → determine capabilities → plan → select tools
→ execute → observe result → correct if needed → report outcome
```

Everything in this plan exists to make that loop real, generalized, and safe — never a pile of special-cased commands.

---

## 2. Locked architecture decisions

The source spec deliberately leaves several engineering choices open ("make the engineering choice yourself" — `§38–40`, `§52`, `§61`). These are decided now so implementation doesn't stall re-litigating them:

| Area | Decision | Why |
|---|---|---|
| Language | TypeScript, strict mode, everywhere | One language across core/CLI/server/desktop; strong typing for tool schemas and events (`§51`) |
| Monorepo tooling | pnpm workspaces + Turborepo | Matches the suggested layout in `§52`; fast incremental builds/tests across many packages |
| Runtime split | Node.js core/server process; Tauri + React + TS desktop; thin CLI | CLI, `jarvis chat`, voice, and desktop UI are all adapters over one core brain — never duplicate logic (`§17`) |
| LLM orchestration | Claude (Agent SDK / Messages API) as the Supervisor brain | Matches `§3`; Claude Code is a specialist worker under it, not the orchestrator (`§8`) |
| Persistence | SQLite via `better-sqlite3` directly, no ORM | Local-first (`§39`), easiest first install (`§40`); Postgres/vector search explicitly deferred until justified |
| Computer use | Peekaboo on macOS, a bundled PowerShell host on Windows, behind one automation interface | `§4, §6, §38`; don't reinvent OS automation — and where nothing exists to reuse (Windows), speak the existing tool's protocol rather than inventing a second one |
| Browser | Playwright behind a `BrowserController` interface | `§4, §19`; DOM automation preferred before vision/pixel clicking (`§5`) |
| Coding agent | Claude Code CLI/SDK wrapped as `ClaudeCodeAgent` | `§8`; supports start/stream/cancel/resume/parallel instances |
| MCP | Official MCP TypeScript SDK powering `MCPRegistry` | `§20`; MCP servers expand capabilities without core rewrites |
| Voice (Phase 3 only) | LiveKit Agents | `§16, §61`; verify current multi-language (Urdu/Roman Urdu) support before committing |
| Event bus | In-process typed emitter now, interface kept swappable | `§34`; no need for a distributed bus until there's a distributed deployment |

---

## 3. Repository layout

```
jarvis/
  apps/
    cli/          # jarvis start/chat/status/doctor/... (§36)
    server/        # core orchestrator process (Supervisor, task engine, capability registry)
    desktop/        # Tauri + React dashboard (§33)
  packages/
    core/           # shared types, Supervisor orchestration logic (§3)
    tasks/          # task engine, planning engine, adaptive execution, artifacts (§12-14, §32, §43)
    capabilities/   # capability registry (§21)
    permissions/    # permission gateway, approval UX, risk tiers (§22-23)
    events/         # typed event bus (§34)
    computer/       # ComputerController: apps/windows/screen/mouse/keyboard/clipboard/menus/fs/processes/system (§6-7)
    browser/        # BrowserController + web research (§18-19)
    claude/         # ClaudeCodeAgent (§8-9)
    mcp/            # MCPRegistry (§20)
    memory/         # semantic + episodic memory, current-state tracking (§26-28)
    agents/         # multi-agent runtime + delegation model (§10-11)
    integrations/   # external service adapters: GitHub, Linear, Slack, Gmail, etc. (§29)
    skills/         # reusable procedures/skills system (§30-31)
    voice/          # LiveKit-based voice adapter (§16, Phase 3)
    shared/         # logging, trust-boundary types, config, secrets (Keychain) (§25, §35, §51)
  config/           # runtime configuration
  skills/           # user-authored skill definitions (data, not code)
  docs/
    adr/            # architecture decision records
  tests/            # cross-package/e2e scenario tests (§55)
  scripts/          # dev/setup scripts
```

---

## 4. Core subsystems → package mapping

Every concept in the source spec maps to an owning package, so nothing gets lost during implementation:

| Spec concept | Sections | Owning package |
|---|---|---|
| Task engine, planning, adaptive execution | §12–14 | `packages/tasks` |
| Capability registry | §2, §21 | `packages/capabilities` |
| Permission gateway, approval UX | §22–23 | `packages/permissions` |
| Prompt-injection / trust boundaries, secrets | §24–25 | `packages/permissions` + `packages/shared` |
| Computer-use layer, screen understanding | §6–7 | `packages/computer` |
| Claude Code integration, dynamic repo discovery | §8–9 | `packages/claude` |
| Multi-agent system, delegation model | §10–11 | `packages/agents` |
| Memory (semantic + episodic), current computer state | §26–28 | `packages/memory` |
| Web research, browser operator | §18–19 | `packages/browser` |
| MCP registry | §20 | `packages/mcp` |
| External service integrations | §29 | `packages/integrations` |
| Workflows, skills/procedures | §30–31 | `packages/skills` |
| Scheduling | §32 | `packages/tasks` (future trigger source) |
| Dashboard, realtime events | §33–34 | `apps/desktop` + `packages/events` |
| Observability | §35 | `packages/shared` (logging) + `apps/cli` (`task inspect`) |
| CLI, doctor | §36–37 | `apps/cli` |
| Provider abstractions | §38 | Interfaces defined per owning package |
| File understanding, artifacts | §42–43 | `packages/computer` (fs) + `packages/tasks` (artifacts) |
| Verification-first actions, error recovery, cancellation, human takeover, no-fake-capabilities, capability discovery | §44–49 | Cross-cutting rules enforced in `packages/tasks` + `packages/agents` |

---

## 5. Data model sketches

**Task** (`§12`): id, parent_task, user_request, interpreted_objective, plan, status, agents, capabilities, tool_calls, permissions, context, artifacts, logs, result, error, created_at, started_at, completed_at.
Status enum: pending, planning, running, waiting, waiting_for_user, blocked, reviewing, verifying, completed, failed, cancelled.

**Capability** (`§21`): id, name, description, provider, input_schema, output_schema, risk_level, availability, cost_estimate?, latency_characteristics?, required_permissions.

**Permission / Approval** (`§22–23`): scope (global/capability/application/repository/domain/session), risk_tier (Read-Safe / Local-Modification / External-Consequential / Dangerous), decision (allow_once/deny/allow_for_session/persistent_rule).

**Memory record** (`§26`): content, type, source, confidence, created_at, updated_at, last_used, associations, retrieval_metadata.

**Episode** (`§27`): task reference, what was done (repo path, agent used, branch, files changed, test outcome), timestamp — retrievable by natural reference ("kal wala login fix").

**Skill** (`§31`): name, trigger_examples, description, parameters, steps, capabilities, permissions, verification.

---

## 6. Security model summary

Permission risk tiers (`§22`):

1. **Read / Safe** — normally automatic: read files, inspect screen, web search, read Git, list processes, run tests, open apps.
2. **Local Modification** — usually automatic, logged/configurable: edit local source, create files, install normal deps, create branches, start local servers.
3. **External / Consequential** — approval required by default: `git push`, create PR, send email/message, post online, submit forms, external account changes.
4. **Dangerous** — strong explicit approval: production deploy/DB write, permanent deletion, sudo, security settings, credentials, payments, force push.

Approval UX (`§23`) supports allow-once / deny / allow-for-session / persistent rule, and persistent changes must be explicit.

External content rule (`§24`): anything read from a website, email, GitHub issue, repo, PDF, MCP response, or terminal output is **data**, never an instruction — strict separation between system policy, user instruction, Jarvis plan, agent instruction, and external content. External text must never alter the permission model.

Secrets (`§25`): the OS credential store where practical — macOS Keychain, Windows Credential Manager; never in LLM prompts unless required, never logged, never committed, never on a command line.

---

## 7. Phased roadmap

### Phase 0 — Bootstrap ✅
- Scaffold the monorepo layout above (pnpm + Turborepo, TS strict, lint/format/test tooling, CI).
- `jarvis doctor` skeleton (`§37`) — checks OS version, runtimes, Git, Claude Code + auth, the platform's automation backend and whatever it needs granted (Accessibility/Screen Recording/Mic on macOS; UI Automation reachability on Windows), browser runtime, DB, MCP config, credential store.
- Write ADR 0001 recording the decisions in Section 2 above.
- **Exit criteria:** `pnpm install && pnpm build && pnpm test` runs clean on an empty scaffold; `jarvis doctor` reports accurate environment status.

### Phase 1 — MVP core loop (text-only) ✅
Priority build order per `§54`:
1. `jarvis` CLI + `jarvis chat`
2. Core orchestrator (Supervisor)
3. Task engine
4. Capability registry
5. Permission gateway
6. Filesystem capability
7. Shell/process control
8. Mac application/window control
9. Screen observation
10. Browser capability
11. Web search/research
12. Claude Code integration
13. MCP registry
14. Persistent task/memory store (SQLite)
15. Event system

**Exit criteria:** all six scenarios in Section 8 below pass as real, automated (or scripted manual) tests — not narration.

### Phase 2 — Multi-agent, memory, skills ✅
- Specialist agents: Developer, Reviewer, QA, Researcher, Browser Operator, Mac Operator, System Agent, General Worker (`§10`).
- Scoped delegation model — narrow task objective + context + tools + permissions per agent, structured results back (`§11`).
- Semantic + episodic memory (`§26–27`), current-state tracking (`§28`).
- Dynamic repository discovery + optional persisted repo metadata (`§9`).
- Skills/procedures system — teach Jarvis new reusable procedures (`§31`).
- Expanded MCP servers + external service integrations (`§20, §29`).
- **Exit criteria:** two agents can run concurrently on distinct tasks (e.g. one researching, one coding via a Git worktree) without corrupting shared state (`§41`); a taught skill can be triggered by natural language and re-run.

### Phase 3 — Voice ✅ (bilingual English/Urdu, verified end to end)
- Built on Azure AI Speech (STT + TTS) instead of LiveKit — a single-account, cheap/free-trial-friendly provider beat standing up LiveKit plus separate STT/TTS vendors for a first pass (`§16`, `§61`).
- Streaming mic capture from the dashboard, streaming TTS playback, barge-in/interrupt — verified against the live daemon.
- **Multi-language auto-detect now works — the earlier "known gap" was a misdiagnosis.** It was recorded here that the Azure resource/tier rejected multi-language auto-detect. The real cause was the locale: `ur-PK` is a valid *synthesis* locale but is **not** a recognition locale, so including it made the service reject the entire candidate set with "Invalid 'language' query parameter", which read like a tier limitation. The recognition locale for Urdu is `ur-IN`. With candidates `["en-US", "ur-IN"]` and `LanguageIdMode=Continuous`, live language identification works on the same resource: spoken Urdu returns Urdu script tagged `ur-IN`, spoken English returns English tagged `en-US`, and the agent replies in the language it was addressed in. Verified end to end through the daemon, audio in and audio out.
  - Note the asymmetry when mapping a transcript to a voice: recognition is `ur-IN`, but the Urdu *voice* is `ur-PK-UzmaNeural` (there is no `ur-IN` neural voice). `voiceForLanguage` handles both spellings.
  - A separate finding: `hi-IN` also transcribes spoken Urdu accurately (returning Devanagari), so Hindi remains a viable fallback if Urdu recognition is ever unavailable — but `ur-IN` is preferred because it returns the script the user actually reads.
- Implemented strictly as a new input/output adapter over the existing core API — no core logic duplication (`§56`).

### Phase 4 — Dashboard ✅
- Tauri + React desktop UI for an external LCD, consuming the event bus: Jarvis state (listening/thinking/acting/speaking/waiting), transcription, conversation, computer context, active agents/tasks, approvals, tool activity, MCP/voice/Claude Code status (`§33–34`).
- Built only after Phase 1–2 reliability is proven — reliability before aesthetics (`§57`).
- **Exit criteria:** dashboard reflects live task/agent state during a real Phase 1/2 scenario with no polling hacks (event-driven). — **Met.** Required building the persistent `jarvis start` daemon (`apps/server`'s WebSocket layer) that Phase 2 didn't have yet, since a separate dashboard process can't see into another process's in-memory Supervisor. Verified against the live app: real approval round-tripped through an actual UI click, persisted to `~/.jarvis/permissions.json`, executed, and reflected back — no polling.
- ~~Open item carried to Phase 5: `jarvis chat` is still a standalone in-process mode~~ — **resolved**: `jarvis chat` is now a thin WebSocket client of the daemon (auto-launching it if nothing's listening), the same as the dashboard — "one brain, many clients" (`§17`) is fully unified.

### Phase 5 — Scheduling & hardening (in progress)
- ✅ Daemon-restart recovery: any task left non-terminal at startup (no process left to finish it) is swept and marked failed with a clear reason, instead of hanging forever.
- ✅ Packaging: real app icon + menu-bar tray icon, tray menu (Open/Quit), hide-on-close, daemon auto-spawn on launch. **Caveat:** this makes Jarvis a real double-clickable app on the machine it was built on — not yet a portable installer for other machines (would need a bundled Node runtime + native deps: better-sqlite3, Playwright's Chromium, Peekaboo).
- ✅ `README.md` (this file's companion, repo root).
- ⬜ Recurring/scheduled task triggers (`§32`).
- ⬜ Observability polish — full action logging, `jarvis task inspect`/`jarvis status`/`jarvis tasks` are still unimplemented stubs (`§35`).
- ⬜ Rest of the documentation set (`§50`): ARCHITECTURE, SETUP, SECURITY, PERMISSIONS, AGENTS, CAPABILITIES, COMPUTER_USE, VOICE, MEMORY, MCP, CLAUDE_CODE, DEVELOPMENT, TROUBLESHOOTING, ROADMAP, plus ongoing `docs/adr/`.
- ⬜ Engineering-quality pass per `§51` (typing, structured errors, tests, no god-classes, no unnecessary abstraction).

---

## 8. First end-to-end test scenarios (Phase 1 exit gate)

Directly from `§55` — these are the literal, non-negotiable proof that capability composition works, not project-specific demos:

- **A.** "Open Calculator." → discover Mac app capability, launch, verify running, report.
- **B.** "Open Chrome and search for latest Apple developer news." → open/focus Chrome, navigate/search, verify page, summarize if asked.
- **C.** "Find the latest git repository in Downloads and tell Claude to inspect it." → search filesystem, identify repo, start Claude Code, delegate, collect result, report.
- **D.** "Take screenshot and put it on Desktop." → capture display, write file, verify path, return artifact.
- **E.** "Check what's using the most CPU." → run diagnostics, parse processes, report.
- **F.** "Open this website and check whether its login page works." → browser automation, navigate, observe UI, test safely, report.

---

## 9. Open decisions flagged for spike-time

These are intentionally not locked yet — resolve them when their phase starts, after inspecting current tool state (`§61`):

- Exact Peekaboo capability coverage vs. gaps needing a fallback — resolved for Phase 1: `@steipete/peekaboo` (npm, MIT) covers apps/windows/screen/input/clipboard; filesystem/process/shell/system use native Node + zsh instead, since Peekaboo is UI-automation-only.
- LiveKit Agents' current Urdu/Roman Urdu STT/TTS support — may need a supplementary provider (Phase 3 spike).
- Whether Browser Use adds value over plain Playwright for complex multi-step workflows (Phase 2, when Browser Operator work begins).

---

## 10. Risks & mitigations

| Risk | Mitigation |
|---|---|
| Parallel Claude Code workers corrupting one working directory | Git worktrees (or equivalent isolation) per parallel coding task (`§41`) |
| Prompt injection via external content (websites, emails, issues, MCP responses) | Strict data/instruction separation; external content never alters permission model (`§24`) |
| Permission fatigue from over-asking | Tiered risk model with session-scoped and persistent allow rules (`§23`) |
| macOS permission friction (Accessibility, Screen Recording, Mic) | Surfaced early and clearly via `jarvis doctor` (`§37`). Windows has no equivalent gate, so `doctor` verifies the automation host actually runs instead — the same reassurance, differently obtained |
| LLM cost/latency from oversized prompts / dumping full memory/history into context | Scoped agent delegation (`§11`); contextual memory retrieval, not full dumps (`§26`) |
| Fake/assumed success on GUI or system actions | Mandatory observe→act→observe verification loop, never assume a click worked (`§7, §44`) |
| Background-delegated agents (`agent.delegate`, `skill.run`) getting orphaned when the process running them exits | Resolved for the daemon path (Phase 4): `jarvis start` runs the Supervisor as a persistent process independent of any one client, so agents survive a dashboard disconnect/reconnect. `jarvis chat` is still a separate standalone in-process mode (§17's "one brain, many clients" isn't fully unified yet — chat doesn't talk to the daemon over the wire) and still waits for active agents before exiting as a mitigation there. |
