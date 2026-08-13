# ADR 0002: The Claude Agent SDK is the brain; capabilities become its tools

- Status: Accepted
- Date: 2026-08-13
- Supersedes parts of [ADR 0001](./0001-architecture-decisions.md) (Supervisor/Worker orchestration)

## Context

ADR 0001 chose to build the orchestration loop ourselves: a `Supervisor` that asked
Claude for one JSON decision at a time, and a `Worker` that ran the same loop for scoped
sub-tasks. Both drove the Claude Code CLI in headless mode, one subprocess per reasoning
step.

Running it against real work surfaced three problems that were structural rather than
tunable:

1. **No conversation.** `Supervisor.handleMessage` created its session id as a local, so
   every user turn began a brand-new Claude session. "Work on that one" had nothing to
   refer to. For a voice assistant, where follow-ups are the normal case, this is fatal.
2. **No streaming.** `runClaudePrint` used `execFile` with `--output-format json`, so a
   reply could not be spoken until the whole thing had been generated, and every
   reasoning step paid process-spawn latency.
3. **Policy had a bypass.** The `PermissionGateway` guarded the loop we controlled. The
   `claude.run_task` capability spawned a full-tools Claude Code with the user's MCP
   servers attached — the code comment in `claude-print.ts` identified this risk exactly,
   and the capability was still registered at a tier that auto-approved it.

The loop was also, in effect, an agent harness re-implemented on top of an agent harness,
and it lost on the open-ended tasks it was most needed for — the iteration budgets in
`supervisor.ts` and `worker.ts` were raised twice after real runs ran out of steps.

## Decision

Use the **Claude Agent SDK** (`@anthropic-ai/claude-agent-sdk`) as the reasoning loop, and
keep the capability layer as its tool surface.

- `packages/agents` exposes a `Brain` that holds one long-lived SDK session per
  conversation, fed by a live prompt stream rather than re-spawned per turn.
- The `CapabilityRegistry` is handed to the SDK as an **in-process MCP server**
  (`createSdkMcpServer`), so capability definitions — typed schemas, handlers, risk
  tiers — survive unchanged while the loop around them is deleted.
- Permission enforcement moves to the SDK's `canUseTool` callback. The harness routes
  *every* tool call through it, including its own built-ins and any MCP server's tools,
  so there is no longer a path around policy.
- `Supervisor`, `Worker`, `AgentRuntime`, the role presets, and `PermissionGateway` are
  removed. Subagents are now SDK agent definitions; the `researcher` agent is restricted
  to read-only tools so untrusted web content is never read by an agent that can execute.
- MCP servers are no longer connected by `packages/mcp` during bootstrap — the SDK owns
  those connections, and doing it in both places spawned every server twice.

## Consequences

- Conversation survives across turns; replies stream sentence-by-sentence into TTS.
- Risk classification is now **per call**, not per tool: `Bash` is classified by
  inspecting the command against a read-only allowlist (rejecting shell composition
  first), and `claude.run_task` is `dangerous` when it requests `bypassPermissions`.
- A `matchFastPath` router sits in front of the agent so direct imperatives ("pause",
  "volume up") dispatch straight to a capability in ~200ms instead of paying a model
  round-trip. A miss is free — it falls through to the agent.
- The daemon socket now requires a shared secret (ADR note: WebSockets are not subject
  to the same-origin policy, so an unauthenticated localhost port is reachable from any
  web page the user visits).
- Risk tiers declared on capabilities are now load-bearing for auto-approval. Several
  inherited tiers are optimistic — `mac.app.launch` is `read_safe`, and GUI input
  (`mac.input.type`/`click`) is `local_modification` and therefore silent. These are
  retained deliberately for an assistant intended to act without friction; the residual
  risk is that a prompt-injected agent can drive the UI without asking.
