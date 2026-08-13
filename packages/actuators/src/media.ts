import { quoteAppleScriptString, runAppleScript, tryAppleScript } from "./applescript.js";
import { ActuatorError, delay, isProcessRunning, run } from "./exec.js";

export const MEDIA_APP_IDS = ["music", "spotify"] as const;
export type MediaAppId = (typeof MEDIA_APP_IDS)[number];

export interface MediaAppInfo {
  id: MediaAppId;
  /** AppleScript / `open -a` name. */
  appName: string;
  /** Exact process name as `pgrep -x` sees it. */
  processName: string;
}

/** Music is listed first: it ships with macOS, so it is the safe default. */
export const MEDIA_APPS: Record<MediaAppId, MediaAppInfo> = {
  music: { id: "music", appName: "Music", processName: "Music" },
  spotify: { id: "spotify", appName: "Spotify", processName: "Spotify" },
};

export type PlayerState = "playing" | "paused" | "stopped" | "not_running";

export interface NowPlaying {
  app: MediaAppId | null;
  track: string | null;
  artist: string | null;
  album: string | null;
  state: PlayerState;
}

export const NOT_PLAYING: NowPlaying = {
  app: null,
  track: null,
  artist: null,
  album: null,
  state: "not_running",
};

/** ASCII unit separator — emitted by the scripts as `character id 31`, so it can never collide with metadata. */
const FIELD_SEPARATOR = "\u001f";

/** Maps the raw `player state` text both apps return onto our four-value enum. */
export function normalizePlayerState(raw: string): PlayerState {
  const value = raw.trim().toLowerCase();
  if (value === "playing" || value === "fast forwarding" || value === "rewinding") return "playing";
  if (value === "paused") return "paused";
  if (value === "not_running") return "not_running";
  return "stopped";
}

/**
 * Parses the separator-joined output of {@link nowPlayingScript}.
 *
 * Pure so the parsing can be tested without Music or Spotify installed — including
 * the awkward shapes (stopped player with no current track, missing album).
 */
export function parseNowPlayingOutput(app: MediaAppId, output: string): NowPlaying {
  const [state = "", track = "", artist = "", album = ""] = output.split(FIELD_SEPARATOR);
  const normalized = normalizePlayerState(state);
  const field = (value: string): string | null => {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  };
  return {
    app,
    track: field(track),
    artist: field(artist),
    album: field(album),
    state: normalized,
  };
}

/** Builds the AppleScript that reads the four now-playing fields out of an app. */
export function nowPlayingScript(appName: string): string {
  const target = quoteAppleScriptString(appName);
  return [
    `set d to (character id 31)`,
    `tell application ${target}`,
    `  set s to (player state as text)`,
    `  set t to ""`,
    `  set a to ""`,
    `  set al to ""`,
    `  try`,
    `    set t to (name of current track as text)`,
    `    set a to (artist of current track as text)`,
    `    set al to (album of current track as text)`,
    `  end try`,
    `  return s & d & t & d & a & d & al`,
    `end tell`,
  ].join("\n");
}

export async function listRunningMediaApps(): Promise<MediaAppId[]> {
  const running = await Promise.all(
    MEDIA_APP_IDS.map(async (id) => ((await isProcessRunning(MEDIA_APPS[id].processName)) ? id : null)),
  );
  return running.filter((id): id is MediaAppId => id !== null);
}

/**
 * Picks the app a transport command should hit: the caller's choice if given and
 * running, otherwise whichever of Music/Spotify is actually playing, otherwise the
 * only one that is open.
 */
export async function resolveActiveMediaApp(preferred?: MediaAppId): Promise<MediaAppId> {
  const running = await listRunningMediaApps();

  if (preferred !== undefined) {
    if (!running.includes(preferred)) {
      throw new ActuatorError(
        `${MEDIA_APPS[preferred].appName} is not running. Open it first (app.open with name "${MEDIA_APPS[preferred].appName}") and retry.`,
        "app_not_running",
      );
    }
    return preferred;
  }

  if (running.length === 0) {
    throw new ActuatorError(
      "Neither Apple Music nor Spotify is running, so there is nothing to control. Open one first with app.open, or use media.play_search to start something.",
      "no_media_app",
    );
  }

  const first = running[0];
  if (running.length === 1 && first !== undefined) return first;

  for (const id of running) {
    const state = await readNowPlaying(id);
    if (state.state === "playing") return id;
  }
  for (const id of running) {
    const state = await readNowPlaying(id);
    if (state.state === "paused") return id;
  }
  return first ?? "music";
}

/** Same choice as {@link resolveActiveMediaApp}, but never fails just because nothing is open yet. */
export async function resolveMediaAppForPlayback(preferred?: MediaAppId): Promise<MediaAppId> {
  if (preferred !== undefined) return preferred;
  const running = await listRunningMediaApps();
  if (running.length === 0) return "music";
  for (const id of running) {
    const state = await readNowPlaying(id);
    if (state.state === "playing") return id;
  }
  return running[0] ?? "music";
}

/** Reads now-playing without throwing — a media app that refuses to answer is reported as stopped. */
export async function readNowPlaying(app: MediaAppId): Promise<NowPlaying> {
  const info = MEDIA_APPS[app];
  if (!(await isProcessRunning(info.processName))) {
    return { ...NOT_PLAYING, app };
  }
  const result = await tryAppleScript(nowPlayingScript(info.appName), { appName: info.appName, timeoutMs: 10_000 });
  if (!result.ok) {
    return { app, track: null, artist: null, album: null, state: "stopped" };
  }
  return parseNowPlayingOutput(app, result.output);
}

export interface NowPlayingReport extends NowPlaying {
  /** Present when the answer is degraded, e.g. nothing is open or the app refused to answer. */
  note?: string;
}

export async function getNowPlaying(preferred?: MediaAppId): Promise<NowPlayingReport> {
  const running = await listRunningMediaApps();
  if (running.length === 0) {
    return { ...NOT_PLAYING, note: "Neither Apple Music nor Spotify is running." };
  }
  const app = await resolveActiveMediaApp(preferred ?? (running.length === 1 ? running[0] : undefined));
  const state = await readNowPlaying(app);
  if (state.state === "stopped" && state.track === null) {
    return { ...state, note: `${MEDIA_APPS[app].appName} is open but not playing anything.` };
  }
  return state;
}

async function transport(command: string, preferred: MediaAppId | undefined): Promise<NowPlaying> {
  const app = await resolveActiveMediaApp(preferred);
  const info = MEDIA_APPS[app];
  await runAppleScript(`tell application ${quoteAppleScriptString(info.appName)} to ${command}`, {
    appName: info.appName,
    timeoutMs: 10_000,
  });
  // Transport changes land asynchronously; a short settle keeps the read-back honest.
  await delay(250);
  return readNowPlaying(app);
}

export function playPause(preferred?: MediaAppId): Promise<NowPlaying> {
  return transport("playpause", preferred);
}

export function nextTrack(preferred?: MediaAppId): Promise<NowPlaying> {
  return transport("next track", preferred);
}

export function previousTrack(preferred?: MediaAppId): Promise<NowPlaying> {
  return transport("previous track", preferred);
}

export interface VolumeResult {
  app: MediaAppId;
  volume: number;
}

/** Sets the *app's* playback volume (0-100), which is independent of the system output volume. */
export async function setPlaybackVolume(level: number, preferred?: MediaAppId): Promise<VolumeResult> {
  const clamped = Math.max(0, Math.min(100, Math.round(level)));
  const app = await resolveActiveMediaApp(preferred);
  const info = MEDIA_APPS[app];
  const target = quoteAppleScriptString(info.appName);
  const output = await runAppleScript(
    [`tell application ${target}`, `  set sound volume to ${clamped}`, `  return sound volume as text`, `end tell`].join(
      "\n",
    ),
    { appName: info.appName, timeoutMs: 10_000 },
  );
  const readBack = Number.parseInt(output, 10);
  return { app, volume: Number.isFinite(readBack) ? readBack : clamped };
}

/** Builds the AppleScript that searches the local Music library and plays the first hit. */
export function musicSearchScript(query: string): string {
  const literal = quoteAppleScriptString(query);
  return [
    `tell application "Music"`,
    `  set theResults to (search library playlist 1 for ${literal})`,
    `  if theResults is {} then return "NO_RESULTS"`,
    `  set theItem to item 1 of theResults`,
    `  play theItem`,
    `  return (name of theItem as text)`,
    `end tell`,
  ].join("\n");
}

/**
 * Spotify's Mac client no longer exposes a scriptable search, so the URL scheme is
 * the only path that works across current builds.
 */
export function buildSpotifySearchUrl(query: string): string {
  return `spotify:search:${encodeURIComponent(query.trim())}`;
}

export interface PlaySearchResult {
  app: MediaAppId;
  query: string;
  /** True only when a read-back confirmed the app is actually playing. */
  started: boolean;
  /** The item the search actually matched, when the app told us. */
  matched?: string;
  nowPlaying: NowPlaying;
  note?: string;
}

/** Polls now-playing until the app reports playback, so success is observed rather than assumed. */
async function waitForPlayback(app: MediaAppId, attempts = 8, intervalMs = 400): Promise<NowPlaying> {
  let latest = await readNowPlaying(app);
  for (let attempt = 0; attempt < attempts && latest.state !== "playing"; attempt += 1) {
    await delay(intervalMs);
    latest = await readNowPlaying(app);
  }
  return latest;
}

export async function playSearch(query: string, preferred?: MediaAppId): Promise<PlaySearchResult> {
  const trimmed = query.trim();
  if (trimmed.length === 0) {
    throw new ActuatorError("A search query is required to start playback.", "invalid_input");
  }
  const app = await resolveMediaAppForPlayback(preferred);
  return app === "spotify" ? playSearchOnSpotify(trimmed) : playSearchOnMusic(trimmed);
}

async function playSearchOnMusic(query: string): Promise<PlaySearchResult> {
  const result = await tryAppleScript(musicSearchScript(query), { appName: "Music", timeoutMs: 25_000 });
  if (!result.ok) {
    throw new ActuatorError(result.failure.message, result.failure.code);
  }
  if (result.output === "NO_RESULTS") {
    const nowPlaying = await readNowPlaying("music");
    return {
      app: "music",
      query,
      started: false,
      nowPlaying,
      note: `Nothing in the local Apple Music library matched "${query}". Try a different title, or search in the Music app's catalog.`,
    };
  }
  const matched = result.output;
  const nowPlaying = await waitForPlayback("music");
  return {
    app: "music",
    query,
    started: nowPlaying.state === "playing",
    matched,
    nowPlaying,
    ...(nowPlaying.state === "playing"
      ? {}
      : {
          note:
            `Music matched "${matched}" for "${query}" but never started playing. The track's file is ` +
            `probably missing from the library or not available offline — tell the user rather than claiming success.`,
        }),
  };
}

async function playSearchOnSpotify(query: string): Promise<PlaySearchResult> {
  const url = buildSpotifySearchUrl(query);
  const opened = await run("open", [url], { timeoutMs: 10_000 });
  if (opened.exitCode !== 0) {
    throw new ActuatorError(
      `Could not hand "${query}" to Spotify via ${url}. Spotify may not be installed on this Mac.`,
      "app_not_installed",
    );
  }
  const nowPlaying = await waitForPlayback("spotify");
  if (nowPlaying.state === "playing") {
    return { app: "spotify", query, started: true, nowPlaying };
  }
  return {
    app: "spotify",
    query,
    started: false,
    nowPlaying,
    note:
      `Spotify was opened on the search results for "${query}" but did not start playing on its own. ` +
      `Spotify's Mac client exposes no scriptable search, so the user may need to pick a result — ` +
      `media.play_pause will then start it.`,
  };
}
