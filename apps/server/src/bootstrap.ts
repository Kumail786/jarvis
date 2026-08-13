import { homedir } from "node:os";
import { join } from "node:path";
import { createLogger } from "@jarvis/shared";
import { CapabilityRegistry } from "@jarvis/capabilities";
import { PermissionGateway, type ApprovalPrompter } from "@jarvis/permissions";
import { TaskManager, TaskStore } from "@jarvis/tasks";
import { EventBus } from "@jarvis/events";
import { createComputerCapabilities } from "@jarvis/computer";
import { BrowserController, createBrowserCapabilities } from "@jarvis/browser";
import { ClaudeCodeAgent, createClaudeCapabilities } from "@jarvis/claude";
import { MCPRegistry } from "@jarvis/mcp";
import { MemoryStore, createMemoryCapabilities } from "@jarvis/memory";
import { AgentRuntime, Supervisor, Worker, createAgentCapabilities } from "@jarvis/agents";
import { SkillRegistry, createSkillCapabilities } from "@jarvis/skills";

export interface CreateJarvisOptions {
  /** How Jarvis asks the human for approval on consequential/dangerous actions. */
  prompter: ApprovalPrompter;
  /** Local-first state directory (PLAN.md §39). Defaults to ~/.jarvis. */
  dataDir?: string;
  mcpConfigPath?: string;
  /** Model used for the Supervisor's own reasoning loop. */
  model?: string;
}

export interface Jarvis {
  supervisor: Supervisor;
  events: EventBus;
  tasks: TaskManager;
  registry: CapabilityRegistry;
  mcp: MCPRegistry;
  browser: BrowserController;
  memory: MemoryStore;
  agentRuntime: AgentRuntime;
  skills: SkillRegistry;
  shutdown(): Promise<void>;
}

/**
 * Bootstraps the Jarvis Supervisor and every capability provider through Phase 2
 * (PLAN.md §54, §10-11, §26-27, §30-31). The exact same brain this returns is meant
 * to serve the CLI, voice, and desktop UI alike (§17) — none of them get their own
 * copy of this wiring.
 */
export async function createJarvis(options: CreateJarvisOptions): Promise<Jarvis> {
  const dataDir = options.dataDir ?? join(homedir(), ".jarvis");
  const logger = createLogger("jarvis");
  const events = new EventBus();
  const registry = new CapabilityRegistry();
  const permissions = new PermissionGateway(options.prompter, join(dataDir, "permissions.json"));
  const store = new TaskStore(join(dataDir, "jarvis.db"));
  const tasks = new TaskManager(store, events);
  const memory = new MemoryStore(join(dataDir, "memory.db"));

  const orphanedTasks = tasks.recoverOrphanedTasks(
    "Interrupted by a Jarvis restart — no process was left running to continue this task.",
  );
  if (orphanedTasks.length > 0) {
    logger.warn(`Marked ${orphanedTasks.length} orphaned task(s) as failed after restart.`, {
      taskIds: orphanedTasks.map((task) => task.id),
    });
  }

  registry.registerAll(createComputerCapabilities());

  const browser = new BrowserController();
  registry.registerAll(createBrowserCapabilities(browser));

  const claudeAgent = new ClaudeCodeAgent();
  registry.registerAll(createClaudeCapabilities(claudeAgent));

  const mcp = new MCPRegistry(events);
  await mcp.connectAll(options.mcpConfigPath ?? join(dataDir, "mcp.json"));
  registry.registerAll(mcp.getCapabilities());

  registry.registerAll(createMemoryCapabilities(memory));

  // Agents and skills both need the registry fully populated first, since a
  // delegated worker/skill run reasons over whatever's registered at spawn time.
  const worker = new Worker({ registry, permissions, tasks, events, logger, ...(options.model ? { model: options.model } : {}) });
  const agentRuntime = new AgentRuntime(worker, tasks, events);
  registry.registerAll(createAgentCapabilities(agentRuntime));

  const skills = new SkillRegistry(join(dataDir, "skills"));
  registry.registerAll(createSkillCapabilities(skills, agentRuntime));

  const supervisor = new Supervisor({
    registry,
    permissions,
    tasks,
    events,
    logger,
    memory,
    ...(options.model ? { model: options.model } : {}),
  });

  return {
    supervisor,
    events,
    tasks,
    registry,
    mcp,
    browser,
    memory,
    agentRuntime,
    skills,
    async shutdown() {
      await browser.close();
      await mcp.disconnectAll();
      store.close();
      memory.close();
    },
  };
}
