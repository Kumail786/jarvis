import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface ProcessInfo {
  pid: number;
  ppid: number;
  cpuPercent: number;
  memPercent: number;
  command: string;
}

const PS_LINE = /^(\d+)\s+(\d+)\s+([\d.]+)\s+([\d.]+)\s+(.*)$/;

export async function listProcesses(): Promise<ProcessInfo[]> {
  const { stdout } = await execFileAsync("ps", ["-eo", "pid,ppid,pcpu,pmem,comm"]);
  const lines = stdout.trim().split("\n").slice(1);
  const processes: ProcessInfo[] = [];
  for (const line of lines) {
    const match = PS_LINE.exec(line.trim());
    if (!match) continue;
    const [, pid, ppid, cpu, mem, command] = match as unknown as [string, string, string, string, string, string];
    processes.push({
      pid: Number(pid),
      ppid: Number(ppid),
      cpuPercent: Number(cpu),
      memPercent: Number(mem),
      command: command.trim(),
    });
  }
  return processes;
}

export async function topProcessesByCpu(limit = 10): Promise<ProcessInfo[]> {
  const all = await listProcesses();
  return [...all].sort((a, b) => b.cpuPercent - a.cpuPercent).slice(0, limit);
}

export function terminateProcess(pid: number, options?: { force?: boolean }): void {
  process.kill(pid, options?.force ? "SIGKILL" : "SIGTERM");
}
