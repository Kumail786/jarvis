import { mkdtempSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isWindows } from "@jarvis/shared";
import { runAutomation } from "./automation.js";

export interface ScreenInfo {
  index: number;
  name: string;
  width: number;
  height: number;
  is_main: boolean;
}

export async function listScreens(): Promise<ScreenInfo[]> {
  const data = await runAutomation<{ screens: ScreenInfo[] }>(["screen", "list"]);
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
  width: number;
  height: number;
}

/**
 * Longest edge a screenshot is scaled to before it goes to the model.
 *
 * Not an arbitrary budget: a model downsamples images above roughly this size anyway, so
 * sending a 4K screenshot buys no extra detail and costs latency uploading it. 1568px keeps
 * text on a 1080p screen legible while capping one capture at ~1.1k tokens.
 */
const MAX_IMAGE_EDGE = 1568;

/** Captures a screenshot and returns the saved path plus the image bytes. */
export async function captureScreenshot(options: ScreenshotOptions = {}): Promise<ScreenshotResult> {
  const path = options.outputPath ?? join(mkdtempSync(join(tmpdir(), "jarvis-shot-")), "capture.png");
  const args = ["see", "--path", path, "--no-elements"];
  if (options.app) args.push("--app", options.app);
  if (options.windowTitle) args.push("--window-title", options.windowTitle);
  if (options.mode) args.push("--mode", options.mode);
  if (isWindows()) args.push("--max-edge", String(MAX_IMAGE_EDGE));

  const data = await runAutomation<{ bounds?: { width?: number; height?: number } }>(args);
  const buffer = await readFile(path);
  // Peekaboo does not report the dimensions it wrote, so they come from the file itself
  // rather than being left at zero — the caller uses them to reason about what it is
  // looking at, and a wrong answer there is worse than a slow one.
  const measured = readPngDimensions(buffer);
  return {
    path,
    base64: buffer.toString("base64"),
    width: measured?.width ?? data.bounds?.width ?? 0,
    height: measured?.height ?? data.bounds?.height ?? 0,
  };
}

/**
 * Width and height out of a PNG's IHDR chunk, which is always the first chunk and always at
 * a fixed offset: 8-byte signature, 4-byte length, 4-byte type, then two big-endian uint32s.
 */
export function readPngDimensions(buffer: Buffer): { width: number; height: number } | undefined {
  if (buffer.length < 24) return undefined;
  const isPng = buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (!isPng) return undefined;
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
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
  return runAutomation(args);
}

/**
 * Types text into the focused or targeted application.
 *
 * Multi-line text is the awkward case, and the two backends solve it in different places.
 * The Windows host handles newlines itself (it pastes, and falls back to shift+Return
 * chords when asked to inject keystrokes), so the text goes over whole. Peekaboo does not:
 * it silently drops literal "\n" escape sequences, and a real newline character becomes a
 * plain Return keypress — which submits the message in chat apps instead of inserting a
 * line break. So on macOS the text is split here and stitched back together with explicit
 * shift+return chords, which insert a line break without sending in every app tested.
 */
export async function typeText(text: string, options?: { app?: string; clear?: boolean }): Promise<unknown> {
  if (isWindows() || !text.includes("\n")) {
    const args = ["type", text];
    if (options?.app) args.push("--app", options.app);
    if (options?.clear) args.push("--clear");
    return runAutomation(args);
  }

  const lines = text.split("\n");
  const results: unknown[] = [];
  for (const [index, line] of lines.entries()) {
    if (line.length > 0) {
      const args = ["type", line];
      if (options?.app) args.push("--app", options.app);
      if (index === 0 && options?.clear) args.push("--clear");
      results.push(await runAutomation(args));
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
  return runAutomation(args);
}

export async function scroll(
  direction: "up" | "down" | "left" | "right",
  amount: number,
  options?: { app?: string },
): Promise<unknown> {
  const args = ["scroll", "--direction", direction, "--amount", String(amount)];
  if (options?.app) args.push("--app", options.app);
  return runAutomation(args);
}

export async function getClipboard(): Promise<string> {
  const data = await runAutomation<{ text: string }>(["clipboard", "get"]);
  return data.text;
}

export async function setClipboard(text: string): Promise<unknown> {
  return runAutomation(["clipboard", "set", text]);
}
