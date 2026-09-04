import { selectByPlatform } from "./platform.js";
import * as darwin from "./secrets-darwin.js";
import * as win32 from "./secrets-win32.js";

/** Where the Anthropic API key fallback lives, for hosts without a logged-in Claude Code CLI. */
export const ANTHROPIC_API_KEY_SECRET = "jarvis-anthropic-api-key";

/** Azure Speech key, for the optional voice stack. */
export const AZURE_SPEECH_SECRET = "jarvis-azure-speech-key";

export interface SecretBackend {
  readSecret(service: string): Promise<string>;
  readSecretSync(service: string): string | undefined;
  writeSecret(service: string, value: string): Promise<void>;
  deleteSecret(service: string): Promise<void>;
}

/**
 * The OS credential store: Keychain on macOS, Credential Manager on Windows.
 *
 * Both backends hold to the same contract, which is the part that matters — a secret is
 * never written to a file Jarvis owns, never placed in an environment variable on disk,
 * never passed in a command line, and never logged. It exists in this process's memory
 * only for as long as the call that needs it.
 */
function backend(): SecretBackend {
  return selectByPlatform<SecretBackend>({ darwin, win32 });
}

export function readSecretSync(service: string): string | undefined {
  return backend().readSecretSync(service);
}

export function readSecret(service: string): Promise<string> {
  return backend().readSecret(service);
}

export function writeSecret(service: string, value: string): Promise<void> {
  return backend().writeSecret(service, value);
}

export function deleteSecret(service: string): Promise<void> {
  return backend().deleteSecret(service);
}

/** What to call the store in anything the user reads. */
export function secretStoreName(): string {
  return selectByPlatform({ darwin: "Keychain", win32: "Credential Manager" });
}
