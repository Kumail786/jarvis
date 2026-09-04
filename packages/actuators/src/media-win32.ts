import { isWindows, runPowerShell } from "@jarvis/shared";
import { ActuatorError, delay } from "./exec.js";
import { psLiteral, type NowPlaying, type PlayerState } from "./media-types.js";

/**
 * Windows media control, via the System Media Transport Controls.
 *
 * SMTC is the API behind the media flyout that appears when you press a volume key: every
 * well-behaved player registers a session with it - Spotify, Groove, a YouTube tab in Chrome
 * or Edge, VLC, Windows Media Player. That makes this backend strictly more capable than the
 * macOS one, which can only talk to Apple Music and Spotify because it drives them through
 * their individual AppleScript dictionaries. Here, "what's playing?" is answered for whatever
 * is actually playing, and "pause" pauses it, with no list of supported apps to maintain.
 *
 * The alternative was synthesising VK_MEDIA_PLAY_PAUSE keypresses. That works, but it is
 * fire-and-forget: it cannot read the current track, cannot report whether anything happened,
 * and lands wherever Windows decides to route it. SMTC returns a result per call.
 */

/**
 * Bridges WinRT's IAsyncOperation to something synchronous PowerShell can wait on.
 *
 * Windows PowerShell 5.1 projects WinRT types but has no `await`, so the generic `AsTask`
 * extension has to be found by reflection and bound to each result type by hand. This is the
 * standard incantation for calling WinRT from 5.1; it is ugly and there is no shorter form.
 * (PowerShell 7 removed the projection entirely, which is why @jarvis/shared pins Windows
 * PowerShell for this work.)
 */
const SMTC_PREAMBLE = `
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1'
})[0]
function Await($operation, $resultType) {
  $asTask = $asTaskGeneric.MakeGenericMethod($resultType)
  $task = $asTask.Invoke($null, @($operation))
  # A player that is starting up can take a moment to answer; a hung one must not hang
  # Jarvis, so this waits with a ceiling rather than forever.
  if (-not $task.Wait(8000)) { throw 'JARVIS_TIMEOUT' }
  return $task.Result
}
[Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager,Windows.Media.Control,ContentType=WindowsRuntime] | Out-Null
$manager = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])

function Get-JarvisSession {
  param([string]$Match)
  if ([string]::IsNullOrEmpty($Match) -or ($Match -eq 'system')) {
    return $manager.GetCurrentSession()
  }
  $needle = $Match.ToLowerInvariant()
  foreach ($candidate in $manager.GetSessions()) {
    $id = ''
    try { $id = [string]$candidate.SourceAppUserModelId } catch { $id = '' }
    if ($id.ToLowerInvariant().Contains($needle)) { return $candidate }
  }
  return $null
}
`;

/** Maps SMTC's playback status enum onto the shared four-value state. */
export function normalizeSmtcStatus(raw: string): PlayerState {
  switch (raw.trim().toLowerCase()) {
    case "playing":
      return "playing";
    case "paused":
      return "paused";
    case "stopped":
    case "changing":
    case "opened":
      return "stopped";
    default:
      return "not_running";
  }
}

/**
 * SourceAppUserModelId is a raw identifier - "Spotify.exe", or
 * "Microsoft.YouTube_8wekyb3d8bbwe!App" for a Store app. The segment before the first `!`,
 * minus any `.exe`, is the closest thing to a name a person would recognise.
 */
export function friendlyAppName(sourceAppId: string): string {
  const head = sourceAppId.split("!")[0] ?? sourceAppId;
  const withoutExe = head.replace(/\.exe$/i, "");
  const lastSegment = withoutExe.split(".").pop() ?? withoutExe;
  return lastSegment.length > 0 ? lastSegment : sourceAppId;
}

interface SmtcReport {
  found: boolean;
  app?: string;
  status?: string;
  title?: string;
  artist?: string;
  album?: string;
}

export function toNowPlaying(report: SmtcReport): NowPlaying {
  if (!report.found) {
    return { app: null, track: null, artist: null, album: null, state: "not_running" };
  }
  const field = (value: string | undefined): string | null => {
    const trimmed = (value ?? "").trim();
    return trimmed.length > 0 ? trimmed : null;
  };
  return {
    app: report.app ? friendlyAppName(report.app) : null,
    track: field(report.title),
    artist: field(report.artist),
    album: field(report.album),
    state: normalizeSmtcStatus(report.status ?? ""),
  };
}

/**
 * Reads the session and prints it as JSON.
 *
 * The app filter is interpolated as a PowerShell literal rather than travelling in an
 * environment variable: `process.env` is shared mutable state, and two media calls in flight
 * at once would overwrite each other's filter.
 */
function readBody(app: string | undefined): string {
  return `
$session = Get-JarvisSession -Match ${psLiteral(app ?? "")}
if ($null -eq $session) {
  [Console]::Out.Write((@{ found = $false } | ConvertTo-Json -Compress))
} else {
  $info = $session.GetPlaybackInfo()
  $props = Await ($session.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
  $report = @{
    found  = $true
    app    = [string]$session.SourceAppUserModelId
    status = [string]$info.PlaybackStatus
    title  = [string]$props.Title
    artist = [string]$props.Artist
    album  = [string]$props.AlbumTitle
  }
  [Console]::Out.Write(($report | ConvertTo-Json -Compress))
}`;
}

async function runSmtc(body: string, timeoutMs = 25_000): Promise<SmtcReport> {
  if (!isWindows()) {
    throw new ActuatorError("The Windows media backend was called on a machine that is not Windows.", "wrong_platform");
  }
  const result = await runPowerShell(`${SMTC_PREAMBLE}\n${body}`, { timeoutMs });
  if (result.exitCode !== 0) {
    const stderr = result.stderr.trim();
    if (/JARVIS_NO_SESSION/.test(stderr)) {
      throw new ActuatorError("NO_SESSION", "no_media_app");
    }
    if (/JARVIS_TIMEOUT/.test(stderr)) {
      throw new ActuatorError(
        "The media player did not respond in time. It may be starting up or showing a dialog.",
        "timeout",
      );
    }
    throw new ActuatorError(
      stderr.length > 0
        ? `Windows could not control media playback: ${stderr.split("\n")[0]}`
        : "Windows could not control media playback.",
      "media_failed",
    );
  }
  const stdout = result.stdout.trim();
  if (!stdout) return { found: false };
  try {
    return JSON.parse(stdout) as SmtcReport;
  } catch {
    throw new ActuatorError(`The media session reported something unreadable: ${stdout.slice(0, 200)}`, "media_failed");
  }
}

export async function readNowPlaying(app?: string): Promise<NowPlaying> {
  return toNowPlaying(await runSmtc(readBody(app)));
}

function noSessionError(app: string | undefined): ActuatorError {
  return new ActuatorError(
    app
      ? `${app} is not playing anything, so there is no media session to control. Open it and start something first.`
      : "Nothing on this PC is playing media, so there is nothing to control. Open a player and start something, " +
        "or use media.play_search.",
    "no_media_app",
  );
}

async function transport(method: string, app: string | undefined): Promise<NowPlaying> {
  const body = `
$session = Get-JarvisSession -Match ${psLiteral(app ?? "")}
if ($null -eq $session) { throw 'JARVIS_NO_SESSION' }
$ok = Await ($session.${method}()) ([bool])
if (-not $ok) { throw 'The player would not accept that command.' }
[Console]::Out.Write((@{ found = $true } | ConvertTo-Json -Compress))`;

  try {
    await runSmtc(body);
  } catch (error) {
    if (error instanceof ActuatorError && error.message === "NO_SESSION") throw noSessionError(app);
    throw error;
  }
  // The command lands asynchronously in the player; a short settle keeps the read-back
  // honest rather than reporting the state from before the change.
  await delay(350);
  return readNowPlaying(app);
}

export function playPause(app?: string): Promise<NowPlaying> {
  return transport("TryTogglePlayPauseAsync", app);
}

export function nextTrack(app?: string): Promise<NowPlaying> {
  return transport("TrySkipNextAsync", app);
}

export function previousTrack(app?: string): Promise<NowPlaying> {
  return transport("TrySkipPreviousAsync", app);
}

/**
 * Per-app volume, through the Volume Mixer's own API.
 *
 * macOS asks the music app to change its own `sound volume`; Windows has no such thing, but
 * it does have per-process audio sessions - the sliders in the Volume Mixer - reached via
 * IAudioSessionManager2 and ISimpleAudioVolume. Same user-visible outcome: the music gets
 * quieter and nothing else does.
 *
 * As in @jarvis/computer's system volume shim, the COM method declarations must stay in
 * exact vtable order, including the ones that are never called.
 */
const SESSION_VOLUME_SHIM = `
Add-Type -Language CSharp -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

[Guid("87CE5498-68D6-44E5-9215-6DA47EF883D8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface ISimpleAudioVolume {
  int SetMasterVolume(float level, ref Guid eventContext);
  int GetMasterVolume(out float level);
  int SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, ref Guid eventContext);
  int GetMute([MarshalAs(UnmanagedType.Bool)] out bool mute);
}

[Guid("BFB7FF88-7239-4FC9-8FA2-07C950BE9C6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IAudioSessionControl2 {
  int NotImpl_GetState();
  int NotImpl_GetDisplayName();
  int NotImpl_SetDisplayName();
  int NotImpl_GetIconPath();
  int NotImpl_SetIconPath();
  int NotImpl_GetGroupingParam();
  int NotImpl_SetGroupingParam();
  int NotImpl_RegisterAudioSessionNotification();
  int NotImpl_UnregisterAudioSessionNotification();
  int NotImpl_GetSessionIdentifier();
  int NotImpl_GetSessionInstanceIdentifier();
  int GetProcessId(out uint pid);
  int IsSystemSoundsSession();
  int SetDuckingPreference(bool optOut);
}

[Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IAudioSessionEnumerator {
  int GetCount(out int count);
  int GetSession(int index, out IAudioSessionControl2 session);
}

[Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IAudioSessionManager2 {
  int NotImpl_GetAudioSessionControl();
  int NotImpl_GetSimpleAudioVolume();
  int GetSessionEnumerator(out IAudioSessionEnumerator enumerator);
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

public static class JarvisSessionVolume {
  private static IAudioSessionEnumerator Sessions() {
    IMMDeviceEnumerator devices = (IMMDeviceEnumerator)(new MMDeviceEnumeratorComObject());
    IMMDevice device;
    Marshal.ThrowExceptionForHR(devices.GetDefaultAudioEndpoint(0, 1, out device));
    Guid iid = typeof(IAudioSessionManager2).GUID;
    object manager;
    Marshal.ThrowExceptionForHR(device.Activate(ref iid, 23, IntPtr.Zero, out manager));
    IAudioSessionEnumerator enumerator;
    Marshal.ThrowExceptionForHR(((IAudioSessionManager2)manager).GetSessionEnumerator(out enumerator));
    return enumerator;
  }

  /// Returns the volume actually applied, or -1 when the process owns no audio session -
  /// which is the normal state for a player that is open but has never made a sound.
  public static int SetForPids(int[] pids, int percent) {
    if (percent < 0) { percent = 0; }
    if (percent > 100) { percent = 100; }
    IAudioSessionEnumerator enumerator = Sessions();
    int count;
    Marshal.ThrowExceptionForHR(enumerator.GetCount(out count));
    Guid context = Guid.Empty;
    bool matched = false;
    for (int i = 0; i < count; i++) {
      IAudioSessionControl2 session;
      if (enumerator.GetSession(i, out session) != 0) { continue; }
      uint pid;
      if (session.GetProcessId(out pid) != 0) { continue; }
      bool wanted = false;
      for (int p = 0; p < pids.Length; p++) { if (pids[p] == (int)pid) { wanted = true; } }
      if (!wanted) { continue; }
      ISimpleAudioVolume volume = (ISimpleAudioVolume)session;
      Marshal.ThrowExceptionForHR(volume.SetMasterVolume((float)percent / 100f, ref context));
      Marshal.ThrowExceptionForHR(volume.SetMute(percent == 0, ref context));
      matched = true;
    }
    if (!matched) { return -1; }
    return percent;
  }
}
'@
`;

/**
 * Sets the playback volume of one app, leaving every other sound on the machine alone.
 * `appHint` is matched against process names, so "spotify" finds Spotify.exe.
 */
export async function setPlaybackVolume(level: number, appHint: string): Promise<number> {
  const clamped = Math.max(0, Math.min(100, Math.round(level)));
  const script = `${SESSION_VOLUME_SHIM}
$name = ${psLiteral(appHint.replace(/\.exe$/i, ""))}
$pids = @(Get-Process | Where-Object { $_.ProcessName -like ($name + '*') } | ForEach-Object { $_.Id })
if ($pids.Count -eq 0) { throw 'JARVIS_APP_NOT_RUNNING' }
[Console]::Out.Write([JarvisSessionVolume]::SetForPids([int[]]$pids, ${clamped}))`;

  const result = await runPowerShell(script, { timeoutMs: 25_000 });
  if (result.exitCode !== 0) {
    const stderr = result.stderr.trim();
    if (/JARVIS_APP_NOT_RUNNING/.test(stderr)) {
      throw new ActuatorError(
        `${appHint} is not running, so there is no volume to change. Open it first with app.open.`,
        "app_not_running",
      );
    }
    throw new ActuatorError(`Could not change ${appHint}'s volume: ${stderr.split("\n")[0]}`, "media_failed");
  }

  const applied = Number(result.stdout.trim());
  if (applied === -1) {
    throw new ActuatorError(
      `${appHint} is running but has not played any audio yet, so Windows has no volume slider for it. ` +
        `Start playback first, or use system.volume.set to change the volume for everything.`,
      "no_audio_session",
    );
  }
  return Number.isFinite(applied) ? applied : clamped;
}
