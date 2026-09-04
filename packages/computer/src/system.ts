import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { cpus, freemem, hostname, platform, release, totalmem, uptime } from "node:os";
import { isWindows, runPowerShell } from "@jarvis/shared";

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

/** Already portable — `node:os` answers all of this on every platform. */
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

/**
 * The Core Audio COM interface for the default output device.
 *
 * Windows has no scriptable equivalent of `osascript -e "set volume"`. The volume keys can
 * be synthesised, but they only step by a fixed amount — they cannot answer "what is the
 * volume" or honour "set it to 40", both of which Jarvis's fast path needs. So the
 * IAudioEndpointVolume COM interface is declared by hand and driven directly.
 *
 * The method declarations must stay in exact vtable order, including the two notification
 * methods that are never called: a COM interface is called by slot index, not by name, so
 * removing an unused entry silently redirects every call after it to the wrong method.
 */
const AUDIO_SHIM = `
Add-Type -Language CSharp -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

[Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IAudioEndpointVolume {
  int RegisterControlChangeNotify(IntPtr notify);
  int UnregisterControlChangeNotify(IntPtr notify);
  int GetChannelCount(out uint channelCount);
  int SetMasterVolumeLevel(float levelDb, Guid eventContext);
  int SetMasterVolumeLevelScalar(float level, Guid eventContext);
  int GetMasterVolumeLevel(out float levelDb);
  int GetMasterVolumeLevelScalar(out float level);
  int SetChannelVolumeLevel(uint channel, float levelDb, Guid eventContext);
  int SetChannelVolumeLevelScalar(uint channel, float level, Guid eventContext);
  int GetChannelVolumeLevel(uint channel, out float levelDb);
  int GetChannelVolumeLevelScalar(uint channel, out float level);
  int SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, Guid eventContext);
  int GetMute([MarshalAs(UnmanagedType.Bool)] out bool mute);
}

[Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IMMDevice {
  int Activate(ref Guid iid, int clsCtx, IntPtr activationParams, [MarshalAs(UnmanagedType.IUnknown)] out object instance);
}

[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IMMDeviceEnumerator {
  int NotImpl_EnumAudioEndpoints();
  int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice device);
}

[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
public class MMDeviceEnumeratorComObject { }

public static class JarvisAudio {
  private static IAudioEndpointVolume Endpoint() {
    IMMDeviceEnumerator enumerator = (IMMDeviceEnumerator)(new MMDeviceEnumeratorComObject());
    IMMDevice device;
    // eRender (0) + eMultimedia (1): the device Windows itself calls "default output".
    Marshal.ThrowExceptionForHR(enumerator.GetDefaultAudioEndpoint(0, 1, out device));
    Guid iid = typeof(IAudioEndpointVolume).GUID;
    object instance;
    Marshal.ThrowExceptionForHR(device.Activate(ref iid, 23 /* CLSCTX_ALL */, IntPtr.Zero, out instance));
    return (IAudioEndpointVolume)instance;
  }

  public static int Get() {
    float level;
    Marshal.ThrowExceptionForHR(Endpoint().GetMasterVolumeLevelScalar(out level));
    return (int)Math.Round(level * 100.0);
  }

  public static void Set(int percent) {
    if (percent < 0) { percent = 0; }
    if (percent > 100) { percent = 100; }
    IAudioEndpointVolume endpoint = Endpoint();
    Marshal.ThrowExceptionForHR(endpoint.SetMasterVolumeLevelScalar((float)percent / 100f, Guid.Empty));
    // Setting a level while muted changes a number nobody can hear, so "set volume to 40"
    // has to clear mute as well to mean what the user meant. Setting it to 0 is the one
    // case where staying muted is correct.
    Marshal.ThrowExceptionForHR(endpoint.SetMute(percent == 0, Guid.Empty));
  }
}
'@
`;

export async function getVolume(): Promise<number> {
  if (!isWindows()) {
    const { stdout } = await execFileAsync("osascript", ["-e", "output volume of (get volume settings)"]);
    return Number(stdout.trim());
  }
  const result = await runPowerShell(`${AUDIO_SHIM}\n[Console]::Out.Write([JarvisAudio]::Get())`, {
    timeoutMs: 20_000,
  });
  if (result.exitCode !== 0) {
    throw new Error(`Could not read the system volume: ${result.stderr.trim()}`);
  }
  const value = Number(result.stdout.trim());
  if (!Number.isFinite(value)) {
    throw new Error(`The system volume came back unreadable: "${result.stdout.trim()}"`);
  }
  return value;
}

export async function setVolume(level: number): Promise<void> {
  const clamped = Math.max(0, Math.min(100, Math.round(level)));
  if (!isWindows()) {
    await execFileAsync("osascript", ["-e", `set volume output volume ${clamped}`]);
    return;
  }
  const result = await runPowerShell(`${AUDIO_SHIM}\n[JarvisAudio]::Set(${clamped})`, { timeoutMs: 20_000 });
  if (result.exitCode !== 0) {
    throw new Error(`Could not set the system volume: ${result.stderr.trim()}`);
  }
}

/**
 * Nudges the volume by a delta and returns where it landed.
 *
 * Exists because "turn it up" was two round trips — read, then write — and on Windows each
 * one is a PowerShell process that pays ~700ms to compile the Core Audio shim before it does
 * any work. 1.5 seconds is not a fast path. Doing the arithmetic inside the single call the
 * platform already costs makes "louder" feel immediate, and halves the work on macOS too.
 */
export async function adjustVolume(delta: number): Promise<number> {
  if (!isWindows()) {
    // `targetVolume`, not `next`: `next` is an AppleScript keyword (`next repeat`, `next
    // track`) and using it as a variable name is a compile error, not a runtime one — the
    // whole script would fail to parse.
    const script =
      `set currentVolume to output volume of (get volume settings)\n` +
      `set targetVolume to (currentVolume + (${Math.round(delta)}))\n` +
      `if targetVolume > 100 then set targetVolume to 100\n` +
      `if targetVolume < 0 then set targetVolume to 0\n` +
      `set volume output volume targetVolume\n` +
      `return targetVolume`;
    const { stdout } = await execFileAsync("osascript", ["-e", script]);
    return Number(stdout.trim());
  }

  const script =
    `${AUDIO_SHIM}\n` +
    `$next = [Math]::Max(0, [Math]::Min(100, [JarvisAudio]::Get() + (${Math.round(delta)})))\n` +
    `[JarvisAudio]::Set($next)\n` +
    `[Console]::Out.Write($next)`;
  const result = await runPowerShell(script, { timeoutMs: 20_000 });
  if (result.exitCode !== 0) {
    throw new Error(`Could not change the system volume: ${result.stderr.trim()}`);
  }
  const value = Number(result.stdout.trim());
  if (!Number.isFinite(value)) {
    throw new Error(`The system volume came back unreadable: "${result.stdout.trim()}"`);
  }
  return value;
}

export interface DiskUsage {
  path: string;
  totalBytes: number;
  usedBytes: number;
  freeBytes: number;
}

/** The root a bare "how much disk have I got left" means on this platform. */
export function defaultVolumePath(): string {
  return isWindows() ? (process.env["SystemDrive"] ?? "C:") : "/";
}

export async function getDiskUsage(path = defaultVolumePath()): Promise<DiskUsage> {
  if (!isWindows()) {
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

  // A caller may pass "C:", "C:\", or a path on the volume ("D:\Projects"); all three mean
  // the same drive, and Win32_LogicalDisk is keyed on the bare "C:" form.
  const drive = /^[a-zA-Z]:/.exec(path)?.[0]?.toUpperCase() ?? defaultVolumePath();
  const script = `
$disk = Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='${drive}'"
if ($null -eq $disk) { throw "There is no drive ${drive} on this PC." }
[pscustomobject]@{ total = [double]$disk.Size; free = [double]$disk.FreeSpace } | ConvertTo-Json -Compress`;

  const result = await runPowerShell(script, { timeoutMs: 20_000 });
  if (result.exitCode !== 0 || !result.stdout.trim()) {
    throw new Error(`Could not read disk usage for ${drive}: ${result.stderr.trim() || "no output"}`);
  }
  const { total, free } = JSON.parse(result.stdout) as { total: number; free: number };
  return { path: drive, totalBytes: total, usedBytes: total - free, freeBytes: free };
}
