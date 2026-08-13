import { z } from "zod";
import type { Capability } from "@jarvis/core";
import { openApp, openUrl } from "./apps.js";
import {
  getNowPlaying,
  nextTrack,
  playPause,
  playSearch,
  previousTrack,
  setPlaybackVolume,
  MEDIA_APP_IDS,
} from "./media.js";
import { createNote } from "./notes.js";
import { createReminder } from "./reminders.js";
import { listShortcuts, runShortcut } from "./shortcuts.js";

function capability<TInput, TOutput>(def: Capability<TInput, TOutput>): Capability<TInput, TOutput> {
  return def;
}

const mediaAppSchema = z.enum(MEDIA_APP_IDS);

const nowPlayingSchema = z.object({
  app: z.enum(MEDIA_APP_IDS).nullable(),
  track: z.string().nullable(),
  artist: z.string().nullable(),
  album: z.string().nullable(),
  state: z.enum(["playing", "paused", "stopped", "not_running"]),
  note: z.string().optional(),
});

/**
 * Tier-1 actuators: direct macOS scripting for the handful of things a user asks for
 * constantly. Each of these replaces a screenshot-and-click loop that would otherwise
 * cost tens of seconds, so the descriptions tell the model *when* to reach for them
 * rather than merely what they do.
 */
export function createActuatorCapabilities(): Capability[] {
  return [
    capability({
      id: "media.play_pause",
      name: "Play or pause music",
      description:
        "Toggles play/pause in whichever of Apple Music or Spotify is currently running. Use this instead of taking " +
        "screenshots and clicking when the user says pause, resume, play, stop the music, or 'shut it off'. Returns " +
        "what is playing afterwards.",
      provider: "osascript",
      riskLevel: "local_modification",
      inputSchema: z.object({ app: mediaAppSchema.optional() }),
      outputSchema: nowPlayingSchema,
      execute: ({ app }) => playPause(app),
    }),
    capability({
      id: "media.next",
      name: "Skip to next track",
      description:
        "Skips to the next track in the running music app. Use this whenever the user says next, skip, or 'I don't " +
        "like this song' — never drive the player's UI with clicks for this. Returns the track it landed on.",
      provider: "osascript",
      riskLevel: "local_modification",
      inputSchema: z.object({ app: mediaAppSchema.optional() }),
      outputSchema: nowPlayingSchema,
      execute: ({ app }) => nextTrack(app),
    }),
    capability({
      id: "media.previous",
      name: "Go to previous track",
      description:
        "Goes back to the previous track in the running music app. Use this when the user says previous, go back, or " +
        "'play that again'. Returns the track it landed on.",
      provider: "osascript",
      riskLevel: "local_modification",
      inputSchema: z.object({ app: mediaAppSchema.optional() }),
      outputSchema: nowPlayingSchema,
      execute: ({ app }) => previousTrack(app),
    }),
    capability({
      id: "media.now_playing",
      name: "Read what is playing",
      description:
        "Reads the current track, artist, album, and player state from Apple Music or Spotify. Use this to answer " +
        "'what's this song?', 'who is this?', or 'is anything playing?' — it is far faster and more reliable than " +
        "screenshotting the player. Returns state 'not_running' when neither app is open.",
      provider: "osascript",
      riskLevel: "read_safe",
      inputSchema: z.object({ app: mediaAppSchema.optional() }),
      outputSchema: nowPlayingSchema,
      execute: ({ app }) => getNowPlaying(app),
    }),
    capability({
      id: "media.play_search",
      name: "Search and play music",
      description:
        "Searches for music and starts playing it. Use this when the user names something to hear — 'play Rumours', " +
        "'put on some Miles Davis'. Apple Music is searched via AppleScript over the local library; Spotify is driven " +
        "through its spotify: URL scheme because recent Spotify builds have no scriptable search. The result reports " +
        "what actually started playing, verified by reading the player back, so check `started` before telling the " +
        "user it worked.",
      provider: "osascript",
      riskLevel: "local_modification",
      inputSchema: z.object({ query: z.string().min(1), app: mediaAppSchema.optional() }),
      outputSchema: z.object({
        app: mediaAppSchema,
        query: z.string(),
        started: z.boolean(),
        matched: z.string().optional(),
        nowPlaying: nowPlayingSchema,
        note: z.string().optional(),
      }),
      execute: ({ query, app }) => playSearch(query, app),
    }),
    capability({
      id: "media.set_volume",
      name: "Set music app volume",
      description:
        "Sets the playback volume of the music app itself (0-100), leaving the Mac's system output volume alone. Use " +
        "this when the user wants the music louder or quieter without changing every other sound — for system-wide " +
        "volume use the system volume capability instead.",
      provider: "osascript",
      riskLevel: "local_modification",
      inputSchema: z.object({ level: z.number().min(0).max(100), app: mediaAppSchema.optional() }),
      outputSchema: z.object({ app: mediaAppSchema, volume: z.number() }),
      execute: ({ level, app }) => setPlaybackVolume(level, app),
    }),
    capability({
      id: "app.open",
      name: "Open application",
      description:
        "Launches or focuses a macOS app by name (e.g. 'Safari', 'Notes', 'Spotify'). Use this the moment the user " +
        "asks to open, launch, switch to, or bring up an app — do not hunt for its icon in the Dock with clicks.",
      provider: "open",
      riskLevel: "read_safe",
      inputSchema: z.object({ name: z.string().min(1) }),
      outputSchema: z.object({ app: z.string(), launched: z.literal(true) }),
      execute: ({ name }) => openApp(name),
    }),
    capability({
      id: "app.open_url",
      name: "Open URL",
      description:
        "Opens an https URL in the default browser, or an app URL scheme (spotify:, x-apple-reminderkit:, raycast:, " +
        "zoommtg:, …) in its owning app. Use this to jump straight to a page or a deep link instead of opening the " +
        "browser and typing in the address bar.",
      provider: "open",
      riskLevel: "read_safe",
      inputSchema: z.object({ url: z.string().min(1) }),
      outputSchema: z.object({ url: z.string(), scheme: z.string(), opened: z.literal(true) }),
      execute: ({ url }) => openUrl(url),
    }),
    capability({
      id: "shortcuts.list",
      name: "List Shortcuts",
      description:
        "Lists the names of every shortcut in the user's Shortcuts app. Use this before shortcuts.run to find the " +
        "exact name, and whenever the user refers to an automation you have not seen before — the user's own " +
        "shortcuts are usually the fastest way to do something bespoke.",
      provider: "shortcuts",
      riskLevel: "read_safe",
      inputSchema: z.object({}),
      outputSchema: z.object({ shortcuts: z.array(z.string()) }),
      execute: () => listShortcuts(),
    }),
    capability({
      id: "shortcuts.run",
      name: "Run a Shortcut",
      description:
        "Runs one of the user's Shortcuts by name, optionally passing text input, and returns whatever it outputs. " +
        "Use this when the user asks for something by the name of their own automation, or when a shortcut from " +
        "shortcuts.list clearly already does the requested task — it beats reconstructing the steps by hand.",
      provider: "shortcuts",
      riskLevel: "local_modification",
      inputSchema: z.object({ name: z.string().min(1), input: z.string().optional() }),
      outputSchema: z.object({ name: z.string(), output: z.string(), stderr: z.string().optional() }),
      execute: ({ name, input }) => runShortcut(name, input),
    }),
    capability({
      id: "notes.create",
      name: "Create a note",
      description:
        "Creates a new note in Notes.app with a title and body. Use this whenever the user says 'note that', 'write " +
        "this down', or 'save this for later' and no other destination was named — do not open Notes and type into " +
        "it with keystrokes.",
      provider: "osascript",
      riskLevel: "local_modification",
      inputSchema: z.object({ title: z.string().min(1), body: z.string() }),
      outputSchema: z.object({ title: z.string(), noteId: z.string() }),
      execute: ({ title, body }) => createNote(title, body),
    }),
    capability({
      id: "reminders.create",
      name: "Create a reminder",
      description:
        "Adds a reminder to the default list in Reminders.app, optionally with a due date. Use this whenever the user " +
        "says 'remind me to …', including with a time ('tomorrow at 9') — resolve the time to an ISO 8601 string " +
        "(e.g. 2026-08-14T09:00:00) and pass it as dueDate.",
      provider: "osascript",
      riskLevel: "local_modification",
      inputSchema: z.object({ title: z.string().min(1), dueDate: z.string().optional() }),
      outputSchema: z.object({ title: z.string(), reminderId: z.string(), dueDate: z.string().optional() }),
      execute: ({ title, dueDate }) => createReminder(title, dueDate),
    }),
  ];
}
