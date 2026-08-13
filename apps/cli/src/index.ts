#!/usr/bin/env node
import { createLogger } from "@jarvis/shared";
import { printDoctorReport, runDoctorChecks } from "./doctor.js";
import { runChat } from "./chat.js";
import { runStart } from "./start.js";
import { runSetup } from "./setup.js";

const logger = createLogger("cli");

const UNIMPLEMENTED_COMMANDS = new Set([
  "status",
  "stop",
  "tasks",
  "agents",
  "capabilities",
  "integrations",
  "mcp",
  "memory",
  "logs",
  "permissions",
]);

function printHelp(): void {
  console.log(`jarvis <command>

Commands:
  setup       Interactive first-time setup wizard (permissions, auth, voice)
  doctor      Check the local environment for missing dependencies/permissions
  chat        Interactive text conversation with Jarvis (connects to the daemon, auto-starting it if needed)
  start       Run the persistent daemon the dashboard/other clients connect to
  status      Show current Jarvis state                         (Phase 1, not yet implemented)
  tasks       List tasks                                        (Phase 1, not yet implemented)
  task inspect <id>   Inspect a task                             (Phase 1, not yet implemented)
  task cancel <id>    Cancel a task                              (Phase 1, not yet implemented)
  agents      List active agents                                 (Phase 2, not yet implemented)
  capabilities  List available/unavailable capabilities          (Phase 1, not yet implemented)
  integrations  List configured integrations                     (Phase 2, not yet implemented)
  mcp         Show MCP server status                             (Phase 1, not yet implemented)
  memory      Inspect stored memory                              (Phase 2, not yet implemented)
  logs        Show recent logs                                   (Phase 1, not yet implemented)
  permissions Show/edit permission rules                         (Phase 1, not yet implemented)
`);
}

async function main(): Promise<void> {
  const [, , command] = process.argv;

  switch (command) {
    case undefined:
    case "help":
    case "--help":
    case "-h": {
      printHelp();
      return;
    }
    case "setup": {
      await runSetup();
      return;
    }
    case "doctor": {
      const checks = runDoctorChecks();
      const healthy = printDoctorReport(checks, logger);
      process.exitCode = healthy ? 0 : 1;
      return;
    }
    case "chat": {
      await runChat();
      return;
    }
    case "start": {
      await runStart();
      return;
    }
    default: {
      if (UNIMPLEMENTED_COMMANDS.has(command)) {
        logger.warn(`\`jarvis ${command}\` is planned but not yet implemented — see PLAN.md.`);
        process.exitCode = 1;
        return;
      }
      logger.error(`Unknown command: ${command}`);
      printHelp();
      process.exitCode = 1;
    }
  }
}

main().catch((error: unknown) => {
  logger.error("Fatal error", { error: error instanceof Error ? error.message : String(error) });
  process.exitCode = 1;
});
