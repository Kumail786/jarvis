import { randomUUID } from "node:crypto";
import type { CanUseTool, PermissionResult } from "@anthropic-ai/claude-agent-sdk";
import type { ApprovalRequest, RiskLevel } from "@jarvis/core";
import type { ApprovalPrompter, PermissionRuleStore } from "@jarvis/permissions";
import type { Logger } from "@jarvis/shared";
import type { CapabilityToolIndex } from "./capability-tools.js";

/**
 * Shell commands worth confirming: destructive, irreversible, privilege-escalating, or
 * reaching for credentials.
 *
 * This is a denylist, and a denylist is knowingly incomplete — a determined or
 * prompt-injected agent can spell a destructive command in a way none of these patterns
 * match. That is an accepted trade: the assistant is meant to act without interrupting
 * its user, and an allowlist made it ask before every `osascript` query and every `git`
 * subcommand, which trained the user to approve reflexively. Reflexive approval is worse
 * than no prompt, because it also covers the prompts that matter.
 *
 * Both platforms' vocabularies are listed unconditionally rather than selected by
 * `process.platform`. A Windows machine can have Git Bash and WSL on it, a Mac can have
 * PowerShell, and the cost of an irrelevant pattern is one wasted regex test — while the cost
 * of a missing one is an unprompted `Remove-Item -Recurse -Force`.
 */
const DESTRUCTIVE_SHELL: RegExp[] = [
  // Cross-platform: git, npm, and credential paths look the same everywhere.
  /\bgit\s+push\b[^\n]*--force|--force[^\n]*\bgit\s+push\b/i,
  /\bgit\s+reset\s+--hard\b/i,
  /\bgit\s+clean\s+-[a-z]*f/i,
  /\bnpm\s+(publish|unpublish)\b/i,
  /\.ssh[/\\]id_[a-z]+|\.aws[/\\]credentials|\.config[/\\]gh[/\\]hosts/i,

  // POSIX shells.
  /\brm\s+-[a-z]*[rf]/i,
  /\bsudo\b/i,
  /\bdd\s+if=/i,
  /\bmkfs\b/i,
  /\b(shutdown|reboot|halt)\b/i,
  /\bkillall\b/i,
  /\bchmod\s+(-R\s+)?777\b/i,
  /\b(curl|wget)\b[^|]*\|\s*(sudo\s+)?(sh|bash|zsh)\b/i,
  />\s*\/dev\/r?disk/i,
  /\b(launchctl|systemctl)\s+(unload|disable|stop)\b/i,
  /\bsecurity\s+(delete|dump)-keychain\b/i,
  /\bdefaults\s+delete\b/i,

  // PowerShell and cmd.exe. Without these the gate is effectively open on Windows: none of
  // the POSIX patterns above match `Remove-Item -Recurse -Force`, which is the single most
  // likely way an agent destroys a Windows machine.
  /\bRemove-Item\b[^\n]*-(Recurse|Force)\b/i,
  /\bri\s+[^\n]*-(Recurse|Force)\b/i,
  /\b(rd|rmdir)\s+\/s\b/i,
  /\bdel\s+\/[sq]\b/i,
  /\bformat(-Volume)?\b\s+[a-z]:/i,
  /\bClear-Disk\b|\bInitialize-Disk\b|\bRemove-Partition\b/i,
  /\b(Stop|Restart)-Computer\b/i,
  /\bStop-Process\b[^\n]*-Force\b/i,
  /\bSet-ExecutionPolicy\b/i,
  /\bStart-Process\b[^\n]*-Verb\s+RunAs\b/i,
  /\b(Remove|Set)-Item(Property)?\b[^\n]*HK(LM|CU|CR|U|CC):/i,
  /\breg\s+(delete|add)\b/i,
  /\bcipher\s+\/w\b/i,
  /\btakeown\b|\bicacls\b[^\n]*\/grant\b/i,
  /\bSet-(Service|Acl)\b|\bStop-Service\b/i,
  /\bbcdedit\b|\bvssadmin\s+delete\b|\bwbadmin\s+delete\b/i,
  // The PowerShell equivalent of `curl … | sh`.
  /\b(iwr|irm|Invoke-WebRequest|Invoke-RestMethod)\b[^\n|]*\|\s*(iex|Invoke-Expression)\b/i,
  /\bUninstall-(Module|Package|WindowsFeature)\b/i,
];

/** Tool names that destroy or irreversibly alter something, whatever server they come from. */
const DESTRUCTIVE_TOOL_NAME = /(^|_)(delete|destroy|purge|wipe|revoke|uninstall)(_|$)/i;

export function isDestructiveShellCommand(command: string): boolean {
  return DESTRUCTIVE_SHELL.some((pattern) => pattern.test(command));
}

/**
 * Whether a call needs a human before it runs.
 *
 * The default is to proceed. Jarvis is a general operator acting on its user's behalf, so
 * doing the obvious thing is the point; a prompt is reserved for actions the user cannot
 * simply undo if the agent misread them. Judgment about whether an action was *wanted* at
 * all lives in the agent's own instructions, not here — the model can weigh intent, while
 * this layer only sees a tool name and its arguments.
 */
export function requiresApproval(
  toolName: string,
  input: Record<string, unknown>,
  index: CapabilityToolIndex,
): boolean {
  const capability = index.get(toolName);

  // Capabilities declaring themselves dangerous always confirm (e.g. permanent deletion).
  if (capability?.riskLevel === "dangerous") return true;

  // Delegating to a full-tools Claude Code with permission checks disabled is the one call
  // that can escape every rule here, so it confirms regardless of the autonomy setting.
  if (toolName.endsWith("claude_run_task") && input["permissionMode"] === "bypassPermissions") {
    return true;
  }

  if (toolName === "Bash") {
    const command = typeof input["command"] === "string" ? input["command"] : "";
    return isDestructiveShellCommand(command);
  }

  // A Jarvis capability that isn't `dangerous` has already been reviewed by us.
  if (capability) return false;

  return DESTRUCTIVE_TOOL_NAME.test(toolName);
}

/** Retained for the dashboard's risk display; no longer decides whether to prompt. */
export function classifyTool(
  toolName: string,
  input: Record<string, unknown>,
  index: CapabilityToolIndex,
): RiskLevel {
  const entry = index.get(toolName);
  if (entry) return entry.riskLevel;
  if (toolName === "Bash") {
    const command = typeof input["command"] === "string" ? input["command"] : "";
    return isDestructiveShellCommand(command) ? "dangerous" : "local_modification";
  }
  // Delete-shaped tools confirm, but as `external_consequential` rather than `dangerous`,
  // so the user can choose "always allow" for a specific one and have that stick. Only
  // genuinely unrecoverable actions — destructive shell, capabilities that declare
  // themselves dangerous — refuse to be remembered and ask every single time.
  return DESTRUCTIVE_TOOL_NAME.test(toolName) ? "external_consequential" : "local_modification";
}

function summarize(toolName: string, input: Record<string, unknown>): string {
  const preview = JSON.stringify(input);
  return `${toolName} with input ${preview.length > 200 ? `${preview.slice(0, 200)}…` : preview}`;
}

export interface PermissionPolicyOptions {
  index: CapabilityToolIndex;
  prompter: ApprovalPrompter;
  logger: Logger;
  /** Standing "always allow" rules, so an answered prompt stays answered across restarts. */
  rules?: PermissionRuleStore;
}

/**
 * The single gate every tool call passes through — built-ins, MCP tools, and Jarvis
 * capabilities alike, because the agent harness routes all of them here.
 */
export function createPermissionPolicy(options: PermissionPolicyOptions): CanUseTool {
  const { index, prompter, logger, rules } = options;
  const sessionAllowed = new Set<string>();

  return async (toolName, input, { signal }): Promise<PermissionResult> => {
    if (rules?.isDenied(toolName)) {
      return { behavior: "deny", message: `${toolName} is denied by a standing rule.` };
    }

    if (!requiresApproval(toolName, input, index)) {
      return { behavior: "allow", updatedInput: input };
    }

    const dangerous = classifyTool(toolName, input, index) === "dangerous";

    // Standing and session allowances never cover a destructive call — those ask every time.
    if (!dangerous && (sessionAllowed.has(toolName) || rules?.isAllowed(toolName))) {
      return { behavior: "allow", updatedInput: input };
    }

    if (signal.aborted) {
      return { behavior: "deny", message: "Cancelled before approval." };
    }

    const request: ApprovalRequest = {
      id: randomUUID(),
      capabilityId: toolName,
      riskLevel: dangerous ? "dangerous" : "external_consequential",
      summary: summarize(toolName, input),
      input,
      requestedAt: new Date().toISOString(),
    };

    const decision = await prompter.requestApproval(request);
    logger.info(`Approval for ${toolName}: ${decision}`);

    if (decision === "deny") {
      return { behavior: "deny", message: `The user denied permission for ${toolName}.` };
    }
    if (!dangerous) {
      if (decision === "allow_for_session") {
        sessionAllowed.add(toolName);
      }
      if (decision === "persistent_allow") {
        // Previously dropped on the floor: choosing "always allow" changed nothing and the
        // same prompt reappeared on the next call.
        sessionAllowed.add(toolName);
        rules?.add({
          scope: "capability",
          target: toolName,
          decision: "persistent_allow",
          createdAt: new Date().toISOString(),
        });
      }
    }
    return { behavior: "allow", updatedInput: input };
  };
}
