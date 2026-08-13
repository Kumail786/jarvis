import { mkdtempSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runPeekaboo } from "./peekaboo-client.js";

export interface ScreenInfo {
  index: number;
  name: string;
  width: number;
  height: number;
  is_main: boolean;
}

export async function listScreens(): Promise<ScreenInfo[]> {
  const data = await runPeekaboo<{ screens: ScreenInfo[] }>(["screen", "list"]);
  return data.screens;
}

export interface ScreenshotOptions {
  app?: string;
  windowTitle?: string;
  mode?: "screen" | "window" | "frontmost";
  outputPath?: string;
}

export interface ScreenshotResult {
  path: string;
  base64: string;
}

/** Captures a screenshot via `peekaboo see` and returns both the saved path and the image bytes. */
export async function captureScreenshot(options: ScreenshotOptions = {}): Promise<ScreenshotResult> {
  const path = options.outputPath ?? join(mkdtempSync(join(tmpdir(), "jarvis-shot-")), "capture.png");
  const args = ["see", "--path", path, "--no-elements"];
  if (options.app) args.push("--app", options.app);
  if (options.windowTitle) args.push("--window-title", options.windowTitle);
  if (options.mode) args.push("--mode", options.mode);
  await runPeekaboo(args);
  const buffer = await readFile(path);
  return { path, base64: buffer.toString("base64") };
}

export type ClickTarget = { at: [number, number] } | { query: string };

export async function click(target: ClickTarget, options?: { app?: string; double?: boolean; right?: boolean }): Promise<unknown> {
  const args = ["click"];
  if ("query" in target) {
    args.push(target.query);
  } else {
    args.push("--at", `${target.at[0]},${target.at[1]}`);
  }
  if (options?.app) args.push("--app", options.app);
  if (options?.double) args.push("--double");
  if (options?.right) args.push("--right");
  return runPeekaboo(args);
}

// peekaboo type silently drops literal "\n" escape sequences with no replacement, and
// letting it send a real newline character types a plain Return keypress — which submits
// the message in chat apps (Slack, etc.) instead of inserting a line break. So multi-line
// text is split here and stitched back together with explicit shift+return chords, which
// insert a line break without sending in every app tested.
export async function typeText(text: string, options?: { app?: string; clear?: boolean }): Promise<unknown> {
  if (!text.includes("\n")) {
    const args = ["type", text];
    if (options?.app) args.push("--app", options.app);
    if (options?.clear) args.push("--clear");
    return runPeekaboo(args);
  }

  const lines = text.split("\n");
  const results: unknown[] = [];
  for (const [index, line] of lines.entries()) {
    if (line.length > 0) {
      const args = ["type", line];
      if (options?.app) args.push("--app", options.app);
      if (index === 0 && options?.clear) args.push("--clear");
      results.push(await runPeekaboo(args));
    }
    if (index < lines.length - 1) {
      results.push(await pressKeys("shift+return", options?.app ? { app: options.app } : undefined));
      // A real run against Slack's Electron compose box dropped the start of the
      // next line's text when typed immediately after shift+return — the input
      // handler needs a moment to settle after the DOM mutates in a new line.
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
  }
  return results;
}

export async function pressKeys(chord: string, options?: { app?: string }): Promise<unknown> {
  const args = ["press", chord];
  if (options?.app) args.push("--app", options.app);
  return runPeekaboo(args);
}

export async function scroll(
  direction: "up" | "down" | "left" | "right",
  amount: number,
  options?: { app?: string },
): Promise<unknown> {
  const args = ["scroll", "--direction", direction, "--amount", String(amount)];
  if (options?.app) args.push("--app", options.app);
  return runPeekaboo(args);
}

export async function getClipboard(): Promise<string> {
  const data = await runPeekaboo<{ text: string }>(["clipboard", "get"]);
  return data.text;
}

export async function setClipboard(text: string): Promise<unknown> {
  return runPeekaboo(["clipboard", "set", text]);
}
