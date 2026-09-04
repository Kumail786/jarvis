import { homedir } from "node:os";
import { join } from "node:path";
import { createLogger } from "@jarvis/shared";
import { CapabilityRegistry } from "@jarvis/capabilities";
import { PermissionRuleStore, type ApprovalPrompter } from "@jarvis/permissions";
import { TaskManager, TaskStore } from "@jarvis/tasks";
import { EventBus } from "@jarvis/events";
import { createActuatorCapabilities } from "@jarvis/actuators";
import { createComputerCapabilities } from "@jarvis/computer";
import { BrowserController, createBrowserCapabilities } from "@jarvis/browser";
import { ClaudeCodeAgent, createClaudeCapabilities } from "@jarvis/claude";
import { MemoryStore, createMemoryCapabilities } from "@jarvis/memory";
import { Brain } from "@jarvis/agents";
import { SkillRegistry, createSkillCapabilities } from "@jarvis/skills";
import { resolveModel, resolveSessionMaxAgeHours } from "./config.js";

export interface CreateJarvisOptions {
  /** How Jarvis asks the human for approval on consequential/dangerous actions. */
  prompter: ApprovalPrompter;
  /** Local-first state directory. Defaults to ~/.jarvis. */
  dataDir?: string;
  /** Model used for the agent's reasoning. */
  model?: string;
  /** Working directory the agent operates from — defaults to the user's home. */
  cwd?: string;
}

export interface Jarvis {
  brain: Brain;
  events: EventBus;
  tasks: TaskManager;
  registry: CapabilityRegistry;
  browser: BrowserController;
  memory: MemoryStore;
  skills: SkillRegistry;
  shutdown(): Promise<void>;
}

/**
 * Wires the Jarvis runtime.
 *
 * The capability registry is still the inventory of what Jarvis can do, but nothing
 * here plans or executes any more — that moved to the Claude Agent SDK, which receives
 * these capabilities as an in-process MCP server. MCP servers themselves are no longer
 * connected here either: the agent harness owns those connections, and doing it in both
 * places would spawn every server twice.
 */
export async function createJarvis(options: CreateJarvisOptions): Promise<Jarvis> {
  const dataDir = options.dataDir ?? join(homedir(), ".jarvis");
  const logger = createLogger("jarvis");
  const events = new EventBus();
  const registry = new CapabilityRegistry();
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

  // Tier-1 first: these are the sub-second paths (scripted apps, Shortcuts, URL
  // schemes) that keep "play this" from becoming a screenshot-and-click loop.
  registry.registerAll(createActuatorCapabilities());
  registry.registerAll(createComputerCapabilities());

  const browser = new BrowserController();
  registry.registerAll(createBrowserCapabilities(browser));

  const claudeAgent = new ClaudeCodeAgent();
  registry.registerAll(createClaudeCapabilities(claudeAgent));

  registry.registerAll(createMemoryCapabilities(memory));

  const skills = new SkillRegistry(join(dataDir, "skills"));
  registry.registerAll(createSkillCapabilities(skills));

  // An explicit option wins, then JARVIS_MODEL, then ~/.jarvis/config.json. Undefined means
  // the Agent SDK picks, which is the account default — worth knowing, because if that
  // default is Opus then every screenshot-and-click step of a GUI task is billed at Opus
  // rates. The resolved value is logged so "which model is this running on?" is answerable
  // from the daemon's own output rather than by reading source.
  const model = resolveModel(dataDir, options.model, logger);
  logger.info(`Reasoning model: ${model ?? "account default (no override set)"}`);

  const brain = new Brain({
    registry,
    tasks,
    events,
    logger,
    prompter: options.prompter,
    // "Always allow" answers persist here, so a prompt answered once stays answered
    // across restarts instead of reappearing on the next call.
    rules: new PermissionRuleStore(join(dataDir, "permissions.json")),
    dataDir,
    ...(model ? { model } : {}),
    sessionMaxAgeHours: resolveSessionMaxAgeHours(dataDir, logger),
    cwd: options.cwd ?? homedir(),
  });

  return {
    brain,
    events,
    tasks,
    registry,
    browser,
    memory,
    skills,
    async shutdown() {
      await brain.stop();
      await browser.close();
      store.close();
      memory.close();
    },
  };
}
