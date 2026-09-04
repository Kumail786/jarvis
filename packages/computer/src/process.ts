import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { isWindows, runPowerShell } from "@jarvis/shared";

const execFileAsync = promisify(execFile);

export interface ProcessInfo {
  pid: number;
  ppid: number;
  cpuPercent: number;
  memPercent: number;
  command: string;
}

const PS_LINE = /^(\d+)\s+(\d+)\s+([\d.]+)\s+([\d.]+)\s+(.*)$/;

/** Parses `ps -eo pid,ppid,pcpu,pmem,comm` output. Pure, so it is testable without a Mac. */
export function parsePsOutput(stdout: string): ProcessInfo[] {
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

async function listProcessesDarwin(): Promise<ProcessInfo[]> {
  const { stdout } = await execFileAsync("ps", ["-eo", "pid,ppid,pcpu,pmem,comm"], {
    maxBuffer: 8 * 1024 * 1024,
  });
  return parsePsOutput(stdout);
}

interface WindowsProcessRow {
  pid: number;
  ppid: number;
  cpuSeconds: number;
  workingSet: number;
  command: string;
}

/**
 * Windows has no `ps`, and the two obvious substitutes each get one column wrong.
 *
 * `Get-Process` knows nothing about a parent pid. `Win32_PerfFormattedData_PerfProc_Process`
 * reports a live CPU percentage but is a notoriously flaky class — it returns zeros or
 * nothing at all when the performance counters need rebuilding, which is common enough that
 * relying on it would make "what's eating my CPU" fail on real machines. So `Win32_Process`
 * supplies pid/ppid/name/memory (always available), and CPU is derived from cumulative
 * kernel+user time the way `ps pcpu` itself does it: process CPU time over process
 * lifetime. That is an average since launch rather than an instantaneous reading, which is
 * the same thing `ps -o pcpu` reports on macOS — so the two platforms agree on meaning.
 */
async function listProcessesWindows(): Promise<ProcessInfo[]> {
  const script = `
$total = [Environment]::ProcessorCount
$now = Get-Date
Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,KernelModeTime,UserModeTime,WorkingSetSize,CreationDate |
  ForEach-Object {
    $lifetime = 1.0
    if ($null -ne $_.CreationDate) {
      $elapsed = ($now - $_.CreationDate).TotalSeconds
      if ($elapsed -gt 1.0) { $lifetime = $elapsed }
    }
    # Kernel/UserModeTime are in 100-nanosecond units.
    $cpuSeconds = ([double]$_.KernelModeTime + [double]$_.UserModeTime) / 1e7
    [pscustomobject]@{
      pid        = [int]$_.ProcessId
      ppid       = [int]$_.ParentProcessId
      cpuPercent = [math]::Round(($cpuSeconds / $lifetime / $total) * 100, 1)
      workingSet = [double]$_.WorkingSetSize
      command    = [string]$_.Name
    }
  } | ConvertTo-Json -Depth 3 -Compress`;

  const result = await runPowerShell(script, { timeoutMs: 30_000 });
  if (result.exitCode !== 0 || !result.stdout.trim()) {
    throw new Error(`Could not list processes: ${result.stderr.trim() || "PowerShell returned nothing."}`);
  }

  const parsed = JSON.parse(result.stdout) as WindowsProcessRow[] | WindowsProcessRow;
  // ConvertTo-Json emits a bare object rather than a one-element array for a single result.
  const rows = Array.isArray(parsed) ? parsed : [parsed];

  const totalMemory = rows.reduce((sum, row) => sum + (row.workingSet ?? 0), 0);
  return rows.map((row) => ({
    pid: row.pid,
    ppid: row.ppid,
    // `pmem` on macOS is a share of physical RAM. Reported here as a share of what the
    // machine is actually using, which is the question "what is hogging memory" asks.
    memPercent: totalMemory > 0 ? Math.round(((row.workingSet ?? 0) / totalMemory) * 1000) / 10 : 0,
    cpuPercent: (row as unknown as { cpuPercent: number }).cpuPercent ?? 0,
    command: row.command,
  }));
}

export function listProcesses(): Promise<ProcessInfo[]> {
  return isWindows() ? listProcessesWindows() : listProcessesDarwin();
}

export async function topProcessesByCpu(limit = 10): Promise<ProcessInfo[]> {
  const all = await listProcesses();
  return [...all].sort((a, b) => b.cpuPercent - a.cpuPercent).slice(0, limit);
}

/**
 * SIGTERM/SIGKILL are POSIX concepts, but Node maps them onto Windows: any signal passed to
 * `process.kill` there results in an unconditional TerminateProcess. So the `force` flag is
 * honest on macOS and a no-op distinction on Windows, which is worth knowing but does not
 * change what the caller should do.
 */
export function terminateProcess(pid: number, options?: { force?: boolean }): void {
  process.kill(pid, options?.force ? "SIGKILL" : "SIGTERM");
}
