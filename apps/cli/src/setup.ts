import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import {
  ANTHROPIC_API_KEY_SECRET,
  AZURE_SPEECH_SECRET,
  createLogger,
  isWindows,
  machineNoun,
  secretStoreName,
  writeSecret,
} from "@jarvis/shared";
import { printDoctorReport, runDoctorChecks, type DoctorCheck } from "./doctor.js";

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
 * The macOS half of setup: install Peekaboo, then walk the user through the two TCC grants.
 *
 * Windows needs neither. There is no separate automation binary to install — the host ships
 * with the repo and runs on the PowerShell already present — and no per-app permission to
 * grant, because Windows does not gate synthetic input or screen capture the way macOS does.
 * That makes the Windows path shorter, not incomplete: `jarvis doctor` still verifies the
 * host actually runs, which is the equivalent assurance.
 */
async function setUpMacAutomation(rl: ReturnType<typeof createInterface>, checks: DoctorCheck[]): Promise<DoctorCheck[]> {
  let current = checks;

  if (findCheck(current, "automation_backend")?.status === "missing") {
    console.log();
    if (await askYesNo(rl, "Peekaboo isn't installed. Install it now with Homebrew?", true)) {
      try {
        execFileSync("brew", ["install", "steipete/tap/peekaboo"], { stdio: "inherit" });
      } catch (error) {
        console.log(
          `Couldn't install Peekaboo automatically: ${error instanceof Error ? error.message : String(error)}`,
        );
        console.log("Install it yourself later with: brew install steipete/tap/peekaboo");
      }
    } else {
      console.log("Skipping — run `brew install steipete/tap/peekaboo` yourself, then `jarvis setup` again.");
    }
    current = runDoctorChecks();
  }

  const needsAccessibility = findCheck(current, "accessibility_permission")?.status !== "ok";
  const needsScreenRecording = findCheck(current, "screen_recording_permission")?.status !== "ok";
  if (needsAccessibility || needsScreenRecording) {
    console.log("\nJarvis needs Accessibility and Screen Recording permission to control your Mac.");
    if (await askYesNo(rl, "Open System Settings to grant them now?", true)) {
      try {
        execFileSync("open", ["x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"]);
      } catch {
        // Best effort — the user can navigate there manually if `open` fails for any reason.
      }
      await ask(rl, "Grant both permissions, then press Enter to continue: ");
      current = runDoctorChecks();
      printDoctorReport(
        current.filter((c) => c.id === "accessibility_permission" || c.id === "screen_recording_permission"),
        createLogger("setup"),
      );
    } else {
      console.log("Skipping — run `jarvis doctor` later to check, and `jarvis setup` to retry.");
    }
  }
  return current;
}

/**
 * The Windows half: confirm the automation host actually runs on this machine.
 *
 * Nothing to install and nothing to grant, so the only question worth asking is whether the
 * thing works — which is not a given. PowerShell's execution policy, an aggressive endpoint
 * protection agent, or a locked-down corporate image can all stop the host from starting,
 * and finding that out during setup is far better than discovering it the first time the
 * user asks Jarvis to do something.
 */
function setUpWindowsAutomation(checks: DoctorCheck[]): DoctorCheck[] {
  const backend = findCheck(checks, "automation_backend");
  const uiAutomation = findCheck(checks, "ui_automation");

  console.log("\nChecking Windows automation…");
  if (backend?.status === "ok") {
    console.log("  ✔ PowerShell automation host is present and runnable.");
  } else {
    console.log(`  ✘ ${backend?.detail ?? "the automation host could not be found"}`);
    if (backend?.fix) console.log(`     → ${backend.fix}`);
  }

  if (uiAutomation?.status === "ok") {
    console.log("  ✔ UI Automation responds — Jarvis can find controls by name.");
  } else if (uiAutomation) {
    console.log(`  ! UI Automation: ${uiAutomation.detail}`);
    if (uiAutomation.fix) console.log(`     → ${uiAutomation.fix}`);
  }

  console.log(
    "\n  Windows has nothing to grant: unlike macOS it does not gate synthetic input or screen\n" +
      "  capture per app, so there is no Privacy pane to visit. The one thing Jarvis cannot do is\n" +
      "  control windows that are running as administrator — that needs Jarvis to be elevated too,\n" +
      "  and leaving it unelevated is the safer default.",
  );
  return checks;
}

/**
 * `jarvis setup` — the one command a first-time, non-technical user runs after
 * `pnpm install`. Every step is optional and re-runnable: nothing here is a one-shot
 * ritual, because a layman install can't assume the first pass gets everything right
 * (a permission not granted yet, an install that failed, a key typed wrong).
 */
export async function runSetup(): Promise<void> {
  const logger = createLogger("setup");
  const rl = createInterface({ input: process.stdin, output: process.stdout });

  console.log("Jarvis setup\n");
  let checks = runDoctorChecks();
  printDoctorReport(checks, logger);

  checks = isWindows() ? setUpWindowsAutomation(checks) : await setUpMacAutomation(rl, checks);

  console.log();
  const claudeCodeReady = await askYesNo(rl, "Is Claude Code already installed and logged in?", true);
  if (!claudeCodeReady) {
    console.log("Get an API key from https://console.anthropic.com/settings/keys");
    const apiKey = await ask(rl, "Paste your Anthropic API key (input is not masked): ");
    if (apiKey) {
      await writeSecret(ANTHROPIC_API_KEY_SECRET, apiKey);
      console.log(`Saved to ${secretStoreName()}.`);
    } else {
      console.log("No key entered — Jarvis won't be able to reach a model until `jarvis setup` is run again.");
    }
  }

  console.log();
  if (await askYesNo(rl, "Set up voice now? (requires your own Azure Speech key)", false)) {
    const key = await ask(rl, "Azure Speech key: ");
    const region = await ask(rl, "Azure region (e.g. eastus): ");
    if (key && region) {
      await writeSecret(AZURE_SPEECH_SECRET, key);
      writeJsonConfig("voice.json", { azureRegion: region });
      console.log("Voice configured.");
    } else {
      console.log("Skipped — need both a key and a region. Run `jarvis setup` again anytime to add voice.");
    }
  } else {
    console.log("Skipping voice — Jarvis works fine as text-only chat. Run `jarvis setup` again anytime to add it.");
  }

  console.log();
  const ownerName = await ask(rl, `What should Jarvis call you? (optional, press Enter to skip): `);
  if (ownerName) writeJsonConfig("profile.json", { ownerName });

  console.log(`\nSetup summary for your ${machineNoun()}:`);
  printDoctorReport(runDoctorChecks(), logger);
  console.log("\nRun `jarvis doctor` anytime to re-check, or `jarvis setup` to re-run this wizard.");

  rl.close();
}
