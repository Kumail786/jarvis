import { isWindows } from "@jarvis/shared";
import { openUrl } from "./apps.js";
import { ActuatorError, delay } from "./exec.js";
import * as darwin from "./media-darwin.js";
import * as win32 from "./media-win32.js";
import {
  NOT_PLAYING,
  type NowPlaying,
  type NowPlayingReport,
  type PlaySearchResult,
  type VolumeResult,
} from "./media-types.js";

export * from "./media-types.js";
// The AppleScript builders and parsers stay reachable: they are pure, they are what the
// test suite pins the escaping rules with, and they are meaningful on any platform even
// though only macOS runs them.
export {
  MEDIA_APPS,
  buildSpotifySearchUrl,
  musicSearchScript,
  normalizePlayerState,
  nowPlayingScript,
  parseNowPlayingOutput,
  type MediaAppId,
  type MediaAppInfo,
} from "./media-darwin.js";
export { friendlyAppName, normalizeSmtcStatus } from "./media-win32.js";

/**
 * Which players the `app` argument may name — and it is a different set per platform,
 * because the two backends reach media in fundamentally different ways.
 *
 * macOS drives Apple Music and Spotify individually through their AppleScript dictionaries,
 * so the list is exactly those two and nothing else can be added without new code. Windows
 * asks the OS which app owns the media session, so it works with any player; "system" means
 * whatever is currently playing, and "spotify" narrows to Spotify when several things are.
 */
export const MEDIA_APP_IDS: readonly [string, ...string[]] = isWindows()
  ? ["system", "spotify"]
  : ["music", "spotify"];

export function playPause(app?: string): Promise<NowPlaying> {
  return isWindows() ? win32.playPause(app) : darwin.playPause(app as darwin.MediaAppId | undefined);
}

export function nextTrack(app?: string): Promise<NowPlaying> {
  return isWindows() ? win32.nextTrack(app) : darwin.nextTrack(app as darwin.MediaAppId | undefined);
}

export function previousTrack(app?: string): Promise<NowPlaying> {
  return isWindows() ? win32.previousTrack(app) : darwin.previousTrack(app as darwin.MediaAppId | undefined);
}

export async function getNowPlaying(app?: string): Promise<NowPlayingReport> {
  if (!isWindows()) return darwin.getNowPlaying(app as darwin.MediaAppId | undefined);

  const state = await win32.readNowPlaying(app);
  if (state.state === "not_running") {
    return {
      ...NOT_PLAYING,
      note: app
        ? `${app} is not playing anything right now.`
        : "Nothing on this PC is playing media at the moment.",
    };
  }
  if (state.track === null) {
    return { ...state, note: `${state.app ?? "The player"} is open but not playing anything.` };
  }
  return state;
}

/**
 * Sets one app's playback volume, leaving the rest of the machine alone.
 *
 * On Windows the target has to be named as a process, and when the caller did not name one
 * the app that currently owns the media session is the only sensible answer — "turn the
 * music down" means the thing making the music.
 */
export async function setPlaybackVolume(level: number, app?: string): Promise<VolumeResult> {
  if (!isWindows()) return darwin.setPlaybackVolume(level, app as darwin.MediaAppId | undefined);

  let target = app && app !== "system" ? app : undefined;
  if (target === undefined) {
    const current = await win32.readNowPlaying(undefined);
    if (current.app === null) {
      throw new ActuatorError(
        "Nothing is playing, so there is no app whose volume to change. Use system.volume.set for the whole PC.",
        "no_media_app",
      );
    }
    target = current.app;
  }
  const applied = await win32.setPlaybackVolume(level, target);
  return { app: target, volume: applied };
}

/**
 * Searches for music and starts it playing.
 *
 * Windows has no scriptable local library the way Apple Music does, so this is the Spotify
 * URL-scheme path only — which is the same path macOS already takes for Spotify, and for the
 * same reason: the desktop client exposes no scriptable search on either platform. Whether
 * playback actually began is read back from the media session rather than assumed, so a
 * search that only opened a results page reports `started: false` instead of claiming
 * success.
 */
export async function playSearch(query: string, app?: string): Promise<PlaySearchResult> {
  const trimmed = query.trim();
  if (trimmed.length === 0) {
    throw new ActuatorError("A search query is required to start playback.", "invalid_input");
  }
  if (!isWindows()) return darwin.playSearch(trimmed, app as darwin.MediaAppId | undefined);

  const url = darwin.buildSpotifySearchUrl(trimmed);
  try {
    await openUrl(url);
  } catch (error) {
    throw new ActuatorError(
      `Could not hand "${trimmed}" to Spotify. It does not look like Spotify is installed on this PC — ` +
        `install it, or ask for something already open.`,
      error instanceof ActuatorError ? error.code : "app_not_installed",
    );
  }

  // Spotify has to start, resolve the search, and register a media session; polling for that
  // is the only way to tell "it worked" from "it opened a search page and stopped".
  let nowPlaying = await win32.readNowPlaying("spotify");
  for (let attempt = 0; attempt < 10 && nowPlaying.state !== "playing"; attempt += 1) {
    await delay(500);
    nowPlaying = await win32.readNowPlaying("spotify");
  }

  if (nowPlaying.state === "playing") {
    return { app: "spotify", query: trimmed, started: true, nowPlaying };
  }
  return {
    app: "spotify",
    query: trimmed,
    started: false,
    nowPlaying,
    note:
      `Spotify was opened on the search results for "${trimmed}" but did not start playing on its own. ` +
      `Spotify's desktop client exposes no scriptable search, so the user may need to pick a result — ` +
      `media.play_pause will then start it.`,
  };
}
