#Requires -Version 5.1
<#
  Jarvis's Windows automation backend - the counterpart to Peekaboo on macOS.

  Deliberately speaks Peekaboo's wire protocol rather than a shape of its own: one
  positional command, dash-flags for options, and a `{success, data, error}` JSON envelope
  on stdout with exit 1 on failure. Everything above packages/computer/src/automation.ts
  (apps-windows.ts, interaction.ts, and every capability built on them) is therefore
  platform-agnostic and untouched by the port.

  Why PowerShell and not a compiled helper: it is already on every Windows machine. A Rust
  or C# binary would be faster and nicer to write, but it would need to be built, shipped,
  and code-signed per architecture before a user could run `jarvis setup` - which is the
  kind of install friction that stops a local assistant from being installed at all. The
  cost is ~250ms of process + JIT startup per call, paid only on the GUI tier, which the
  agent is instructed to treat as a last resort anyway.

  Invoked as: powershell.exe -File jarvis-automation.ps1 -Payload <base64 utf8 json>
  where the JSON is {"argv": ["window", "focus", "--app", "Notepad"]}. Arguments arrive
  base64-encoded because a window title is arbitrary user text - quotes, ampersands,
  newlines, Urdu - and threading that through argv quoting on top of PowerShell's own
  parameter binding is a source of bugs with no upside.

  THIS FILE MUST STAY PURE ASCII. Windows PowerShell 5.1 decodes a .ps1 with no byte-order
  mark as the system ANSI code page, not UTF-8, so a UTF-8 em dash arrives as three cp1252
  characters - one of which is a curly quote. PowerShell's tokenizer accepts curly quotes
  as string delimiters, so a single em dash in a comment silently opens a string and the
  file fails to parse tens of lines later, with errors pointing at innocent code. A BOM
  would also fix it, but a BOM is invisible and easy for tooling to strip; staying ASCII
  cannot be undone by accident. Text that *flows through* this script is unaffected - it
  arrives as base64 and is decoded as UTF-8 explicitly, so typing Urdu works fine.
#>
param(
  [Parameter(Mandatory = $true)]
  [string]$Payload
)

$ErrorActionPreference = 'Stop'
$OutputEncoding = [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false

# ---------------------------------------------------------------------------
# Envelope
# ---------------------------------------------------------------------------

function Write-Envelope {
  param($Data, $ErrorMessage, $ErrorCode)
  if ($null -ne $ErrorMessage) {
    $envelope = @{ success = $false; data = $null; error = @{ message = [string]$ErrorMessage; code = [string]$ErrorCode } }
  } else {
    $envelope = @{ success = $true; data = $Data }
  }
  # Depth 8: window bounds nest three deep, and the default of 2 silently replaces
  # anything deeper with a type name - which reads as a working call returning garbage.
  [Console]::Out.Write(($envelope | ConvertTo-Json -Depth 8 -Compress))
}

function Fail {
  param([string]$Message, [string]$Code = 'automation_failed')
  Write-Envelope -ErrorMessage $Message -ErrorCode $Code
  exit 1
}

# ---------------------------------------------------------------------------
# Native surface
# ---------------------------------------------------------------------------

<#
  The C# below is deliberately C# 5: Add-Type on Windows PowerShell 5.1 compiles through the
  .NET Framework CodeDom provider, which predates `out _` discards, string interpolation, and
  expression-bodied members. Using any of them fails at compile time with a syntax error
  pointing into generated code, which is a miserable thing to debug.

  It is also compiled once and cached to disk, rather than on every invocation.

  That was worth 418 of the 568ms each GUI call used to cost - measured, not estimated.
  Every call is a fresh process, so an in-memory type cache buys nothing; what works is
  emitting the assembly to a .dll next to the Jarvis data directory and loading that
  instead, which turns a compile into a file load. The cache is keyed on a hash of this
  script's own text, so editing the C# below invalidates it automatically and there is no
  stale-cache failure mode to remember.
#>
<#
  Where to keep the compiled assembly.

  Every candidate is checked for emptiness before use, and a null result disables caching
  rather than failing. That is not defensive padding: `Join-Path $null 'x'` throws
  "Cannot bind argument to parameter 'Path' because it is null", and LOCALAPPDATA is genuinely
  absent in some contexts - it was missing inside a Vitest worker's child process, which
  turned a pure speed optimisation into every GUI capability failing outright. A cache must
  never be able to break the thing it is caching.
#>
function Resolve-CacheDir {
  foreach ($base in @($env:LOCALAPPDATA, $env:TEMP, $env:TMP, $env:USERPROFILE)) {
    if (-not [string]::IsNullOrWhiteSpace($base)) {
      return (Join-Path $base 'Jarvis\automation-cache')
    }
  }
  return $null
}

$script:CacheDir = Resolve-CacheDir
$script:CachedDll = $null

if ($null -ne $script:CacheDir) {
  $sourceHash = 'nohash'
  try {
    $sha = [System.Security.Cryptography.SHA256]::Create()
    $bytes = [System.IO.File]::ReadAllBytes($PSCommandPath)
    $sourceHash = [BitConverter]::ToString($sha.ComputeHash($bytes)).Replace('-', '').Substring(0, 16)
  } catch {
    $sourceHash = 'nohash'
  }
  $script:CachedDll = Join-Path $script:CacheDir ("JarvisAutomation-" + $sourceHash + ".dll")
}

$loadedFromCache = $false
if (($null -ne $script:CachedDll) -and (Test-Path $script:CachedDll)) {
  try {
    Add-Type -Path $script:CachedDll
    $loadedFromCache = $true
  } catch {
    # A truncated or half-written dll (a previous run killed mid-write) just means compile
    # again; it must never be a hard failure.
    $loadedFromCache = $false
  }
}

$JarvisCSharp = @'
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

public class JarvisWindow {
  public IntPtr Handle;
  public string Title;
  public string AppName;
  public int Pid;
  public int X;
  public int Y;
  public int Width;
  public int Height;
  public bool IsMinimized;
  public bool IsForeground;
}

public static class JarvisWin {
  // -- window / process --
  private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

  [DllImport("user32.dll")] private static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowTextLength(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr h, StringBuilder buf, int max);
  [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] private static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] private static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] private static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] private static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] private static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] private static extern bool AttachThreadInput(uint from, uint to, bool attach);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowLong(IntPtr h, int index);
  [DllImport("user32.dll")] private static extern IntPtr GetAncestor(IntPtr h, uint flags);
  [DllImport("kernel32.dll")] private static extern uint GetCurrentThreadId();
  [DllImport("dwmapi.dll")] private static extern int DwmGetWindowAttribute(IntPtr h, int attr, out int val, int size);

  [StructLayout(LayoutKind.Sequential)]
  public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }

  private const int GWL_EXSTYLE = -20;
  private const int WS_EX_TOOLWINDOW = 0x00000080;
  private const int WS_EX_NOACTIVATE = 0x08000000;
  private const uint GA_ROOT = 2;
  private const int DWMWA_CLOAKED = 14;
  private const uint WM_CLOSE = 0x0010;
  private const uint SWP_NOZORDER = 0x0004;
  private const uint SWP_NOSIZE = 0x0001;
  private const uint SWP_NOMOVE = 0x0002;
  private const uint SWP_NOACTIVATE = 0x0010;

  public const int SW_HIDE = 0;
  public const int SW_SHOWNORMAL = 1;
  public const int SW_SHOWMINIMIZED = 2;
  public const int SW_MAXIMIZE = 3;
  public const int SW_SHOW = 5;
  public const int SW_MINIMIZE = 6;
  public const int SW_RESTORE = 9;

  // -- DPI --
  [DllImport("user32.dll")] private static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] private static extern bool SetProcessDpiAwarenessContext(IntPtr ctx);

  /// Without this, a non-DPI-aware process is lied to by Windows: GetWindowRect returns
  /// virtualised coordinates and CopyFromScreen captures a stretched, blurry image on any
  /// display above 100% scaling - which is most laptops. Clicks then land in the wrong
  /// place, in a way that looks like the automation being unreliable rather than misinformed.
  public static void MakeDpiAware() {
    try {
      // -4 == DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 (Windows 10 1703+).
      if (SetProcessDpiAwarenessContext(new IntPtr(-4))) { return; }
    } catch { }
    try { SetProcessDPIAware(); } catch { }
  }

  private static bool IsCloaked(IntPtr h) {
    int cloaked;
    // UWP apps keep a swarm of cloaked windows alive that are invisible to the user but
    // pass every other "is this a real window" test, so a Store app would otherwise
    // report a dozen phantom windows.
    if (DwmGetWindowAttribute(h, DWMWA_CLOAKED, out cloaked, sizeof(int)) != 0) { return false; }
    return cloaked != 0;
  }

  private static string TitleOf(IntPtr h) {
    int length = GetWindowTextLength(h);
    if (length <= 0) { return ""; }
    StringBuilder buf = new StringBuilder(length + 1);
    GetWindowText(h, buf, buf.Capacity);
    return buf.ToString();
  }

  /// A window a person would point at: top-level, visible, titled, not a tool palette,
  /// not DWM-cloaked.
  private static bool IsUserWindow(IntPtr h) {
    if (!IsWindowVisible(h)) { return false; }
    if (GetAncestor(h, GA_ROOT) != h) { return false; }
    int ex = GetWindowLong(h, GWL_EXSTYLE);
    if ((ex & WS_EX_TOOLWINDOW) != 0) { return false; }
    if (TitleOf(h).Length == 0) { return false; }
    if (IsCloaked(h)) { return false; }
    return true;
  }

  public static List<JarvisWindow> ListWindows() {
    List<JarvisWindow> found = new List<JarvisWindow>();
    IntPtr foreground = GetForegroundWindow();
    EnumWindows(delegate(IntPtr h, IntPtr l) {
      if (!IsUserWindow(h)) { return true; }
      uint pid;
      GetWindowThreadProcessId(h, out pid);
      RECT r;
      GetWindowRect(h, out r);
      JarvisWindow w = new JarvisWindow();
      w.Handle = h;
      w.Title = TitleOf(h);
      w.Pid = (int)pid;
      w.X = r.Left;
      w.Y = r.Top;
      w.Width = r.Right - r.Left;
      w.Height = r.Bottom - r.Top;
      w.IsMinimized = IsIconic(h);
      w.IsForeground = (h == foreground);
      found.Add(w);
      return true;
    }, IntPtr.Zero);
    return found;
  }

  public static int ForegroundPid() {
    uint pid;
    GetWindowThreadProcessId(GetForegroundWindow(), out pid);
    return (int)pid;
  }

  /// SetForegroundWindow refuses to work from a process that is not itself foreground -
  /// a deliberate Windows anti-focus-stealing rule. Briefly attaching our input queue to
  /// the target's thread makes the two count as one input context, which is the sanctioned
  /// way around it; the alt-key tap is the older trick, kept as a fallback for shells
  /// (notably some Electron windows) where attaching alone is not enough.
  public static bool Activate(IntPtr h) {
    if (!IsWindow(h)) { return false; }
    if (IsIconic(h)) { ShowWindow(h, SW_RESTORE); }

    uint ignoredPid;
    uint targetThread = GetWindowThreadProcessId(h, out ignoredPid);
    uint ourThread = GetCurrentThreadId();
    bool attached = false;
    try {
      if (targetThread != ourThread) { attached = AttachThreadInput(ourThread, targetThread, true); }
      BringWindowToTop(h);
      if (SetForegroundWindow(h)) { return true; }
    } finally {
      if (attached) { AttachThreadInput(ourThread, targetThread, false); }
    }

    JarvisInput.TapAlt();
    return SetForegroundWindow(h);
  }

  public static void Close(IntPtr h) { PostMessage(h, WM_CLOSE, IntPtr.Zero, IntPtr.Zero); }
  public static void Show(IntPtr h, int cmd) { ShowWindow(h, cmd); }

  public static void Move(IntPtr h, int x, int y) {
    if (IsIconic(h)) { ShowWindow(h, SW_RESTORE); }
    SetWindowPos(h, IntPtr.Zero, x, y, 0, 0, SWP_NOZORDER | SWP_NOSIZE | SWP_NOACTIVATE);
  }

  public static void Resize(IntPtr h, int w, int hgt) {
    if (IsIconic(h)) { ShowWindow(h, SW_RESTORE); }
    SetWindowPos(h, IntPtr.Zero, 0, 0, w, hgt, SWP_NOZORDER | SWP_NOMOVE | SWP_NOACTIVATE);
  }

  public static int[] Bounds(IntPtr h) {
    RECT r;
    GetWindowRect(h, out r);
    return new int[] { r.Left, r.Top, r.Right - r.Left, r.Bottom - r.Top };
  }

  // -- screen capture --

  /// Captures a region, optionally scaling it down so the longest edge is at most maxEdge.
  ///
  /// The scaling is here rather than in Node because the alternative is shipping the full
  /// image across the process boundary to shrink it: a 4K screenshot is ~4MB of PNG, and the
  /// only consumer is a model that downsamples it anyway. Returns the dimensions actually
  /// written, so the caller can report what it really sent rather than what it asked for.
  public static int[] Capture(int x, int y, int w, int h, string path, int maxEdge) {
    if (w <= 0 || h <= 0) { throw new Exception("Nothing to capture: the target region has no area."); }

    using (Bitmap shot = new Bitmap(w, h, PixelFormat.Format32bppArgb)) {
      using (Graphics g = Graphics.FromImage(shot)) {
        g.CopyFromScreen(x, y, 0, 0, new Size(w, h), CopyPixelOperation.SourceCopy);
      }

      int longest = Math.Max(w, h);
      if (maxEdge <= 0 || longest <= maxEdge) {
        shot.Save(path, ImageFormat.Png);
        return new int[] { w, h };
      }

      double scale = (double)maxEdge / (double)longest;
      int scaledWidth = Math.Max(1, (int)Math.Round(w * scale));
      int scaledHeight = Math.Max(1, (int)Math.Round(h * scale));
      using (Bitmap scaled = new Bitmap(scaledWidth, scaledHeight, PixelFormat.Format32bppArgb)) {
        using (Graphics g2 = Graphics.FromImage(scaled)) {
          // HighQualityBicubic: the point of the screenshot is usually to read text off it,
          // and the cheap interpolators turn small text into mush.
          g2.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic;
          g2.PixelOffsetMode = System.Drawing.Drawing2D.PixelOffsetMode.HighQuality;
          g2.DrawImage(shot, 0, 0, scaledWidth, scaledHeight);
        }
        scaled.Save(path, ImageFormat.Png);
      }
      return new int[] { scaledWidth, scaledHeight };
    }
  }
}

public static class JarvisInput {
  [StructLayout(LayoutKind.Sequential)]
  private struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)]
  private struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)]
  private struct HARDWAREINPUT { public uint uMsg; public ushort wParamL; public ushort wParamH; }
  [StructLayout(LayoutKind.Explicit)]
  private struct InputUnion {
    [FieldOffset(0)] public MOUSEINPUT mi;
    [FieldOffset(0)] public KEYBDINPUT ki;
    [FieldOffset(0)] public HARDWAREINPUT hi;
  }
  [StructLayout(LayoutKind.Sequential)]
  private struct INPUT { public uint type; public InputUnion U; }

  [DllImport("user32.dll", SetLastError = true)] private static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("user32.dll")] private static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] private static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] private static extern void keybd_event(byte vk, byte scan, uint flags, IntPtr extra);

  [StructLayout(LayoutKind.Sequential)]
  public struct POINT { public int X; public int Y; }

  private const uint INPUT_MOUSE = 0;
  private const uint INPUT_KEYBOARD = 1;

  private const uint KEYEVENTF_KEYUP = 0x0002;
  private const uint KEYEVENTF_UNICODE = 0x0004;
  private const uint KEYEVENTF_EXTENDEDKEY = 0x0001;

  private const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
  private const uint MOUSEEVENTF_LEFTUP = 0x0004;
  private const uint MOUSEEVENTF_RIGHTDOWN = 0x0008;
  private const uint MOUSEEVENTF_RIGHTUP = 0x0010;
  private const uint MOUSEEVENTF_MIDDLEDOWN = 0x0020;
  private const uint MOUSEEVENTF_MIDDLEUP = 0x0040;
  private const uint MOUSEEVENTF_WHEEL = 0x0800;
  private const uint MOUSEEVENTF_HWHEEL = 0x1000;

  private static void Send(INPUT[] inputs) {
    uint sent = SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT)));
    if (sent != inputs.Length) {
      int err = Marshal.GetLastWin32Error();
      // ERROR_ACCESS_DENIED here means UIPI blocked us: the focused window belongs to a
      // process running at a higher integrity level (an elevated app, or a UAC prompt).
      // Nothing can send input into those from a normal-integrity process.
      if (err == 5) {
        throw new Exception("Windows blocked this input. The focused window is running as administrator, and only an equally elevated process can send input to it.");
      }
      throw new Exception("SendInput was rejected by Windows (error " + err + ").");
    }
  }

  private static INPUT KeyInput(ushort vk, ushort scan, uint flags) {
    INPUT input = new INPUT();
    input.type = INPUT_KEYBOARD;
    input.U.ki.wVk = vk;
    input.U.ki.wScan = scan;
    input.U.ki.dwFlags = flags;
    return input;
  }

  private static INPUT MouseInput(uint flags, uint data) {
    INPUT input = new INPUT();
    input.type = INPUT_MOUSE;
    input.U.mi.dwFlags = flags;
    input.U.mi.mouseData = data;
    return input;
  }

  /// The legacy path, used only for the focus-stealing workaround in JarvisWin.Activate.
  public static void TapAlt() {
    keybd_event(0x12, 0, 0, IntPtr.Zero);
    keybd_event(0x12, 0, KEYEVENTF_KEYUP, IntPtr.Zero);
  }

  /// Extended keys (arrows, Home/End, Insert/Delete, right Alt/Ctrl) need the extended
  /// flag or they arrive as their numeric-keypad twins - pressing Down would type a 2.
  private static bool IsExtended(ushort vk) {
    return vk == 0x21 || vk == 0x22 || vk == 0x23 || vk == 0x24 ||
           vk == 0x25 || vk == 0x26 || vk == 0x27 || vk == 0x28 ||
           vk == 0x2D || vk == 0x2E || vk == 0x90 || vk == 0x91;
  }

  public static void KeyDown(ushort vk) {
    uint flags = 0;
    if (IsExtended(vk)) { flags = KEYEVENTF_EXTENDEDKEY; }
    Send(new INPUT[] { KeyInput(vk, 0, flags) });
  }

  public static void KeyUp(ushort vk) {
    uint flags = KEYEVENTF_KEYUP;
    if (IsExtended(vk)) { flags = flags | KEYEVENTF_EXTENDEDKEY; }
    Send(new INPUT[] { KeyInput(vk, 0, flags) });
  }

  /// Milliseconds between injected characters.
  ///
  /// 40ms is not a guess, and it is not tuning headroom - it is the measured threshold at
  /// which injected text stops corrupting. Windows resolves an injected KEYEVENTF_UNICODE
  /// event to a character when the *target* thread translates it, not when it is posted, so
  /// injecting faster than the target pumps its message queue makes every event still in
  /// that queue resolve to the newest character. The corruption is therefore not dropped
  /// keystrokes but collapsed ones: against Windows 11's Notepad, "brown fox" arrives as
  /// "nnnnn jjj". Measured on that target, 2ms and 8ms both corrupt, 40ms is clean.
  ///
  /// 40ms/char is only 25 characters a second, which is why this is the fallback path and
  /// TypeText prefers the clipboard.
  public static int TypeDelayMs = 40;

  /// Types text as Unicode scan codes rather than virtual keys, so it is independent of the
  /// active keyboard layout - the same call produces an accented Latin character or Urdu on
  /// a US layout, which a VK-based implementation cannot do.
  ///
  /// One SendInput call per character. Batching the string into a single call is the obvious
  /// implementation and it is worse, for the reason described on TypeDelayMs: a bigger batch
  /// gives the queue more pending events to collapse.
  public static void TypeUnicode(string text) {
    foreach (char c in text) {
      if (c == '\r') { continue; }
      Send(new INPUT[] {
        KeyInput(0, (ushort)c, KEYEVENTF_UNICODE),
        KeyInput(0, (ushort)c, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP)
      });
      if (TypeDelayMs > 0) { Thread.Sleep(TypeDelayMs); }
    }
  }

  public static void Chord(ushort modifier, ushort key) {
    KeyDown(modifier);
    KeyDown(key);
    KeyUp(key);
    KeyUp(modifier);
  }

  public static POINT CursorPosition() {
    POINT p;
    GetCursorPos(out p);
    return p;
  }

  public static void Click(int x, int y, string button, bool doubleClick) {
    SetCursorPos(x, y);
    uint down = MOUSEEVENTF_LEFTDOWN;
    uint up = MOUSEEVENTF_LEFTUP;
    if (button == "right") { down = MOUSEEVENTF_RIGHTDOWN; up = MOUSEEVENTF_RIGHTUP; }
    if (button == "middle") { down = MOUSEEVENTF_MIDDLEDOWN; up = MOUSEEVENTF_MIDDLEUP; }
    Send(new INPUT[] { MouseInput(down, 0), MouseInput(up, 0) });
    if (doubleClick) {
      System.Threading.Thread.Sleep(60);
      Send(new INPUT[] { MouseInput(down, 0), MouseInput(up, 0) });
    }
  }

  public static void Scroll(string direction, int amount) {
    // One "click" of a wheel is WHEEL_DELTA (120); callers pass a count of clicks.
    int delta = amount * 120;
    uint flags = MOUSEEVENTF_WHEEL;
    int signed = delta;
    if (direction == "down") { signed = -delta; }
    if (direction == "left") { flags = MOUSEEVENTF_HWHEEL; signed = -delta; }
    if (direction == "right") { flags = MOUSEEVENTF_HWHEEL; signed = delta; }
    Send(new INPUT[] { MouseInput(flags, unchecked((uint)signed)) });
  }
}

/// The Win32 clipboard is single-threaded-apartment only, and it is a shared machine-wide
/// resource any process can hold open. `Get-Clipboard` therefore fails outright from a
/// non-interactive host ("Requested Clipboard operation did not succeed"), and even from a
/// good thread it fails transiently whenever something else - a password manager, an
/// Office add-in, the clipboard history service - happens to have it locked. Both problems
/// are handled here: an explicit STA thread, and a short retry loop.
public static class JarvisClipboard {
  private const int ATTEMPTS = 4;
  private const int BACKOFF_MS = 120;

  private static void OnStaThread(ThreadStart body) {
    Exception failure = null;
    ThreadStart wrapped = delegate() {
      for (int attempt = 0; attempt < ATTEMPTS; attempt++) {
        try {
          body();
          failure = null;
          return;
        } catch (Exception error) {
          failure = error;
          Thread.Sleep(BACKOFF_MS);
        }
      }
    };
    Thread thread = new Thread(wrapped);
    thread.SetApartmentState(ApartmentState.STA);
    thread.IsBackground = true;
    thread.Start();
    thread.Join();
    if (failure != null) {
      throw new Exception("The Windows clipboard is locked by another program. " + failure.Message);
    }
  }

  public static string GetText() {
    string captured = "";
    OnStaThread(delegate() {
      if (Clipboard.ContainsText()) { captured = Clipboard.GetText(); }
    });
    return captured;
  }

  public static void SetText(string text) {
    OnStaThread(delegate() {
      // SetText throws on an empty string rather than clearing, which is not what a
      // caller asking to write "" means.
      if (text == null || text.Length == 0) { Clipboard.Clear(); }
      else { Clipboard.SetText(text); }
    });
  }
}
'@

try {
  if (-not $loadedFromCache) {
    $compiledToCache = $false
    if ($null -ne $script:CachedDll) {
      try {
        if (-not (Test-Path $script:CacheDir)) {
          New-Item -ItemType Directory -Path $script:CacheDir -Force | Out-Null
        }
        # Compiled to a random name and then moved into place, so two Jarvis calls racing on
        # a cold cache cannot leave a half-written dll for the next one to load. Move is
        # atomic within a volume; a loser in the race finds the file already there.
        $stagedDll = Join-Path $script:CacheDir ([System.IO.Path]::GetRandomFileName() + '.dll')
        Add-Type -ReferencedAssemblies @('System.Drawing', 'System.Windows.Forms') `
          -TypeDefinition $JarvisCSharp -OutputAssembly $stagedDll
        try {
          Move-Item -LiteralPath $stagedDll -Destination $script:CachedDll -Force -ErrorAction Stop
        } catch {
          Remove-Item -LiteralPath $stagedDll -Force -ErrorAction SilentlyContinue
        }
        # -OutputAssembly writes the assembly but does not add its types to this session, so
        # the cold path still has to load what it just built.
        Add-Type -Path $script:CachedDll
        $compiledToCache = $true
      } catch {
        # A read-only or missing cache directory, a locked dll, an antivirus hold - none of
        # it should stop Jarvis controlling the machine. Fall through and compile in memory,
        # paying the ~400ms every call instead of once.
        $compiledToCache = $false
      }
    }
    if (-not $compiledToCache) {
      Add-Type -ReferencedAssemblies @('System.Drawing', 'System.Windows.Forms') -TypeDefinition $JarvisCSharp
    }
  }
} catch {
  # No envelope helper is usable before this point if the type failed to load, so this is
  # hand-rolled: the client parses stdout, and a bare PowerShell error on stderr would
  # surface as "the host produced no output" with no clue what went wrong.
  $message = ($_.Exception.Message -replace '"', "'")
  [Console]::Out.Write('{"success":false,"data":null,"error":{"message":"Jarvis could not load its Windows automation layer: ' + $message + '","code":"host_unavailable"}}')
  exit 1
}

[JarvisWin]::MakeDpiAware()

# ---------------------------------------------------------------------------
# Argument parsing
# ---------------------------------------------------------------------------

try {
  $decoded = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($Payload))
  $request = $decoded | ConvertFrom-Json
  $argv = @($request.argv)
} catch {
  Fail "Could not decode the automation request: $($_.Exception.Message)" 'bad_request'
}

$positional = New-Object System.Collections.ArrayList
$flags = @{}
$index = 0
while ($index -lt $argv.Count) {
  $token = [string]$argv[$index]
  if ($token.StartsWith('--')) {
    $name = $token.Substring(2)
    $next = $null
    if (($index + 1) -lt $argv.Count) { $next = [string]$argv[$index + 1] }
    if (($null -ne $next) -and (-not $next.StartsWith('--'))) {
      $flags[$name] = $next
      $index += 2
    } else {
      # A bare `--double` / `--force` is a boolean.
      $flags[$name] = $true
      $index += 1
    }
  } else {
    [void]$positional.Add($token)
    $index += 1
  }
}

function Flag {
  param([string]$Name)
  if ($flags.ContainsKey($Name)) { return $flags[$Name] }
  return $null
}

function HasFlag {
  param([string]$Name)
  return $flags.ContainsKey($Name)
}

function FlagInt {
  param([string]$Name, [int]$Default = 0)
  $raw = Flag $Name
  if ($null -eq $raw) { return $Default }
  return [int]$raw
}

$command = ''
$subcommand = ''
if ($positional.Count -gt 0) { $command = [string]$positional[0] }
if ($positional.Count -gt 1) { $subcommand = [string]$positional[1] }

# ---------------------------------------------------------------------------
# Shared helpers
# ---------------------------------------------------------------------------

$script:ProcessNameCache = $null

function ProcessNames {
  if ($null -eq $script:ProcessNameCache) {
    $script:ProcessNameCache = @{}
    foreach ($proc in Get-Process) {
      if (-not $script:ProcessNameCache.ContainsKey($proc.Id)) {
        $script:ProcessNameCache[$proc.Id] = $proc.ProcessName
      }
    }
  }
  return $script:ProcessNameCache
}

function AppNameForPid {
  param([int]$ProcessId)
  $names = ProcessNames
  if ($names.ContainsKey($ProcessId)) { return $names[$ProcessId] }
  return 'unknown'
}

<#
  Matches a spoken app name against a process name.

  A user says "Spotify" or "Chrome"; the process is `Spotify` or `chrome`. Case-insensitive
  equality first, then prefix, then substring - narrowest match wins, so asking for "code"
  cannot be answered with "CodeHelper" while an exact `code` is running.
#>
function MatchesApp {
  param([string]$Candidate, [string]$Query)
  if ([string]::IsNullOrEmpty($Query)) { return $false }
  $c = $Candidate.ToLowerInvariant()
  $q = $Query.ToLowerInvariant()
  if ($q.EndsWith('.exe')) { $q = $q.Substring(0, $q.Length - 4) }
  if ($c -eq $q) { return $true }
  if ($c.StartsWith($q)) { return $true }
  if ($c.Contains($q)) { return $true }
  return $false
}

function ResolveProcesses {
  param([string]$Query)
  $all = Get-Process | Where-Object { $_.Id -ne $PID }
  $exact = @($all | Where-Object { $_.ProcessName.ToLowerInvariant() -eq $Query.ToLowerInvariant().Replace('.exe', '') })
  if ($exact.Count -gt 0) { return $exact }
  return @($all | Where-Object { MatchesApp $_.ProcessName $Query })
}

function WindowRecords {
  $records = New-Object System.Collections.ArrayList
  $windows = [JarvisWin]::ListWindows()
  $i = 0
  foreach ($w in $windows) {
    [void]$records.Add([pscustomobject]@{
      window_id    = [int64]$w.Handle
      title        = $w.Title
      app_name     = AppNameForPid $w.Pid
      pid          = $w.Pid
      index        = $i
      bounds       = @{ x = $w.X; y = $w.Y; width = $w.Width; height = $w.Height }
      is_minimized = $w.IsMinimized
      is_active    = $w.IsForeground
    })
    $i += 1
  }
  return $records
}

<#
  Finds the one window a command should act on.

  --window-id wins outright when given. Otherwise the app's windows are ranked so the
  obvious target is chosen without asking: a title match if one was requested, then the
  foreground window, then the first non-minimized one. Guessing here is safe because every
  window command is reversible; refusing to guess would make "focus Chrome" fail whenever
  two Chrome windows were open, which is always.
#>
function ResolveWindow {
  param([switch]$Required)
  $all = WindowRecords

  $windowId = Flag 'window-id'
  if ($null -ne $windowId) {
    $wanted = [int64]$windowId
    $hit = $all | Where-Object { $_.window_id -eq $wanted } | Select-Object -First 1
    if ($null -eq $hit) {
      if ($Required) { Fail "No window with id $wanted is open." 'window_not_found' }
      return $null
    }
    return $hit
  }

  $app = Flag 'app'
  $candidates = $all
  if ($null -ne $app) {
    $candidates = @($all | Where-Object { MatchesApp $_.app_name ([string]$app) })
    if ($candidates.Count -eq 0) {
      if ($Required) {
        Fail "$app has no open windows. Launch it first (app.open with name `"$app`") and retry." 'app_not_running'
      }
      return $null
    }
  }

  $title = Flag 'window-title'
  if ($null -ne $title) {
    $needle = ([string]$title).ToLowerInvariant()
    $byTitle = @($candidates | Where-Object { $_.title.ToLowerInvariant().Contains($needle) })
    if ($byTitle.Count -eq 0) {
      if ($Required) { Fail "No window matching title `"$title`" is open." 'window_not_found' }
      return $null
    }
    $candidates = $byTitle
  }

  $foreground = $candidates | Where-Object { $_.is_active } | Select-Object -First 1
  if ($null -ne $foreground) { return $foreground }
  $visible = $candidates | Where-Object { -not $_.is_minimized } | Select-Object -First 1
  if ($null -ne $visible) { return $visible }
  $first = $candidates | Select-Object -First 1
  if (($null -eq $first) -and $Required) { Fail 'No matching window is open.' 'window_not_found' }
  return $first
}

function VirtualScreenBounds {
  Add-Type -AssemblyName System.Windows.Forms
  $b = [System.Windows.Forms.SystemInformation]::VirtualScreen
  return @{ x = $b.X; y = $b.Y; width = $b.Width; height = $b.Height }
}

# ---------------------------------------------------------------------------
# app
# ---------------------------------------------------------------------------

function Invoke-AppList {
  $foregroundPid = [JarvisWin]::ForegroundPid()
  $windows = WindowRecords
  $byPid = @{}
  foreach ($w in $windows) {
    if (-not $byPid.ContainsKey($w.pid)) { $byPid[$w.pid] = New-Object System.Collections.ArrayList }
    [void]$byPid[$w.pid].Add($w)
  }

  $apps = New-Object System.Collections.ArrayList
  $candidates = @(Get-Process | Where-Object { ($_.MainWindowHandle -ne [IntPtr]::Zero) -or $byPid.ContainsKey($_.Id) })
  foreach ($proc in $candidates) {
    $hasWindows = $byPid.ContainsKey($proc.Id)
    $windowCount = 0
    if ($hasWindows) { $windowCount = $byPid[$proc.Id].Count }
    # Path throws for processes owned by another user or protected by the system; an app
    # Jarvis cannot introspect is still an app it can see and name.
    $path = ''
    try { $path = [string]$proc.Path } catch { $path = '' }
    [void]$apps.Add([pscustomobject]@{
      name         = $proc.ProcessName
      bundle_id    = $path
      pid          = $proc.Id
      is_active    = ($proc.Id -eq $foregroundPid)
      # "Hidden" on Windows means running with nothing on screen - minimized to the
      # taskbar, or living only in the notification area. There is no per-app hide the
      # way macOS has one.
      is_hidden    = (-not $hasWindows)
      window_count = $windowCount
    })
  }
  return @{ apps = @($apps | Sort-Object name) }
}

<#
  Resolves a human app name to something launchable.

  Three sources, in the order that answers a spoken name best. `Get-StartApps` is the Start
  menu's own index - it covers Store apps and Win32 installs alike and is what Windows
  itself searches, so it matches the name a user would say. Start-menu `.lnk` files catch
  installers that never registered a Start tile. A bare `Start-Process` last, which resolves
  anything on PATH or with an App Paths registry entry (`notepad`, `calc`, `code`).
#>
function ResolveLaunchTarget {
  param([string]$Name)

  try {
    $startApps = @(Get-StartApps -ErrorAction Stop)
    $exact = $startApps | Where-Object { $_.Name -and ($_.Name.ToLowerInvariant() -eq $Name.ToLowerInvariant()) } | Select-Object -First 1
    if ($null -eq $exact) {
      $exact = $startApps | Where-Object { $_.Name -and $_.Name.ToLowerInvariant().StartsWith($Name.ToLowerInvariant()) } | Select-Object -First 1
    }
    if ($null -eq $exact) {
      $exact = $startApps | Where-Object { $_.Name -and $_.Name.ToLowerInvariant().Contains($Name.ToLowerInvariant()) } | Select-Object -First 1
    }
    if ($null -ne $exact) {
      return @{ kind = 'appsfolder'; target = $exact.AppID; label = $exact.Name }
    }
  } catch {
    # Get-StartApps is absent on Windows Server SKUs without the Desktop Experience.
  }

  $roots = @(
    (Join-Path $env:ProgramData 'Microsoft\Windows\Start Menu\Programs'),
    (Join-Path $env:AppData 'Microsoft\Windows\Start Menu\Programs')
  )
  foreach ($root in $roots) {
    if (-not (Test-Path $root)) { continue }
    $shortcut = Get-ChildItem -Path $root -Filter '*.lnk' -Recurse -ErrorAction SilentlyContinue |
      Where-Object { $_.BaseName.ToLowerInvariant() -eq $Name.ToLowerInvariant() } |
      Select-Object -First 1
    if ($null -eq $shortcut) {
      $shortcut = Get-ChildItem -Path $root -Filter '*.lnk' -Recurse -ErrorAction SilentlyContinue |
        Where-Object { $_.BaseName.ToLowerInvariant().StartsWith($Name.ToLowerInvariant()) } |
        Select-Object -First 1
    }
    if ($null -ne $shortcut) {
      return @{ kind = 'shortcut'; target = $shortcut.FullName; label = $shortcut.BaseName }
    }
  }

  return @{ kind = 'command'; target = $Name; label = $Name }
}

function Invoke-AppLaunch {
  $name = ''
  if ($positional.Count -gt 2) { $name = [string]$positional[2] }
  if ([string]::IsNullOrEmpty($name)) { $name = [string](Flag 'app') }
  if ([string]::IsNullOrEmpty($name)) { Fail 'An application name is required.' 'invalid_input' }

  # Already running: bring it forward rather than starting a second copy. Launching a
  # duplicate is the more surprising outcome - "open Spotify" when Spotify is open means
  # "show me Spotify".
  $running = ResolveProcesses $name
  if ($running.Count -gt 0) {
    $pids = @($running | ForEach-Object { $_.Id })
    # Matched by pid rather than by re-resolving through ResolveWindow: the app name here
    # arrived positionally, so there is no --app flag for ResolveWindow to filter on and it
    # would happily focus whatever window happened to be in front.
    $existing = WindowRecords | Where-Object { $pids -contains $_.pid } | Select-Object -First 1
    if ($null -ne $existing) {
      [void][JarvisWin]::Activate([IntPtr]$existing.window_id)
      return @{ app = $existing.app_name; launched = $true; already_running = $true; pid = $existing.pid }
    }
    return @{ app = $name; launched = $true; already_running = $true; pid = $running[0].Id }
  }

  $resolved = ResolveLaunchTarget $name
  try {
    if ($resolved.kind -eq 'appsfolder') {
      # The documented way to start a Store/UWP app by AppUserModelID.
      Start-Process -FilePath 'explorer.exe' -ArgumentList ("shell:AppsFolder\" + $resolved.target) -ErrorAction Stop
    } elseif ($resolved.kind -eq 'shortcut') {
      Start-Process -FilePath $resolved.target -ErrorAction Stop
    } else {
      Start-Process -FilePath $resolved.target -ErrorAction Stop
    }
  } catch {
    Fail "No application named `"$name`" could be found on this PC. Check the exact name in the Start menu." 'app_not_installed'
  }
  return @{ app = $resolved.label; launched = $true; already_running = $false }
}

function Invoke-AppQuit {
  $name = [string](Flag 'app')
  if ([string]::IsNullOrEmpty($name) -and $positional.Count -gt 2) { $name = [string]$positional[2] }
  if ([string]::IsNullOrEmpty($name)) { Fail 'An application name is required.' 'invalid_input' }

  $procs = ResolveProcesses $name
  if ($procs.Count -eq 0) { Fail "$name is not running." 'app_not_running' }

  $force = HasFlag 'force'
  $closed = New-Object System.Collections.ArrayList
  foreach ($proc in $procs) {
    if ($force) {
      Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
    } else {
      # WM_CLOSE first: it is the difference between an app being asked to quit (and
      # getting to save, or put up "unsaved changes") and being killed mid-write.
      $windows = @(WindowRecords | Where-Object { $_.pid -eq $proc.Id })
      if ($windows.Count -gt 0) {
        foreach ($w in $windows) { [JarvisWin]::Close([IntPtr]$w.window_id) }
      } else {
        Stop-Process -Id $proc.Id -ErrorAction SilentlyContinue
      }
    }
    [void]$closed.Add($proc.Id)
  }
  return @{ app = $name; quit = $true; pids = @($closed); forced = [bool]$force }
}

function Invoke-AppFocus {
  $window = ResolveWindow -Required
  $ok = [JarvisWin]::Activate([IntPtr]$window.window_id)
  if (-not $ok) { Fail "Windows would not bring $($window.app_name) to the front." 'focus_failed' }
  return @{ app = $window.app_name; window_id = $window.window_id; focused = $true }
}

function Invoke-AppHide {
  $name = [string](Flag 'app')
  if ([string]::IsNullOrEmpty($name)) { Fail 'An application name is required.' 'invalid_input' }
  $windows = @(WindowRecords | Where-Object { MatchesApp $_.app_name $name })
  if ($windows.Count -eq 0) { Fail "$name has no open windows to hide." 'app_not_running' }
  foreach ($w in $windows) {
    # Minimize, not SW_HIDE: hiding a window Windows still thinks is open leaves an app
    # the user cannot get back from the taskbar, which is a trap rather than a feature.
    [JarvisWin]::Show([IntPtr]$w.window_id, [JarvisWin]::SW_MINIMIZE)
  }
  return @{ app = $name; hidden = $true; windows = $windows.Count }
}

# ---------------------------------------------------------------------------
# window
# ---------------------------------------------------------------------------

function Invoke-WindowList {
  $all = WindowRecords
  $app = Flag 'app'
  if ($null -ne $app) {
    $all = @($all | Where-Object { MatchesApp $_.app_name ([string]$app) })
  }
  # Peekaboo's `window list` only filters by app, but the agent already knows how to pass
  # --window-title elsewhere, and silently ignoring it here returned every window on the
  # desktop as though that were the answer to the question asked.
  $title = Flag 'window-title'
  if ($null -ne $title) {
    $needle = ([string]$title).ToLowerInvariant()
    $all = @($all | Where-Object { $_.title.ToLowerInvariant().Contains($needle) })
  }
  return @{ windows = @($all) }
}

function Invoke-WindowCommand {
  param([string]$Action)
  $window = ResolveWindow -Required
  $handle = [IntPtr]$window.window_id
  switch ($Action) {
    'focus'    { [void][JarvisWin]::Activate($handle) }
    'close'    { [JarvisWin]::Close($handle) }
    'minimize' { [JarvisWin]::Show($handle, [JarvisWin]::SW_MINIMIZE) }
    'maximize' { [JarvisWin]::Show($handle, [JarvisWin]::SW_MAXIMIZE) }
    'restore'  { [JarvisWin]::Show($handle, [JarvisWin]::SW_RESTORE) }
    'move'     {
      if (-not (HasFlag 'x') -or -not (HasFlag 'y')) { Fail 'move needs --x and --y.' 'invalid_input' }
      [JarvisWin]::Move($handle, (FlagInt 'x'), (FlagInt 'y'))
    }
    'resize'   {
      if (-not (HasFlag 'width') -or -not (HasFlag 'height')) { Fail 'resize needs --width and --height.' 'invalid_input' }
      [JarvisWin]::Resize($handle, (FlagInt 'width'), (FlagInt 'height'))
    }
    default    { Fail "Unknown window command `"$Action`"." 'unknown_command' }
  }
  Start-Sleep -Milliseconds 120
  $bounds = [JarvisWin]::Bounds($handle)
  return @{
    window_id = $window.window_id
    app_name  = $window.app_name
    title     = $window.title
    action    = $Action
    bounds    = @{ x = $bounds[0]; y = $bounds[1]; width = $bounds[2]; height = $bounds[3] }
  }
}

# ---------------------------------------------------------------------------
# screen / capture
# ---------------------------------------------------------------------------

function Invoke-ScreenList {
  Add-Type -AssemblyName System.Windows.Forms
  $screens = New-Object System.Collections.ArrayList
  $i = 0
  foreach ($screen in [System.Windows.Forms.Screen]::AllScreens) {
    [void]$screens.Add([pscustomobject]@{
      index   = $i
      name    = $screen.DeviceName
      width   = $screen.Bounds.Width
      height  = $screen.Bounds.Height
      x       = $screen.Bounds.X
      y       = $screen.Bounds.Y
      is_main = $screen.Primary
    })
    $i += 1
  }
  return @{ screens = @($screens) }
}

function Invoke-See {
  $path = [string](Flag 'path')
  if ([string]::IsNullOrEmpty($path)) { Fail '--path is required.' 'invalid_input' }
  $parent = Split-Path -Parent $path
  if (-not [string]::IsNullOrEmpty($parent) -and -not (Test-Path $parent)) {
    New-Item -ItemType Directory -Path $parent -Force | Out-Null
  }

  $mode = [string](Flag 'mode')
  if ([string]::IsNullOrEmpty($mode)) {
    if ((HasFlag 'app') -or (HasFlag 'window-title') -or (HasFlag 'window-id')) { $mode = 'window' } else { $mode = 'screen' }
  }
  # 0 means "do not scale", so an explicit caller can still get native resolution.
  $maxEdge = FlagInt 'max-edge' 0

  if ($mode -eq 'screen') {
    $bounds = VirtualScreenBounds
    $written = [JarvisWin]::Capture($bounds.x, $bounds.y, $bounds.width, $bounds.height, $path, $maxEdge)
    return @{
      path   = $path
      mode   = 'screen'
      # The dimensions actually written, which is what the image really is - the captured
      # region is reported separately so click coordinates remain interpretable.
      bounds = @{ x = $bounds.x; y = $bounds.y; width = $written[0]; height = $written[1] }
      captured = $bounds
    }
  }

  $window = $null
  if ($mode -eq 'frontmost' -and -not (HasFlag 'app')) {
    $window = WindowRecords | Where-Object { $_.is_active } | Select-Object -First 1
    if ($null -eq $window) { Fail 'No window is currently in the foreground.' 'window_not_found' }
  } else {
    $window = ResolveWindow -Required
  }

  # Bring the window forward first, otherwise CopyFromScreen captures whatever is on top
  # of it - a screenshot of the wrong app is worse than an error, because it looks valid.
  [void][JarvisWin]::Activate([IntPtr]$window.window_id)
  Start-Sleep -Milliseconds 220
  $b = [JarvisWin]::Bounds([IntPtr]$window.window_id)
  $written = [JarvisWin]::Capture($b[0], $b[1], $b[2], $b[3], $path, $maxEdge)
  return @{
    path      = $path
    mode      = $mode
    window_id = $window.window_id
    app_name  = $window.app_name
    title     = $window.title
    bounds    = @{ x = $b[0]; y = $b[1]; width = $written[0]; height = $written[1] }
    captured  = @{ x = $b[0]; y = $b[1]; width = $b[2]; height = $b[3] }
  }
}

# ---------------------------------------------------------------------------
# input
# ---------------------------------------------------------------------------

$VK = @{
  'return' = 0x0D; 'enter' = 0x0D; 'tab' = 0x09; 'escape' = 0x1B; 'esc' = 0x1B
  'space' = 0x20; 'backspace' = 0x08; 'back' = 0x08; 'delete' = 0x2E; 'del' = 0x2E
  'insert' = 0x2D; 'home' = 0x24; 'end' = 0x23; 'pageup' = 0x21; 'pgup' = 0x21
  'pagedown' = 0x22; 'pgdn' = 0x22; 'up' = 0x26; 'down' = 0x28; 'left' = 0x25; 'right' = 0x27
  'capslock' = 0x14; 'printscreen' = 0x2C; 'pause' = 0x13
  'f1' = 0x70; 'f2' = 0x71; 'f3' = 0x72; 'f4' = 0x73; 'f5' = 0x74; 'f6' = 0x75
  'f7' = 0x76; 'f8' = 0x77; 'f9' = 0x78; 'f10' = 0x79; 'f11' = 0x7A; 'f12' = 0x7B
  # Media keys, so a chord can drive playback in whatever app owns the transport.
  'playpause' = 0xB3; 'nexttrack' = 0xB0; 'prevtrack' = 0xB1; 'stop' = 0xB2
  'volumeup' = 0xAF; 'volumedown' = 0xAE; 'mute' = 0xAD
}

$MODIFIERS = @{
  'ctrl' = 0x11; 'control' = 0x11
  'alt' = 0x12; 'option' = 0x12
  'shift' = 0x10
  'win' = 0x5B; 'super' = 0x5B
  # `cmd` is mapped to Ctrl on purpose. A model that has seen a decade of Mac shortcuts
  # says "cmd+c" when it means "the copy modifier on this platform", and on Windows that
  # is Ctrl. Taking it literally would send Win+C, which opens Copilot - an unrelated,
  # visible, wrong action. `win`/`super` remain available for the actual Windows key.
  'cmd' = 0x11; 'meta' = 0x11
}

function ResolveKeyToken {
  param([string]$Token)
  $key = $Token.ToLowerInvariant().Trim()
  if ($VK.ContainsKey($key)) { return [uint16]$VK[$key] }
  if ($key.Length -eq 1) {
    $ch = $key.ToUpperInvariant()[0]
    if (($ch -ge [char]'A' -and $ch -le [char]'Z') -or ($ch -ge [char]'0' -and $ch -le [char]'9')) {
      return [uint16][int]$ch
    }
  }
  return $null
}

function Invoke-Press {
  $chord = ''
  if ($positional.Count -gt 1) { $chord = [string]$positional[1] }
  if ([string]::IsNullOrEmpty($chord)) { Fail 'A key chord is required, e.g. ctrl+c or Return.' 'invalid_input' }

  # `[void]` matters everywhere a helper is called for effect: a PowerShell function's
  # return value goes to the pipeline, and one stray object here would be serialised
  # alongside the real result, turning the envelope into a two-element array.
  if (HasFlag 'app') { [void](FocusTargetApp) }

  $sent = New-Object System.Collections.ArrayList
  # A space-separated list is a sequence of chords ("ctrl+a delete"), so one call can do
  # select-all-then-delete without two round trips through the model.
  foreach ($group in ($chord -split '\s+' | Where-Object { $_ -ne '' })) {
    $parts = @($group -split '\+' | Where-Object { $_ -ne '' })
    $mods = New-Object System.Collections.ArrayList
    $keys = New-Object System.Collections.ArrayList
    foreach ($part in $parts) {
      $lower = $part.ToLowerInvariant()
      if ($MODIFIERS.ContainsKey($lower)) {
        [void]$mods.Add([uint16]$MODIFIERS[$lower])
      } else {
        $vk = ResolveKeyToken $part
        if ($null -eq $vk) { Fail "`"$part`" is not a key Jarvis knows how to press." 'invalid_input' }
        [void]$keys.Add($vk)
      }
    }
    if ($keys.Count -eq 0 -and $mods.Count -eq 0) { continue }

    foreach ($m in $mods) { [JarvisInput]::KeyDown($m) }
    foreach ($k in $keys) { [JarvisInput]::KeyDown($k); [JarvisInput]::KeyUp($k) }
    # Modifiers released in reverse order, mirroring how a hand leaves a chord.
    for ($i = $mods.Count - 1; $i -ge 0; $i--) { [JarvisInput]::KeyUp([uint16]$mods[$i]) }
    [void]$sent.Add($group)
    Start-Sleep -Milliseconds 30
  }
  return @{ pressed = @($sent) }
}

function FocusTargetApp {
  $window = ResolveWindow -Required
  [void][JarvisWin]::Activate([IntPtr]$window.window_id)
  # Focus is asynchronous: the window manager acknowledges the change before the target
  # process has processed it, and input sent inside that gap goes to the old window.
  Start-Sleep -Milliseconds 200
  return $window
}

$VK_CTRL = [uint16]0x11
$VK_SHIFT = [uint16]0x10
$VK_A = [uint16]0x41
$VK_V = [uint16]0x56
$VK_DELETE = [uint16]0x2E
$VK_RETURN = [uint16]0x0D

<#
  Types text into the focused (or targeted) app.

  Pastes by default rather than injecting keystrokes. Injection is the more obvious
  implementation and it is the slow, fragile one: correctness requires 40ms per character
  (see JarvisInput.TypeDelayMs), which makes a one-paragraph Slack message take eight
  seconds. A paste is a single atomic operation - instant regardless of length, immune to the
  queue-collapse problem entirely, and Unicode-correct without touching keyboard layout.

  The clipboard is saved and restored around the paste, because silently destroying whatever
  the user had copied is not an acceptable side effect of "reply to that message".

  --keystrokes forces real injection, for the targets where Ctrl+V is not paste: terminals
  bound to Ctrl+Shift+V, vim, remote-desktop sessions, games.
#>
function Invoke-Type {
  $text = ''
  if ($positional.Count -gt 1) { $text = [string]$positional[1] }
  if (HasFlag 'delay') { [JarvisInput]::TypeDelayMs = (FlagInt 'delay' 40) }
  if (HasFlag 'app') { [void](FocusTargetApp) }

  if (HasFlag 'clear') {
    [JarvisInput]::Chord($VK_CTRL, $VK_A)
    Start-Sleep -Milliseconds 60
    [JarvisInput]::KeyDown($VK_DELETE)
    [JarvisInput]::KeyUp($VK_DELETE)
    Start-Sleep -Milliseconds 60
  }

  $lineCount = @($text -split "`r?`n").Count
  if ($text.Length -eq 0) { return @{ typed = 0; lines = 0; via = 'noop' } }

  if (HasFlag 'keystrokes') {
    TypeByKeystrokes $text
    return @{ typed = $text.Length; lines = $lineCount; via = 'keystrokes' }
  }

  $restore = ''
  try { $restore = [JarvisClipboard]::GetText() } catch { $restore = '' }
  try {
    [JarvisClipboard]::SetText($text)
    [JarvisInput]::Chord($VK_CTRL, $VK_V)
    # The paste target reads the clipboard asynchronously after Ctrl+V returns. Restoring
    # the old contents immediately is a race the app loses, and it loses it by pasting the
    # user's previous clipboard instead of the text Jarvis meant to send.
    Start-Sleep -Milliseconds 250
  } finally {
    try { [JarvisClipboard]::SetText($restore) } catch { }
  }
  return @{ typed = $text.Length; lines = $lineCount; via = 'paste' }
}

function TypeByKeystrokes {
  param([string]$Text)
  # A newline sent as a Unicode scan code does nothing in most controls, and a plain Return
  # submits the message in every chat app there is. Shift+Return inserts a line break
  # without sending - the same conclusion the macOS backend reached, for the same reason
  # (see packages/computer/src/interaction.ts).
  $lines = @($Text -split "`r?`n")
  for ($i = 0; $i -lt $lines.Count; $i++) {
    $line = [string]$lines[$i]
    if ($line.Length -gt 0) { [JarvisInput]::TypeUnicode($line) }
    if ($i -lt ($lines.Count - 1)) {
      [JarvisInput]::Chord($VK_SHIFT, $VK_RETURN)
      # Rich text editors rebuild the DOM on a new line and drop characters typed into the
      # gap; the mac backend needed the same settle for Slack's compose box.
      Start-Sleep -Milliseconds 150
    }
  }
}

function Invoke-Scroll {
  $direction = [string](Flag 'direction')
  if ([string]::IsNullOrEmpty($direction)) { $direction = 'down' }
  $amount = FlagInt 'amount' 3
  if (HasFlag 'app') { [void](FocusTargetApp) }
  [JarvisInput]::Scroll($direction.ToLowerInvariant(), $amount)
  return @{ direction = $direction; amount = $amount }
}

<#
  Finds an on-screen control by its accessible name and clicks it.

  Two passes, because the fast one is not always enough. A `PropertyCondition` on Name is
  serviced by the UI Automation provider itself and returns in milliseconds, but it matches
  only exactly - and a real button is labelled "Send message" when the agent asked for
  "Send". The bounded walk that follows does substring matching over the visible tree,
  capped so a large Electron app cannot turn one click into a minute of tree traversal.
#>
function FindElementByName {
  param($Scope, [string]$Query)
  Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes

  $nameProperty = [System.Windows.Automation.AutomationElement]::NameProperty
  $condition = New-Object System.Windows.Automation.PropertyCondition($nameProperty, $Query)
  $hit = $Scope.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $condition)
  if ($null -ne $hit) { return $hit }

  $needle = $Query.ToLowerInvariant()
  $enabled = New-Object System.Windows.Automation.PropertyCondition(
    [System.Windows.Automation.AutomationElement]::IsOffscreenProperty, $false)
  $all = $Scope.FindAll([System.Windows.Automation.TreeScope]::Descendants, $enabled)

  $examined = 0
  $partial = $null
  foreach ($element in $all) {
    $examined += 1
    if ($examined -gt 4000) { break }
    $name = ''
    try { $name = [string]$element.Current.Name } catch { continue }
    if ([string]::IsNullOrEmpty($name)) { continue }
    $lower = $name.ToLowerInvariant()
    if ($lower -eq $needle) { return $element }
    if (($null -eq $partial) -and $lower.Contains($needle)) { $partial = $element }
  }
  return $partial
}

function Invoke-Click {
  $query = ''
  if ($positional.Count -gt 1) { $query = [string]$positional[1] }
  $at = [string](Flag 'at')

  if (-not [string]::IsNullOrEmpty($at)) {
    $parts = @($at -split ',')
    if ($parts.Count -lt 2) { Fail '--at expects "x,y".' 'invalid_input' }
    $x = 0
    $y = 0
    try {
      $x = [int]([string]$parts[0]).Trim()
      $y = [int]([string]$parts[1]).Trim()
    } catch {
      Fail "--at expects two whole numbers, got `"$at`"." 'invalid_input'
    }
    if (HasFlag 'app') { [void](FocusTargetApp) }
    $button = 'left'
    if (HasFlag 'right') { $button = 'right' }
    [JarvisInput]::Click($x, $y, $button, (HasFlag 'double'))
    return @{ clicked = @{ x = $x; y = $y }; via = 'coordinates' }
  }

  if ([string]::IsNullOrEmpty($query)) { Fail 'Pass either an element name or --at "x,y".' 'invalid_input' }

  Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
  $scope = [System.Windows.Automation.AutomationElement]::RootElement
  $windowRecord = $null
  if (HasFlag 'app') {
    $windowRecord = ResolveWindow -Required
    $scope = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]$windowRecord.window_id)
    if ($null -eq $scope) { Fail 'That window is not reachable through UI Automation.' 'ui_automation_failed' }
  }

  $element = FindElementByName $scope $query
  if ($null -eq $element) {
    Fail "Nothing on screen is labelled `"$query`". Take a screenshot to see what is actually there, or click by coordinates." 'element_not_found'
  }

  $name = ''
  try { $name = [string]$element.Current.Name } catch { $name = $query }

  # The Invoke pattern is how the control itself says "activate me": no cursor movement,
  # no focus theft, and it works on a window that is not in front. Preferred over a
  # synthetic click for exactly the reason the mac side prefers cua-driver over Peekaboo -
  # the user may be typing in another window while this runs.
  try {
    $invoke = $element.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
    if ($null -ne $invoke) {
      $invoke.Invoke()
      return @{ clicked = $name; via = 'invoke_pattern' }
    }
  } catch { }

  try {
    $toggle = $element.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern)
    if ($null -ne $toggle) {
      $toggle.Toggle()
      return @{ clicked = $name; via = 'toggle_pattern' }
    }
  } catch { }

  # Last resort: a real synthetic click. GetClickablePoint is what the provider itself
  # nominates as hittable; the bounding-box centre is the fallback for providers that
  # decline to answer, which is common in Chromium-based UIs.
  $clickX = $null
  $clickY = $null
  try {
    $point = $element.GetClickablePoint()
    $clickX = [int]$point.X
    $clickY = [int]$point.Y
  } catch {
    $clickX = $null
  }
  if ($null -eq $clickX) {
    $rect = $element.Current.BoundingRectangle
    if ($rect.Width -le 0 -or $rect.Height -le 0) {
      Fail "`"$name`" was found but is not clickable - it may be scrolled out of view." 'element_not_clickable'
    }
    $clickX = [int]($rect.X + ($rect.Width / 2))
    $clickY = [int]($rect.Y + ($rect.Height / 2))
  }

  if ($null -ne $windowRecord) {
    [void][JarvisWin]::Activate([IntPtr]$windowRecord.window_id)
    Start-Sleep -Milliseconds 150
  }
  $button = 'left'
  if (HasFlag 'right') { $button = 'right' }
  [JarvisInput]::Click($clickX, $clickY, $button, (HasFlag 'double'))
  return @{ clicked = $name; via = 'coordinates'; at = @{ x = $clickX; y = $clickY } }
}

# ---------------------------------------------------------------------------
# clipboard
# ---------------------------------------------------------------------------

function Invoke-Clipboard {
  if ($subcommand -eq 'get') {
    return @{ text = [string][JarvisClipboard]::GetText() }
  }
  if ($subcommand -eq 'set') {
    $text = ''
    if ($positional.Count -gt 2) { $text = [string]$positional[2] }
    [JarvisClipboard]::SetText($text)
    return @{ text = $text; set = $true }
  }
  Fail "Unknown clipboard command `"$subcommand`"." 'unknown_command'
}

# ---------------------------------------------------------------------------
# permissions
# ---------------------------------------------------------------------------

<#
  Windows has no TCC, so there is no per-app grant to report - but "nothing to grant" is
  not the same as "nothing to check". The two things that actually stop automation working
  are reported instead: whether UI Automation answers at all, and whether Jarvis is running
  at high enough integrity to send input to elevated windows (UIPI silently blocks it
  otherwise, which presents as clicks that do nothing in Task Manager or a UAC prompt).
#>
function Invoke-Permissions {
  $permissions = New-Object System.Collections.ArrayList

  $uiaOk = $false
  $uiaDetail = ''
  try {
    Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
    $root = [System.Windows.Automation.AutomationElement]::RootElement
    $uiaOk = ($null -ne $root)
  } catch {
    $uiaDetail = $_.Exception.Message
  }
  $uiaFix = ''
  if (-not $uiaOk) {
    $uiaFix = "UI Automation did not respond ($uiaDetail). This is part of Windows itself; repair it with: sfc /scannow"
  }
  [void]$permissions.Add([pscustomobject]@{
    name = 'UI Automation'
    isGranted = $uiaOk
    isRequired = $true
    grantInstructions = $uiaFix
  })

  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  $principal = New-Object Security.Principal.WindowsPrincipal($identity)
  $elevated = $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  [void]$permissions.Add([pscustomobject]@{
    name = 'Input to elevated windows'
    isGranted = $elevated
    isRequired = $false
    grantInstructions = 'Only needed to control apps running as administrator. Start Jarvis elevated if you need that; leaving it off is the safer default, and it is why a click on a UAC prompt does nothing.'
  })

  [void]$permissions.Add([pscustomobject]@{
    name = 'Screen Recording'
    isGranted = $true
    isRequired = $true
    grantInstructions = 'Windows does not gate screen capture; nothing to grant.'
  })
  [void]$permissions.Add([pscustomobject]@{
    name = 'Accessibility'
    isGranted = $true
    isRequired = $true
    grantInstructions = 'Windows does not gate synthetic input; nothing to grant.'
  })

  return @{ permissions = @($permissions) }
}

# ---------------------------------------------------------------------------
# Dispatch
# ---------------------------------------------------------------------------

try {
  $result = $null
  switch ($command) {
    'app' {
      switch ($subcommand) {
        'list'   { $result = Invoke-AppList }
        'launch' { $result = Invoke-AppLaunch }
        'quit'   { $result = Invoke-AppQuit }
        'focus'  { $result = Invoke-AppFocus }
        'hide'   { $result = Invoke-AppHide }
        default  { Fail "Unknown app command `"$subcommand`"." 'unknown_command' }
      }
    }
    'window' {
      if ($subcommand -eq 'list') { $result = Invoke-WindowList }
      else { $result = Invoke-WindowCommand $subcommand }
    }
    'screen' {
      if ($subcommand -eq 'list') { $result = Invoke-ScreenList }
      else { Fail "Unknown screen command `"$subcommand`"." 'unknown_command' }
    }
    'see'        { $result = Invoke-See }
    'click'      { $result = Invoke-Click }
    'type'       { $result = Invoke-Type }
    'press'      { $result = Invoke-Press }
    'scroll'     { $result = Invoke-Scroll }
    'clipboard'  { $result = Invoke-Clipboard }
    'permissions' { $result = Invoke-Permissions }
    'ping'       { $result = @{ ok = $true; host = 'jarvis-automation'; powershell = $PSVersionTable.PSVersion.ToString() } }
    default      { Fail "Unknown command `"$command`"." 'unknown_command' }
  }
  Write-Envelope -Data $result
  exit 0
} catch {
  Fail $_.Exception.Message 'automation_failed'
}
