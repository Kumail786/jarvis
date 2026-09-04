import { runAutomation } from "./automation.js";

export interface AppInfo {
  name: string;
  bundle_id: string;
  pid: number;
  is_active: boolean;
  is_hidden: boolean;
}

export async function listApps(): Promise<AppInfo[]> {
  const data = await runAutomation<{ apps: AppInfo[] }>(["app", "list"]);
  return data.apps;
}

export async function launchApp(app: string, options?: { foreground?: boolean }): Promise<unknown> {
  const args = ["app", "launch", app];
  if (options?.foreground) args.push("--foreground");
  return runAutomation(args);
}

export async function quitApp(app: string, options?: { force?: boolean }): Promise<unknown> {
  const args = ["app", "quit", "--app", app];
  if (options?.force) args.push("--force");
  return runAutomation(args);
}

export async function focusApp(app: string): Promise<unknown> {
  return runAutomation(["app", "focus", "--app", app]);
}

export async function hideApp(app: string): Promise<unknown> {
  return runAutomation(["app", "hide", "--app", app]);
}

export interface WindowInfo {
  window_id: number;
  title: string;
  app_name: string;
  index: number;
  bounds?: { x: number; y: number; width: number; height: number };
  is_minimized?: boolean;
}

export async function listWindows(app: string): Promise<WindowInfo[]> {
  const data = await runAutomation<{ windows: WindowInfo[] }>(["window", "list", "--app", app]);
  return data.windows;
}

export interface WindowTarget {
  app?: string;
  windowId?: number;
  windowTitle?: string;
}

function windowTargetArgs(target: WindowTarget): string[] {
  const args: string[] = [];
  if (target.windowId !== undefined) {
    args.push("--window-id", String(target.windowId));
  } else if (target.app) {
    args.push("--app", target.app);
    if (target.windowTitle) args.push("--window-title", target.windowTitle);
  }
  return args;
}

export async function focusWindow(target: WindowTarget): Promise<unknown> {
  return runAutomation(["window", "focus", ...windowTargetArgs(target)]);
}

export async function closeWindow(target: WindowTarget): Promise<unknown> {
  return runAutomation(["window", "close", ...windowTargetArgs(target)]);
}

export async function minimizeWindow(target: WindowTarget): Promise<unknown> {
  return runAutomation(["window", "minimize", ...windowTargetArgs(target)]);
}

export async function maximizeWindow(target: WindowTarget): Promise<unknown> {
  return runAutomation(["window", "maximize", ...windowTargetArgs(target)]);
}

export async function moveWindow(target: WindowTarget, x: number, y: number): Promise<unknown> {
  return runAutomation(["window", "move", ...windowTargetArgs(target), "--x", String(x), "--y", String(y)]);
}

export async function resizeWindow(target: WindowTarget, width: number, height: number): Promise<unknown> {
  return runAutomation([
    "window",
    "resize",
    ...windowTargetArgs(target),
    "--width",
    String(width),
    "--height",
    String(height),
  ]);
}
