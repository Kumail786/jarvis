# 3. One capability surface, two platform backends

Date: 2026-08-16

Status: Accepted

## Context

Jarvis was macOS-only by construction, not by accident. The whole value of the capability
ladder is that a request lands on the fastest rung that works, and every rung below the
browser was a macOS mechanism: AppleScript for media and notes, `open -a` for launching,
Shortcuts for user automations, Peekaboo for GUI control, Keychain for secrets, `zsh` for the
shell escape hatch. "Support Windows" therefore could not mean a compatibility shim. It meant
answering, per rung, what Windows actually offers — and being willing to say "nothing" when
that was the truth.

The constraint that shaped everything: whatever the Windows backend was, it had to install
with no more friction than `pnpm install`. A local assistant that needs a signed binary
downloaded before it can move a window is an assistant that does not get installed.

## Decision

**The capability registry is the platform boundary.** `createActuatorCapabilities()` and
`createComputerCapabilities()` return a different set on each platform, and everything above
them — the agent, the fast-path router, the permission policy, the dashboard — is unchanged
and unaware. A capability that cannot exist on a platform is not registered, rather than
registered and stubbed. The registry already existed to tell the agent what this machine can
do; that is exactly the question a port raises.

**The Windows GUI backend speaks Peekaboo's protocol.** `packages/computer/scripts/jarvis-automation.ps1`
takes the same subcommands (`app list`, `window focus --app X`, `see --path P`, `click`,
`type`, `press`) and returns the same `{success, data, error}` JSON envelope. Peekaboo is a
third-party binary whose interface we do not control, so the new component adapts to the old
one. The result is that `apps-windows.ts` and `interaction.ts` — the modules the capabilities
are built from — needed a one-line import change and nothing else.

**PowerShell, not a compiled helper.** A Rust or C# binary would be faster and far nicer to
write than 1,300 lines of PowerShell hosting C#. It would also need building, shipping, and
code-signing per architecture before anyone could run `jarvis setup`. Windows PowerShell 5.1
is on every supported Windows, and the ~250ms process startup is paid only on the GUI tier,
which the agent is instructed to treat as a last resort anyway.

**Windows PowerShell 5.1 specifically, not PowerShell 7.** 5.1 is guaranteed present, and it
still has the implicit WinRT projection that `Windows.Media.Control` (now-playing) and the
Task Scheduler cmdlets are reached through. PowerShell 7 dropped that projection.

### What each rung became

| Rung | macOS | Windows |
| --- | --- | --- |
| Media transport / now-playing | AppleScript per app (Music, Spotify) | System Media Transport Controls |
| Per-app volume | `sound volume` via AppleScript | `ISimpleAudioVolume` (the Volume Mixer) |
| System volume | `osascript set volume` | `IAudioEndpointVolume` (Core Audio) |
| Launch app by name | `open -a` | Start-menu index, then shortcuts, then PATH |
| Open URL / scheme | `open` | `Start-Process` |
| User automations | Shortcuts.app | *nothing — not registered* |
| Notes | Notes.app | Markdown files in `Documents\Jarvis Notes` |
| Reminders | Reminders.app | Task Scheduler entry that pops an alert |
| GUI control | Peekaboo | the PowerShell host (Win32 + UI Automation) |
| Secrets | Keychain | Credential Manager (`advapi32` Cred\*) |
| Shell | `zsh -lc` | `powershell.exe -Command` |
| Trash | `~/.Trash` | Recycle Bin via `FileSystem.DeleteFile` |
| Daemon token file | mode `0600` | single-user ACL via `icacls` |

Windows gained one thing macOS does not have: because SMTC is an OS-level session API rather
than per-app scripting, `media.now_playing` and the transport controls work with *any* player
— Spotify, a YouTube tab, VLC — instead of a hardcoded pair.

## Consequences

**Capability ids lost their `mac.` prefix.** `mac.window.focus` became `desktop.window.focus`.
Renaming was not cosmetic: the agent is told to prefer capabilities over driving the UI, and a
tool named `mac.*` on a Windows machine invites it to conclude the tool does not apply. The
cost is that standing "always allow" rules keyed to the old ids no longer match and will be
asked once more; almost all of these capabilities are auto-approved anyway.

**Shortcuts has no Windows counterpart and is simply absent.** Registering a `shortcuts.list`
that always returned `[]` would have kept the id list uniform and taught the agent to keep
asking a question with no answer. An unregistered capability is the registry working.

**Notes and reminders are Jarvis-shaped on Windows, and say so.** There is no scriptable notes
app to integrate with, so notes are plain Markdown files in Documents and reminders are real
Task Scheduler entries under a `\Jarvis\` folder. Both were chosen to be things the user can
find, edit, and delete without Jarvis running — the capability descriptions state where things
go, so the assistant can tell them.

**The GUI tier is not invisible on Windows.** macOS has cua-driver, which delivers input to a
chosen window without moving the cursor or stealing focus, and the system prompt tells the
agent it can work alongside the user. The Windows host drives the real cursor, so the prompt
says the opposite: announce it, be quick, give control back. Clicking by element name (via UI
Automation's Invoke pattern) does reach the control directly without touching the pointer, and
the agent is told to prefer it.

**Two bugs worth recording, because both look like something else.**

*Injected text collapsing.* Windows resolves an injected `KEYEVENTF_UNICODE` event to a
character when the target thread translates it, not when it is posted. Typing faster than the
target pumps its message queue makes every pending event resolve to the newest character, so
"brown fox" arrives as "nnnnn jjj" — it reads as dropped keystrokes and is really collapsed
ones. Correct injection needs ~40ms per character, which is 25 characters a second. So `type`
pastes by default (atomic, instant, immune to the whole problem) and saves and restores the
clipboard around it; keystroke injection remains available for targets where Ctrl+V is not
paste.

*The automation host must stay pure ASCII.* Windows PowerShell decodes a BOM-less `.ps1` as
the system ANSI code page. A UTF-8 em dash arrives as three cp1252 characters, one of which is
a curly quote — and PowerShell's tokenizer accepts curly quotes as string delimiters. One em
dash in a comment silently opens a string and the file fails to parse eighty lines later,
pointing at innocent code. A BOM also fixes it, but a BOM is invisible and easy for tooling to
strip. Text flowing *through* the script is unaffected: it arrives base64-encoded and is
decoded as UTF-8 explicitly.

**No dependency needs a compiler now, on either platform.** `better-sqlite3` ≥13 ships prebuilt
binaries for darwin/linux/win32 and loads them through `node-gyp-build`, but pnpm's
`onlyBuiltDependencies: ["better-sqlite3"]` made it infer `node-gyp rebuild` from the package's
`binding.gyp` and demand a full C++ toolchain — Xcode on macOS, Visual Studio Build Tools on
Windows — to produce a binary already in the tarball. Removing it from that list dropped the
Xcode requirement from the macOS install too.
