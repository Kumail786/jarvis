export {
  readKeychainSecret,
  readKeychainSecretSync,
  writeKeychainSecret,
  deleteKeychainSecret,
  ANTHROPIC_API_KEY_KEYCHAIN_SERVICE,
} from "./keychain.js";

export {
  ANTHROPIC_API_KEY_SECRET,
  AZURE_SPEECH_SECRET,
  deleteSecret,
  readSecret,
  readSecretSync,
  secretStoreName,
  writeSecret,
  type SecretBackend,
} from "./secrets.js";

export {
  PlatformUnsupportedError,
  SUPPORTED_PLATFORMS,
  currentPlatform,
  isMac,
  isWindows,
  machineNoun,
  platformLabel,
  selectByPlatform,
  type SupportedPlatform,
} from "./platform.js";

export {
  POWERSHELL,
  encodePowerShellCommand,
  runPowerShell,
  runPowerShellFile,
  runPowerShellWithInput,
  runPowerShellWithInputSync,
  type PowerShellOptions,
  type PowerShellResult,
} from "./powershell.js";

export type LogLevel = "debug" | "info" | "warn" | "error";

export interface Logger {
  debug(message: string, meta?: Record<string, unknown>): void;
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
}

/**
 * Minimal console logger. Replaced with structured, redacting logging
 * (per PLAN.md §6 — never log secrets) once the observability package lands.
 */
export function createLogger(scope: string): Logger {
  const emit = (level: LogLevel, message: string, meta?: Record<string, unknown>) => {
    const line = `[${new Date().toISOString()}] [${level.toUpperCase()}] [${scope}] ${message}`;
    console[level === "debug" ? "log" : level](line, meta ?? "");
  };

  return {
    debug: (message, meta) => emit("debug", message, meta),
    info: (message, meta) => emit("info", message, meta),
    warn: (message, meta) => emit("warn", message, meta),
    error: (message, meta) => emit("error", message, meta),
  };
}

/**
 * Trust boundary for any string entering the system, per PLAN.md §6:
 * external content must never be conflated with trusted instructions.
 */
export type TrustLevel = "system_policy" | "user_instruction" | "jarvis_plan" | "external_content";

export interface Tagged<T> {
  value: T;
  trust: TrustLevel;
}
