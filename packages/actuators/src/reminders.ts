import { isWindows } from "@jarvis/shared";
import { quoteAppleScriptString, tryAppleScript } from "./applescript.js";
import { ActuatorError } from "./exec.js";
import { createReminder as createReminderWindows } from "./reminders-win32.js";

export { taskNameFor } from "./reminders-win32.js";

/**
 * AppleScript has no way to parse an ISO 8601 string, so a due date is assembled
 * component-by-component from `current date`. `day` is reset to 1 first: without
 * that, setting the month while `day` is 31 rolls the date into the next month.
 *
 * Pure and deterministic, so the statement order is unit-testable.
 */
export function appleScriptDateStatements(variable: string, date: Date): string[] {
  return [
    `set ${variable} to current date`,
    `set day of ${variable} to 1`,
    `set year of ${variable} to ${date.getFullYear()}`,
    `set month of ${variable} to ${date.getMonth() + 1}`,
    `set day of ${variable} to ${date.getDate()}`,
    `set hours of ${variable} to ${date.getHours()}`,
    `set minutes of ${variable} to ${date.getMinutes()}`,
    `set seconds of ${variable} to ${date.getSeconds()}`,
  ];
}

/** Parses an ISO 8601 due date, rejecting anything Date can't make sense of. */
export function parseDueDate(iso: string): Date {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) {
    throw new ActuatorError(
      `"${iso}" is not a valid ISO 8601 date. Use a form like 2026-08-13T09:00:00 or 2026-08-13.`,
      "invalid_input",
    );
  }
  return parsed;
}

/** Builds the AppleScript that adds a reminder to the default list. */
export function createReminderScript(title: string, dueDate?: Date): string {
  const nameLiteral = quoteAppleScriptString(title);
  const lines = [`tell application "Reminders"`];
  if (dueDate !== undefined) {
    for (const statement of appleScriptDateStatements("theDue", dueDate)) {
      lines.push(`  ${statement}`);
    }
    lines.push(`  set theReminder to make new reminder with properties {name:${nameLiteral}, due date:theDue}`);
  } else {
    lines.push(`  set theReminder to make new reminder with properties {name:${nameLiteral}}`);
  }
  lines.push(`  return (id of theReminder as text)`, `end tell`);
  return lines.join("\n");
}

export interface CreateReminderResult {
  title: string;
  reminderId: string;
  dueDate?: string;
}

export async function createReminder(title: string, dueDateIso?: string): Promise<CreateReminderResult> {
  const trimmedTitle = title.trim();
  if (trimmedTitle.length === 0) {
    throw new ActuatorError("A reminder title is required.", "invalid_input");
  }
  const dueDate = dueDateIso !== undefined ? parseDueDate(dueDateIso) : undefined;
  if (isWindows()) return createReminderWindows(trimmedTitle, dueDate);

  const result = await tryAppleScript(createReminderScript(trimmedTitle, dueDate), {
    appName: "Reminders",
    timeoutMs: 30_000,
  });
  if (!result.ok) {
    throw new ActuatorError(result.failure.message, result.failure.code);
  }
  return {
    title: trimmedTitle,
    reminderId: result.output,
    ...(dueDate !== undefined ? { dueDate: dueDate.toISOString() } : {}),
  };
}
