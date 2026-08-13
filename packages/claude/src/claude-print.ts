import { execFile } from "node:child_process";

export interface ClaudePrintOptions {
  systemPrompt?: string;
  appendSystemPrompt?: string;
  model?: string;
  /** JSON Schema — when set, Claude is forced to return matching structured output. */
  jsonSchema?: object;
  allowedTools?: string[];
  cwd?: string;
  maxBudgetUsd?: number;
  /** Resume a prior `claude -p` session so multi-turn context is kept server-side. */
  resumeSessionId?: string;
}

export interface ClaudePrintResult {
  text: string;
  structuredOutput?: unknown;
  sessionId: string;
  costUsd: number;
  isError: boolean;
}

/**
 * Headless one-shot call to the Claude Code CLI (`claude -p`). This is how the
 * Supervisor does its own reasoning (intent understanding, planning, tool
 * selection) without a separate ANTHROPIC_API_KEY — it reuses the CLI's existing
 * login (PLAN.md ADR 0001: "reuse Claude Code CLI login" for now).
 *
 * Critical: this must never let Claude take real actions of its own. `claude -p`
 * on this machine otherwise inherits its full native tool set (Bash, Read, Write,
 * ...) and whatever MCP servers are configured on the user's Claude Code account
 * (Slack, Gmail, ...) — completely bypassing our CapabilityRegistry and
 * PermissionGateway (PLAN.md §22: "no capability may bypass this"). So unless a
 * caller explicitly opts out, every call here is locked to producing only the
 * structured decision — zero tools, zero MCP servers.
 */
export function runClaudePrint(prompt: string, options: ClaudePrintOptions = {}): Promise<ClaudePrintResult> {
  const args = ["-p", prompt, "--output-format", "json"];
  if (options.systemPrompt) args.push("--system-prompt", options.systemPrompt);
  if (options.appendSystemPrompt) args.push("--append-system-prompt", options.appendSystemPrompt);
  if (options.model) args.push("--model", options.model);
  if (options.jsonSchema) args.push("--json-schema", JSON.stringify(options.jsonSchema));
  if (options.allowedTools?.length) {
    args.push("--allowedTools", options.allowedTools.join(","));
  } else {
    // No tools requested — lock the subprocess down to pure reasoning/text output.
    args.push("--tools", "", "--strict-mcp-config");
  }
  if (options.maxBudgetUsd) args.push("--max-budget-usd", String(options.maxBudgetUsd));
  if (options.resumeSessionId) args.push("--resume", options.resumeSessionId);

  return new Promise((resolve, reject) => {
    execFile(
      "claude",
      args,
      { cwd: options.cwd, maxBuffer: 20 * 1024 * 1024 },
      (execError, stdout, stderr) => {
        if (!stdout) {
          reject(execError ?? new Error(stderr || "claude produced no output"));
          return;
        }
        try {
          const parsed = JSON.parse(stdout) as {
            result?: string;
            structured_output?: unknown;
            session_id: string;
            total_cost_usd: number;
            is_error: boolean;
          };
          resolve({
            text: parsed.result ?? "",
            structuredOutput: parsed.structured_output,
            sessionId: parsed.session_id,
            costUsd: parsed.total_cost_usd,
            isError: parsed.is_error,
          });
        } catch (parseError) {
          reject(execError ?? parseError);
        }
      },
    );
  });
}
