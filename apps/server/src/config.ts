import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Logger } from "@jarvis/shared";

/**
 * Optional settings from `~/.jarvis/config.json`.
 *
 * Deliberately a plain file rather than something `jarvis setup` owns: these are knobs you
 * reach for when Jarvis is behaving expensively, and editing one line beats re-running a
 * wizard. Everything is optional and absent means "use the default".
 */
export interface JarvisConfig {
  /**
   * Which model the reasoning loop runs on.
   *
   * Left unset, Jarvis passes no model to the Agent SDK, which means the account default —
   * and if that is Opus, then every screenshot-and-click step of a GUI task is billed at
   * Opus rates. That is rarely what anyone wants for a loop whose job is "look at this
   * picture, click the blue button".
   */
  model?: string;
  /**
   * How long a stored conversation stays resumable, in hours.
   *
   * A conversation is re-sent in full on every request, so an old one is not free
   * continuity — it is a bill that grows with every turn. Resuming yesterday's thread is
   * almost never what the user wanted and always costs more than starting fresh.
   */
  sessionMaxAgeHours?: number;
}

export const DEFAULT_SESSION_MAX_AGE_HOURS = 12;

export function readJarvisConfig(dataDir: string, logger?: Logger): JarvisConfig {
  const path = join(dataDir, "config.json");
  if (!existsSync(path)) return {};
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as JarvisConfig;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch (error) {
    // A malformed config must not stop Jarvis starting; it just falls back to defaults.
    logger?.warn(`Ignoring ${path}: it is not valid JSON.`, {
      error: error instanceof Error ? error.message : String(error),
    });
    return {};
  }
}

/**
 * The model to run on. `JARVIS_MODEL` wins over the config file so a single expensive run
 * can be forced without editing anything, and `undefined` means "let the SDK decide".
 */
export function resolveModel(dataDir: string, explicit?: string, logger?: Logger): string | undefined {
  const fromEnv = process.env["JARVIS_MODEL"]?.trim();
  return explicit ?? (fromEnv || undefined) ?? readJarvisConfig(dataDir, logger).model;
}

export function resolveSessionMaxAgeHours(dataDir: string, logger?: Logger): number {
  const configured = readJarvisConfig(dataDir, logger).sessionMaxAgeHours;
  return typeof configured === "number" && configured >= 0 ? configured : DEFAULT_SESSION_MAX_AGE_HOURS;
}
