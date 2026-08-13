import { createInterface } from "node:readline/promises";
import type WebSocket from "ws";
import type { ApprovalDecision, ApprovalRequest } from "@jarvis/core";
import { createLogger } from "@jarvis/shared";
import { connectToDaemon } from "./daemon-client.js";

interface WireMessage {
  kind: string;
  event?: string;
  payload?: unknown;
}

async function promptApproval(
  rl: ReturnType<typeof createInterface>,
  request: ApprovalRequest,
): Promise<ApprovalDecision> {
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
}

/**
 * `jarvis chat` — a thin client of the persistent daemon (PLAN.md §17): the same
 * Supervisor brain every client (dashboard, voice, this CLI) shares, connected over the
 * same WebSocket protocol as apps/desktop, never a separate in-process Supervisor. The
 * daemon auto-starts if nothing is listening yet, and outlives this process on exit —
 * background agents are its lifecycle to own, not this CLI's (see task tracking around
 * daemon restart/orphan recovery).
 */
export async function runChat(): Promise<void> {
  const logger = createLogger("chat");
  const rl = createInterface({ input: process.stdin, output: process.stdout });

  console.log("Connecting to Jarvis…");
  let ws: WebSocket;
  try {
    ws = await connectToDaemon();
  } catch (error) {
    logger.error("Could not connect to the Jarvis daemon", {
      error: error instanceof Error ? error.message : String(error),
    });
    rl.close();
    process.exitCode = 1;
    return;
  }
  console.log('Connected. Type a message, or "exit" to quit.\n');

  let pendingResponse: ((text: string) => void) | undefined;

  ws.on("message", (raw: Buffer) => {
    let message: WireMessage;
    try {
      message = JSON.parse(raw.toString()) as WireMessage;
    } catch {
      return;
    }
    if (message.kind !== "event") return;

    if (message.event === "jarvis.response") {
      const text = (message.payload as { text?: string } | undefined)?.text ?? "(no response)";
      if (pendingResponse) {
        pendingResponse(text);
        pendingResponse = undefined;
      } else {
        console.log(`\nJarvis: ${text}\n`);
      }
    } else if (message.event === "approval.requested") {
      const request = (message.payload as { request?: ApprovalRequest } | undefined)?.request;
      if (!request) return;
      void promptApproval(rl, request).then((decision) => {
        ws.send(JSON.stringify({ kind: "approval.respond", requestId: request.id, decision }));
      });
    } else if (message.event === "system.error") {
      const text = (message.payload as { message?: string } | undefined)?.message ?? "unknown error";
      logger.error("Daemon error", { error: text });
    }
  });

  let exiting = false;
  ws.on("close", () => {
    if (!exiting) logger.warn("Connection to the Jarvis daemon closed unexpectedly.");
    if (pendingResponse) pendingResponse("(connection to Jarvis closed before it replied)");
  });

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

    const response = new Promise<string>((resolve) => {
      pendingResponse = resolve;
    });
    ws.send(JSON.stringify({ kind: "chat.send", text: line }));
    const text = await response;
    console.log(`\nJarvis: ${text}\n`);
  }

  exiting = true;
  rl.close();
  ws.close();
}
