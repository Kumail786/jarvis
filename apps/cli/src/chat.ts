import { createInterface } from "node:readline/promises";
import { createJarvis } from "@jarvis/server";
import type { ApprovalPrompter } from "@jarvis/permissions";
import type { ApprovalDecision, ApprovalRequest } from "@jarvis/core";
import { createLogger } from "@jarvis/shared";

function createReadlinePrompter(rl: ReturnType<typeof createInterface>): ApprovalPrompter {
  return {
    async requestApproval(request: ApprovalRequest): Promise<ApprovalDecision> {
      console.log(`\n⚠ Approval needed [${request.riskLevel}]: ${request.summary}`);
      const answer = (
        await rl.question("Allow? [y]es-once / [n]o / [s]ession / [p]ersistent (default: n): ")
      )
        .trim()
        .toLowerCase();
      if (answer.startsWith("y")) return "allow_once";
      if (answer.startsWith("s")) return "allow_for_session";
      if (answer.startsWith("p")) return "persistent_allow";
      return "deny";
    },
  };
}

/** `jarvis chat` — the same Supervisor brain the CLI, voice, and desktop UI all share (PLAN.md §17). */
export async function runChat(): Promise<void> {
  const logger = createLogger("chat");
  const rl = createInterface({ input: process.stdin, output: process.stdout });

  console.log("Starting Jarvis…");
  const jarvis = await createJarvis({ prompter: createReadlinePrompter(rl) });
  console.log(`Jarvis is ready with ${jarvis.registry.list().length} capabilities. Type a message, or "exit" to quit.\n`);

  let running = true;
  while (running) {
    let line: string;
    try {
      line = (await rl.question("> ")).trim();
    } catch {
      // stdin closed (piped input ran out, or Ctrl+D) — exit gracefully rather than crash.
      break;
    }
    if (!line) continue;
    if (line === "exit" || line === "quit") {
      running = false;
      continue;
    }
    try {
      const response = await jarvis.supervisor.handleMessage(line);
      console.log(`\nJarvis: ${response}\n`);
    } catch (error) {
      logger.error("Chat turn failed", { error: error instanceof Error ? error.message : String(error) });
    }
  }

  rl.close();

  const activeAgents = jarvis.agentRuntime.listActive();
  if (activeAgents.length > 0) {
    console.log(
      `Waiting for ${activeAgents.length} background agent(s) to finish before exiting (this process is their only runtime — see PLAN.md known limitations)…`,
    );
    await Promise.all(activeAgents.map((task) => jarvis.agentRuntime.wait(task.id)));
  }

  console.log("Shutting down…");
  await jarvis.shutdown();
}
