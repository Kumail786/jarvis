import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { cpus, freemem, hostname, platform, release, totalmem, uptime } from "node:os";

const execFileAsync = promisify(execFile);

export interface SystemInfo {
  hostname: string;
  platform: string;
  osRelease: string;
  cpuModel: string;
  cpuCount: number;
  totalMemoryBytes: number;
  freeMemoryBytes: number;
  uptimeSeconds: number;
}

export function getSystemInfo(): SystemInfo {
  const cpuList = cpus();
  return {
    hostname: hostname(),
    platform: platform(),
    osRelease: release(),
    cpuModel: cpuList[0]?.model ?? "unknown",
    cpuCount: cpuList.length,
    totalMemoryBytes: totalmem(),
    freeMemoryBytes: freemem(),
    uptimeSeconds: uptime(),
  };
}

export async function getVolume(): Promise<number> {
  const { stdout } = await execFileAsync("osascript", ["-e", "output volume of (get volume settings)"]);
  return Number(stdout.trim());
}

export async function setVolume(level: number): Promise<void> {
  const clamped = Math.max(0, Math.min(100, Math.round(level)));
  await execFileAsync("osascript", ["-e", `set volume output volume ${clamped}`]);
}

export interface DiskUsage {
  path: string;
  totalBytes: number;
  usedBytes: number;
  freeBytes: number;
}

export async function getDiskUsage(path = "/"): Promise<DiskUsage> {
  const { stdout } = await execFileAsync("df", ["-k", path]);
  const lines = stdout.trim().split("\n");
  const lastLine = lines[lines.length - 1] ?? "";
  const [, totalKb, usedKb, freeKb] = lastLine.trim().split(/\s+/);
  return {
    path,
    totalBytes: Number(totalKb) * 1024,
    usedBytes: Number(usedKb) * 1024,
    freeBytes: Number(freeKb) * 1024,
  };
}
