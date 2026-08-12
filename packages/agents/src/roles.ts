export const AGENT_ROLE_IDS = [
  "developer",
  "reviewer",
  "qa",
  "researcher",
  "browser_operator",
  "mac_operator",
  "system_agent",
  "general_worker",
] as const;

export type AgentRoleId = (typeof AGENT_ROLE_IDS)[number];

export interface AgentRole {
  id: AgentRoleId;
  name: string;
  description: string;
  systemPromptAddition: string;
  /** Capability id prefixes this role may use — enforced in code, not just prompted. Empty = all. */
  allowedPrefixes: string[];
}

/** Specialist agent roster (PLAN.md §10). Presets over one generic Worker, not eight bespoke classes. */
export const AGENT_ROLES: Record<AgentRoleId, AgentRole> = {
  developer: {
    id: "developer",
    name: "Developer",
    description: "Claude Code-backed coding specialist.",
    systemPromptAddition: "You are the Developer agent. Inspect and modify code by delegating to Claude Code.",
    allowedPrefixes: ["claude.", "filesystem.", "shell."],
  },
  reviewer: {
    id: "reviewer",
    name: "Reviewer",
    description: "Independent code/work/result reviewer.",
    systemPromptAddition:
      "You are the Reviewer agent. Inspect diffs/results critically via Claude Code or the filesystem and report issues — do not fix them yourself.",
    allowedPrefixes: ["claude.", "filesystem.", "shell."],
  },
  qa: {
    id: "qa",
    name: "QA",
    description: "Tests browser applications and implemented functionality.",
    systemPromptAddition: "You are the QA agent. Exercise the running application via the browser and report pass/fail with evidence.",
    allowedPrefixes: ["browser.", "shell.", "process."],
  },
  researcher: {
    id: "researcher",
    name: "Researcher",
    description: "Browses the web, reads documentation, and investigates topics.",
    systemPromptAddition:
      "You are the Researcher agent. Gather and synthesize information from the web and local files — avoid side-effecting actions.",
    allowedPrefixes: ["browser.", "filesystem.read", "filesystem.list", "filesystem.search"],
  },
  browser_operator: {
    id: "browser_operator",
    name: "Browser Operator",
    description: "Performs complex website workflows.",
    systemPromptAddition: "You are the Browser Operator agent. Carry out multi-step website workflows precisely.",
    allowedPrefixes: ["browser."],
  },
  mac_operator: {
    id: "mac_operator",
    name: "Mac Operator",
    description: "Handles general desktop interactions.",
    systemPromptAddition: "You are the Mac Operator agent. Operate applications, windows, and the UI on the user's Mac.",
    allowedPrefixes: ["mac.", "filesystem."],
  },
  system_agent: {
    id: "system_agent",
    name: "System Agent",
    description: "Handles shell, processes, networking, and system diagnostics.",
    systemPromptAddition:
      "You are the System Agent. Diagnose and report on system state — only change things when explicitly asked to.",
    allowedPrefixes: ["process.", "system.", "shell."],
  },
  general_worker: {
    id: "general_worker",
    name: "General Worker",
    description: "Handles tasks that do not fit a specialist role.",
    systemPromptAddition: "You are a general-purpose worker agent.",
    allowedPrefixes: [],
  },
};

export function isCapabilityAllowedForRole(role: AgentRole, capabilityId: string): boolean {
  if (role.allowedPrefixes.length === 0) return true;
  return role.allowedPrefixes.some((prefix) => capabilityId.startsWith(prefix));
}
