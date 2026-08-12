import { startDaemon } from "@jarvis/server";
import { createLogger } from "@jarvis/shared";

/** `jarvis start` — the persistent daemon the dashboard (and future voice) connect to (PLAN.md §33-34). */
export async function runStart(): Promise<void> {
  const logger = createLogger("daemon");
  const daemon = await startDaemon({});
  logger.info(`Jarvis daemon listening on ws://localhost:${daemon.port}`);
  logger.info(`${daemon.jarvis.registry.list().length} capabilities registered. Press Ctrl+C to stop.`);

  let shuttingDown = false;
  const shutdown = async (): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info("Shutting down…");
    await daemon.close();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());

  // No explicit keep-alive needed — the WebSocketServer's listening socket is itself
  // an active handle that keeps the Node event loop (and this process) running.
}
