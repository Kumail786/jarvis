import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { ANTHROPIC_API_KEY_KEYCHAIN_SERVICE, createLogger, writeKeychainSecret } from "@jarvis/shared";
import { printDoctorReport, runDoctorChecks, type DoctorCheck } from "./doctor.js";

const AZURE_SPEECH_KEYCHAIN_SERVICE = "jarvis-azure-speech-key";

function dataDir(): string {
  return join(homedir(), ".jarvis");
}

function writeJsonConfig(fileName: string, value: unknown): void {
  mkdirSync(dataDir(), { recursive: true });
  writeFileSync(join(dataDir(), fileName), JSON.stringify(value, null, 2));
}

async function ask(rl: ReturnType<typeof createInterface>, question: string): Promise<string> {
  return (await rl.question(question)).trim();
}

async function askYesNo(rl: ReturnType<typeof createInterface>, question: string, defaultYes: boolean): Promise<boolean> {
  const suffix = defaultYes ? "[Y/n]" : "[y/N]";
  const answer = (await rl.question(`${question} ${suffix} `)).trim().toLowerCase();
  if (!answer) return defaultYes;
  return answer.startsWith("y");
}

function findCheck(checks: DoctorCheck[], id: string): DoctorCheck | undefined {
  return checks.find((c) => c.id === id);
}

/**
 * `jarvis setup` — the one command a first-time, non-technical user runs after
 * `pnpm install`. Every step is optional and re-runnable: nothing here is a one-shot
 * ritual, because a layman install can't assume the first pass gets everything right
 * (a permission not granted yet, a Homebrew install that failed, a key typed wrong).
 */
export async function runSetup(): Promise<void> {
  const logger = createLogger("setup");
  const rl = createInterface({ input: process.stdin, output: process.stdout });

  console.log("Jarvis setup\n");
  let checks = runDoctorChecks();
  printDoctorReport(checks, logger);

  if (findCheck(checks, "peekaboo")?.status === "missing") {
    console.log();
    if (await askYesNo(rl, "Peekaboo isn't installed. Install it now with Homebrew?", true)) {
      try {
        execFileSync("brew", ["install", "steipete/tap/peekaboo"], { stdio: "inherit" });
      } catch (error) {
        console.log(`Couldn't install Peekaboo automatically: ${error instanceof Error ? error.message : String(error)}`);
        console.log("Install it yourself later with: brew install steipete/tap/peekaboo");
      }
    } else {
      console.log("Skipping — run `brew install steipete/tap/peekaboo` yourself, then `jarvis setup` again.");
    }
    checks = runDoctorChecks();
  }

  const needsAccessibility = findCheck(checks, "accessibility_permission")?.status !== "ok";
  const needsScreenRecording = findCheck(checks, "screen_recording_permission")?.status !== "ok";
  if (needsAccessibility || needsScreenRecording) {
    console.log("\nJarvis needs Accessibility and Screen Recording permission to control your Mac.");
    if (await askYesNo(rl, "Open System Settings to grant them now?", true)) {
      try {
        execFileSync("open", ["x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"]);
      } catch {
        // Best effort — the user can navigate there manually if `open` fails for any reason.
      }
      await ask(rl, "Grant both permissions, then press Enter to continue: ");
      checks = runDoctorChecks();
      printDoctorReport(
        checks.filter((c) => c.id === "accessibility_permission" || c.id === "screen_recording_permission"),
        logger,
      );
    } else {
      console.log("Skipping — run `jarvis doctor` later to check, and `jarvis setup` to retry.");
    }
  }

  console.log();
  const claudeCodeReady = await askYesNo(rl, "Is Claude Code already installed and logged in?", true);
  if (!claudeCodeReady) {
    console.log("Get an API key from https://console.anthropic.com/settings/keys");
    const apiKey = await ask(rl, "Paste your Anthropic API key (input is not masked): ");
    if (apiKey) {
      await writeKeychainSecret(ANTHROPIC_API_KEY_KEYCHAIN_SERVICE, apiKey);
      console.log("Saved to Keychain.");
    } else {
      console.log("No key entered — Jarvis won't be able to reach a model until `jarvis setup` is run again.");
    }
  }

  console.log();
  if (await askYesNo(rl, "Set up voice now? (requires your own Azure Speech key)", false)) {
    const key = await ask(rl, "Azure Speech key: ");
    const region = await ask(rl, "Azure region (e.g. eastus): ");
    if (key && region) {
      await writeKeychainSecret(AZURE_SPEECH_KEYCHAIN_SERVICE, key);
      writeJsonConfig("voice.json", { azureRegion: region });
      console.log("Voice configured.");
    } else {
      console.log("Skipped — need both a key and a region. Run `jarvis setup` again anytime to add voice.");
    }
  } else {
    console.log("Skipping voice — Jarvis works fine as text-only chat. Run `jarvis setup` again anytime to add it.");
  }

  console.log();
  const ownerName = await ask(rl, "What should Jarvis call you? (optional, press Enter to skip): ");
  if (ownerName) writeJsonConfig("profile.json", { ownerName });

  console.log("\nSetup summary:");
  printDoctorReport(runDoctorChecks(), logger);
  console.log("\nRun `jarvis doctor` anytime to re-check, or `jarvis setup` to re-run this wizard.");

  rl.close();
}
