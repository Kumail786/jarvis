# ADR 0001: Locked architecture decisions for Jarvis

- Status: Accepted
- Date: 2026-08-12

## Context

`Jarvis Agent Architecture Prompt.md` (the product/architecture spec) deliberately leaves several
engineering choices open — database, monorepo layout, specific dependencies (`§38–40`, `§52`,
`§61`) — with the instruction to "make the engineering choice yourself." `PLAN.md` records the
resulting decisions; this ADR is the durable record of *why*, so they aren't re-litigated per
phase.

## Decisions

| Area | Decision | Rationale |
|---|---|---|
| Language | TypeScript, strict mode, everywhere | One language across core/CLI/server/desktop; strong typing for tool schemas and typed events (`§51`) |
| Monorepo tooling | pnpm workspaces + Turborepo | Matches `§52`'s suggested layout; fast incremental builds/tests across many packages |
| Runtime split | Node.js core/server process; Tauri + React + TS desktop; thin CLI | CLI, `jarvis chat`, voice, and desktop UI must all be adapters over one core brain — never duplicated logic (`§17`) |
| LLM orchestration | Claude (Agent SDK / Messages API) as the Supervisor brain | `§3`; Claude Code is a specialist worker under the Supervisor, not the orchestrator itself (`§8`) |
| Persistence | SQLite via `better-sqlite3` directly, no ORM | Local-first (`§39`), easiest first install (`§40`); tasks are read/written as whole JSON objects (not queried field-by-field), so an ORM/relational schema would be unwarranted complexity — resolved during Phase 1 implementation (`packages/tasks`) |
| Computer use | Peekaboo (or best current equivalent) behind a `ComputerController` interface | `§4, §6, §38`; don't reinvent macOS automation; interface keeps the implementation swappable |
| Browser | Playwright behind a `BrowserController` interface | `§4, §19`; DOM automation preferred before vision/pixel clicking (`§5`) |
| Coding agent | Claude Code CLI/SDK wrapped as `ClaudeCodeAgent` | `§8`; must support start/stream/cancel/resume/parallel instances |
| MCP | Official MCP TypeScript SDK powering `MCPRegistry` | `§20`; MCP servers should expand capabilities without core rewrites |
| Voice | LiveKit Agents, deferred to Phase 3 | `§16, §61`; verify current multi-language (Urdu/Roman Urdu) support before committing implementation effort |
| Event bus | In-process typed emitter now, interface kept swappable | `§34`; no need for a distributed bus until there's a distributed deployment |

## Consequences

- Every package under `packages/` gets its own `package.json`/`tsconfig.json` and compiles
  independently via `tsc -b`, orchestrated by Turborepo (`turbo run build`).
- Provider-specific code (Peekaboo, Playwright, Claude Code, LiveKit) stays behind the interfaces
  named in `PLAN.md` §2/§4, so a future swap (e.g. a different macOS automation tool) touches one
  package, not the whole system.
- Tasks persist as a JSON blob per row with indexed `status`/`created_at`/`parent_task_id`
  columns for querying — see `packages/tasks/src/store.ts`.
