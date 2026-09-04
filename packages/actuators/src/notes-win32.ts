import { mkdir, readdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * Windows has no scriptable notes app.
 *
 * Sticky Notes has no automation surface at all, and OneNote's is a COM interface that only
 * exists if Office is installed — neither can be relied on. So notes are written as plain
 * Markdown files in a folder under Documents, and the created path is returned so the
 * assistant can tell the user exactly where the note went.
 *
 * This is deliberately a visible folder of ordinary files rather than a database Jarvis
 * keeps to itself: a note the user cannot find, open, or sync without Jarvis running is not
 * really a note. Anything that indexes Documents — Windows Search, OneDrive, an editor —
 * picks these up for free.
 */
export function notesDirectory(): string {
  return join(homedir(), "Documents", "Jarvis Notes");
}

/** The characters Win32 rejects outright in a file name. */
const RESERVED_FILENAME_CHARS = new Set(["<", ">", ":", '"', "/", "\\", "|", "?", "*"]);

/**
 * Device names that cannot be a file's base name on Windows, at any extension. A note
 * titled "Con" would otherwise fail to save with a baffling permissions error.
 */
const RESERVED_DEVICE_NAMES = new Set([
  "con",
  "prn",
  "aux",
  "nul",
  "com1",
  "com2",
  "com3",
  "com4",
  "com5",
  "com6",
  "com7",
  "com8",
  "com9",
  "lpt1",
  "lpt2",
  "lpt3",
  "lpt4",
  "lpt5",
  "lpt6",
  "lpt7",
  "lpt8",
  "lpt9",
]);

/**
 * Turns a note title into a usable Windows file name.
 *
 * Written as an explicit character walk rather than a regex because the set to strip
 * includes every control character, and a regex expressing that has to contain control
 * characters — which is both unreadable and exactly what `no-control-regex` exists to stop.
 * Comparing code points says what is meant.
 */
export function slugifyTitle(title: string): string {
  let cleaned = "";
  for (const character of title) {
    const code = character.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f || RESERVED_FILENAME_CHARS.has(character)) {
      cleaned += " ";
    } else {
      cleaned += character;
    }
  }

  // Windows also rejects a trailing dot or space, and Explorer silently trims them.
  const collapsed = cleaned.replace(/\s+/g, " ").trim().slice(0, 80).replace(/[. ]+$/, "").trim();
  if (collapsed.length === 0) return "Note";
  if (RESERVED_DEVICE_NAMES.has(collapsed.toLowerCase())) return `${collapsed} note`;
  return collapsed;
}

export interface CreateNoteResult {
  title: string;
  noteId: string;
}

export async function createNote(title: string, body: string): Promise<CreateNoteResult> {
  const directory = notesDirectory();
  await mkdir(directory, { recursive: true });

  const base = slugifyTitle(title);
  let fileName = `${base}.md`;
  // Two notes called "Ideas" should both survive rather than one overwriting the other.
  const existing = new Set(await readdir(directory).catch(() => [] as string[]));
  let suffix = 2;
  while (existing.has(fileName)) {
    fileName = `${base} (${suffix}).md`;
    suffix += 1;
  }

  const path = join(directory, fileName);
  const contents = `# ${title}\n\n${body}\n`;
  await writeFile(path, contents, "utf8");
  return { title, noteId: path };
}
