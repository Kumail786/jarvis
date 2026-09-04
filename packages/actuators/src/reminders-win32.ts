import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { runPowerShell } from "@jarvis/shared";
import { ActuatorError } from "./exec.js";
import { psLiteral } from "./media-types.js";
import { notesDirectory } from "./notes-win32.js";

/**
 * Windows has no Reminders.app, so a reminder is assembled from the two pieces Windows does
 * have: the Task Scheduler, which is a real alarm clock that survives reboots and logouts,
 * and a small script it runs to put the reminder on screen.
 *
 * A dated reminder becomes a scheduled task under a `\Jarvis\` folder, which means the user
 * can see, edit, and delete it in Task Scheduler without Jarvis's help — the same property
 * that makes the notes folder plain files. An undated one has nothing to schedule, so it is
 * appended to a Reminders.md list next to the notes.
 */
function alertScriptPath(): string {
  return join(homedir(), ".jarvis", "show-reminder.ps1");
}

/**
 * The script the scheduled task runs.
 *
 * A message box rather than a toast notification, chosen for reliability over polish. Toasts
 * from a script require borrowing another application's AppUserModelID, and Windows silently
 * drops the notification when that registration is not quite right — which fails in the worst
 * possible way for a reminder, by looking like it worked. `-TopMost` keeps the dialog in
 * front of whatever the user is doing, which is the entire point of a reminder.
 */
const ALERT_SCRIPT = `param([Parameter(Mandatory = $true)][string]$Text)
Add-Type -AssemblyName System.Windows.Forms
$form = New-Object System.Windows.Forms.Form
$form.TopMost = $true
[void][System.Windows.Forms.MessageBox]::Show($form, $Text, 'Jarvis reminder',
  [System.Windows.Forms.MessageBoxButtons]::OK,
  [System.Windows.Forms.MessageBoxIcon]::Information)
`;

async function ensureAlertScript(): Promise<string> {
  const path = alertScriptPath();
  await mkdir(join(homedir(), ".jarvis"), { recursive: true });
  await writeFile(path, ALERT_SCRIPT, "utf8");
  return path;
}

export interface CreateReminderResult {
  title: string;
  reminderId: string;
  dueDate?: string;
}

/** Task Scheduler names cannot contain the path separators it uses to build its tree. */
export function taskNameFor(title: string, when: Date): string {
  const stamp = when.toISOString().replace(/[:.]/g, "-");
  const safe = title.replace(/[\\/:*?"<>|]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);
  return `Jarvis\\${safe.length > 0 ? safe : "Reminder"} ${stamp}`;
}

async function scheduleReminder(title: string, dueDate: Date): Promise<CreateReminderResult> {
  const scriptPath = await ensureAlertScript();
  const taskName = taskNameFor(title, dueDate);

  // Local time, and formatted rather than passed as an ISO string: Register-ScheduledTask
  // interprets the trigger in the machine's timezone, so handing it a UTC instant would fire
  // the reminder hours out.
  const local =
    `${dueDate.getFullYear()}-${String(dueDate.getMonth() + 1).padStart(2, "0")}-` +
    `${String(dueDate.getDate()).padStart(2, "0")}T${String(dueDate.getHours()).padStart(2, "0")}:` +
    `${String(dueDate.getMinutes()).padStart(2, "0")}:${String(dueDate.getSeconds()).padStart(2, "0")}`;

  const script = `
$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument ('-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + ${psLiteral(scriptPath)} + '" -Text ' + [char]34 + ${psLiteral(title.replace(/"/g, "'"))} + [char]34)
$trigger = New-ScheduledTaskTrigger -Once -At ([datetime]::ParseExact(${psLiteral(local)}, 'yyyy-MM-ddTHH:mm:ss', $null))
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable
Register-ScheduledTask -TaskName ${psLiteral(taskName)} -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null
[Console]::Out.Write('scheduled')`;

  const result = await runPowerShell(script, { timeoutMs: 30_000 });
  if (result.exitCode !== 0) {
    const stderr = result.stderr.trim();
    if (/access is denied|privileges/i.test(stderr)) {
      throw new ActuatorError(
        "Windows would not let Jarvis create a scheduled task for this reminder. " +
          "Task Scheduler needs Jarvis to be running as the logged-in user.",
        "permission_denied",
      );
    }
    throw new ActuatorError(
      `Could not schedule the reminder: ${stderr.split("\n")[0] || "Task Scheduler returned an error."}`,
      "reminder_failed",
    );
  }

  return { title, reminderId: taskName, dueDate: dueDate.toISOString() };
}

async function appendToList(title: string): Promise<CreateReminderResult> {
  const directory = notesDirectory();
  await mkdir(directory, { recursive: true });
  const path = join(directory, "Reminders.md");
  await appendFile(path, `- [ ] ${title}\n`, "utf8");
  return { title, reminderId: path };
}

export function createReminder(title: string, dueDate?: Date): Promise<CreateReminderResult> {
  return dueDate !== undefined ? scheduleReminder(title, dueDate) : appendToList(title);
}
