/**
 * The platform-neutral shape of "what is playing".
 *
 * `app` is a plain string rather than a closed union because the two backends know different
 * things: macOS drives a fixed pair of apps through their AppleScript dictionaries, while
 * Windows asks the OS which app currently owns the media session and gets whatever is there.
 */
export type PlayerState = "playing" | "paused" | "stopped" | "not_running";

export interface NowPlaying {
  app: string | null;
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

export interface NowPlayingReport extends NowPlaying {
  /** Present when the answer is degraded, e.g. nothing is open or the app refused to answer. */
  note?: string;
}

export interface PlaySearchResult {
  app: string;
  query: string;
  /** True only when a read-back confirmed the app is actually playing. */
  started: boolean;
  /** The item the search actually matched, when the app told us. */
  matched?: string;
  nowPlaying: NowPlaying;
  note?: string;
}

export interface VolumeResult {
  app: string;
  volume: number;
}

/** A PowerShell single-quoted literal: only `'` is special inside one, doubled to escape. */
export function psLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}
