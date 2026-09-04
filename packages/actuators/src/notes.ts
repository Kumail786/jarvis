import { isWindows } from "@jarvis/shared";
import { escapeHtml, quoteAppleScriptString, tryAppleScript } from "./applescript.js";
import { ActuatorError } from "./exec.js";
import { createNote as createNoteWindows } from "./notes-win32.js";

export { notesDirectory, slugifyTitle } from "./notes-win32.js";

/**
 * Notes.app stores note bodies as HTML and derives the displayed title from the
 * first line, so the title is emitted as a heading *and* set as the `name`
 * property — that combination renders correctly on every macOS version we can test.
 */
export function buildNoteHtml(title: string, body: string): string {
  const heading = `<div><h1>${escapeHtml(title)}</h1></div>`;
  const paragraphs = body
    .split(/\r?\n/)
    .map((line) => `<div>${escapeHtml(line)}</div>`)
    .join("");
  return `${heading}${paragraphs}`;
}

/** Builds the AppleScript that creates a note, falling back to the default folder. */
export function createNoteScript(title: string, body: string): string {
  const nameLiteral = quoteAppleScriptString(title);
  const bodyLiteral = quoteAppleScriptString(buildNoteHtml(title, body));
  return [
    `tell application "Notes"`,
    `  set theProps to {name:${nameLiteral}, body:${bodyLiteral}}`,
    `  try`,
    `    set theNote to make new note at folder "Notes" with properties theProps`,
    `  on error`,
    `    set theNote to make new note with properties theProps`,
    `  end try`,
    `  return (id of theNote as text)`,
    `end tell`,
  ].join("\n");
}

export interface CreateNoteResult {
  title: string;
  noteId: string;
}

export async function createNote(title: string, body: string): Promise<CreateNoteResult> {
  const trimmedTitle = title.trim();
  if (trimmedTitle.length === 0) {
    throw new ActuatorError("A note title is required.", "invalid_input");
  }
  if (isWindows()) return createNoteWindows(trimmedTitle, body);

  const result = await tryAppleScript(createNoteScript(trimmedTitle, body), {
    appName: "Notes",
    timeoutMs: 30_000,
  });
  if (!result.ok) {
    throw new ActuatorError(result.failure.message, result.failure.code);
  }
  return { title: trimmedTitle, noteId: result.output };
}
