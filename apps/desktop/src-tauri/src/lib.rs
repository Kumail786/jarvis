use std::net::{SocketAddr, TcpStream};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

use tauri::menu::{Menu, MenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Manager, WindowEvent};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};

const DAEMON_PORT: u16 = 4317;

fn daemon_is_listening() -> bool {
  let addr: SocketAddr = ([127, 0, 0, 1], DAEMON_PORT).into();
  TcpStream::connect_timeout(&addr, Duration::from_millis(300)).is_ok()
}

/// The daemon (packages/tasks + friends, run via apps/cli) is a plain Node process, not
/// something Tauri's sidecar bundling covers out of the box — that would mean vendoring a
/// full Node runtime plus every native addon (better-sqlite3, Playwright's Chromium, and on
/// macOS Peekaboo) into the bundle, which is real installer engineering beyond this pass.
/// This resolves the CLI entry point from the checkout this app was *built* on, via a path
/// baked in at compile time — it makes the app double-clickable and self-starting on this
/// machine, not a portable installer for other machines.
fn cli_entry_path() -> std::path::PathBuf {
  std::path::Path::new(concat!(env!("CARGO_MANIFEST_DIR"), "/../../cli/dist/index.js")).to_path_buf()
}

/// Starts the daemon without flashing a console window.
///
/// On Windows, spawning `node` from a GUI application allocates a console for the child,
/// which appears as an empty black window that then sits in the taskbar for as long as
/// Jarvis is running. CREATE_NO_WINDOW (0x08000000) suppresses it. There is no equivalent
/// problem on macOS, so the two paths differ only by that flag.
fn spawn_daemon(entry: &std::path::Path) -> std::io::Result<std::process::Child> {
  let mut command = Command::new("node");
  command
    .arg(entry)
    .arg("start")
    .stdin(Stdio::null())
    .stdout(Stdio::null())
    .stderr(Stdio::null());

  #[cfg(windows)]
  command.creation_flags(0x0800_0000);

  command.spawn()
}

/// The user's home directory, whatever the platform calls it.
///
/// `HOME` is not set on Windows — a bare `env::var("HOME")` there fails, and the webview
/// never gets the token, so the dashboard silently never connects.
fn home_directory() -> Option<std::path::PathBuf> {
  std::env::var_os("HOME")
    .or_else(|| std::env::var_os("USERPROFILE"))
    .map(std::path::PathBuf::from)
    .or_else(|| {
      // Domain-joined Windows machines sometimes have USERPROFILE unset in a service-like
      // context but still expose the two halves it is built from.
      let drive = std::env::var_os("HOMEDRIVE")?;
      let path = std::env::var_os("HOMEPATH")?;
      let mut combined = std::path::PathBuf::from(drive);
      combined.push(path);
      Some(combined)
    })
}

/// Shows a blocking native alert so a failure is visible to whoever double-clicked the
/// app, not just to something reading Console.app — the daemon failing to start used to
/// be silent (`log::warn!`/`log::error!` only), which is unusable for a non-technical user.
fn alert_daemon_failed(app: &AppHandle, detail: &str) {
  log::error!("Jarvis daemon didn't come up: {detail}");
  app
    .dialog()
    .message(format!(
      "Jarvis couldn't start.\n\n{detail}\n\nMake sure Node.js is installed and on PATH, and that \
       this app wasn't moved out of the folder it was built in — see the setup guide in the repo's README."
    ))
    .kind(MessageDialogKind::Error)
    .title("Jarvis")
    .blocking_show();
}

fn ensure_daemon_running(app: AppHandle) {
  if daemon_is_listening() {
    log::info!("Jarvis daemon already running on port {DAEMON_PORT}");
    return;
  }

  let entry = cli_entry_path();
  if !entry.exists() {
    alert_daemon_failed(
      &app,
      &format!(
        "{} doesn't exist (run `pnpm --filter @jarvis/cli build`, or reinstall with the install script).",
        entry.display()
      ),
    );
    return;
  }

  log::info!("No Jarvis daemon found — starting one from {}", entry.display());
  let spawned = spawn_daemon(&entry);

  if let Err(error) = spawned {
    alert_daemon_failed(&app, &format!("Failed to launch the Node process: {error}"));
    return;
  }
  log::info!("Jarvis daemon launch requested.");

  // The daemon takes a moment to bind its port; confirm it actually came up rather than
  // assuming a successful `spawn()` means a working daemon.
  let deadline = Instant::now() + Duration::from_secs(10);
  while Instant::now() < deadline {
    if daemon_is_listening() {
      log::info!("Jarvis daemon is up on port {DAEMON_PORT}");
      return;
    }
    std::thread::sleep(Duration::from_millis(300));
  }
  alert_daemon_failed(&app, "The daemon process started but never opened its port.");
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
/// Reads the daemon's shared secret so the webview can authenticate its WebSocket.
///
/// The token is deliberately not embedded in the frontend bundle or passed on a URL the
/// page could leak — the webview asks for it at runtime, and only this app can read the
/// file (mode 0600 on macOS, a single-user ACL on Windows; see apps/server/src/auth.ts).
/// Returns an error while the daemon is still starting and has yet to write it, which the
/// frontend retries.
#[tauri::command]
fn daemon_token() -> Result<String, String> {
  let home = home_directory().ok_or_else(|| "Could not determine the home directory".to_string())?;
  let path = home.join(".jarvis").join("daemon-token");
  std::fs::read_to_string(&path)
    .map(|token| token.trim().to_string())
    .map_err(|error| format!("Could not read {}: {error}", path.display()))
}

pub fn run() {
  tauri::Builder::default()
    .plugin(tauri_plugin_dialog::init())
    .invoke_handler(tauri::generate_handler![daemon_token])
    .setup(|app| {
      if cfg!(debug_assertions) {
        app.handle().plugin(
          tauri_plugin_log::Builder::default()
            .level(log::LevelFilter::Info)
            .build(),
        )?;
      }

      // Off the main thread: a blocking TCP connect_timeout would otherwise stall
      // window creation for up to 300ms on the common "daemon already up" path.
      let daemon_check_handle = app.handle().clone();
      std::thread::spawn(move || ensure_daemon_running(daemon_check_handle));

      let open_item = MenuItem::with_id(app, "open", "Open Jarvis", true, None::<&str>)?;
      let quit_item = MenuItem::with_id(app, "quit", "Quit Jarvis", true, None::<&str>)?;
      let tray_menu = Menu::with_items(app, &[&open_item, &quit_item])?;

      // A monochrome "template" glyph, not the full-color app icon — macOS re-tints
      // template images for the current menu bar (light/dark), which a colored icon
      // can't do and would look visibly wrong in one of the two menu bar themes.
      // Windows has no such convention: its notification area shows the icon as-is, and a
      // monochrome glyph there just looks washed out, so it gets the real app icon.
      let tray_icon = if cfg!(target_os = "macos") {
        tauri::image::Image::from_path(concat!(env!("CARGO_MANIFEST_DIR"), "/icons/tray-icon.png"))
          .unwrap_or_else(|_| app.default_window_icon().cloned().unwrap())
      } else {
        app.default_window_icon().cloned().unwrap()
      };

      TrayIconBuilder::new()
        .icon(tray_icon)
        .icon_as_template(cfg!(target_os = "macos"))
        .menu(&tray_menu)
        .show_menu_on_left_click(true)
        .on_menu_event(|app, event| match event.id.as_ref() {
          "open" => {
            if let Some(window) = app.get_webview_window("main") {
              let _ = window.show();
              let _ = window.set_focus();
            }
          }
          "quit" => app.exit(0),
          _ => {}
        })
        .build(app)?;

      // Closing the window hides it (Jarvis keeps running in the tray, matching the
      // daemon's own lifecycle — quitting the app is a deliberate tray action, not an
      // accidental red-button click) rather than tearing down the whole process.
      if let Some(window) = app.get_webview_window("main") {
        let window_clone = window.clone();
        window.on_window_event(move |event| {
          if let WindowEvent::CloseRequested { api, .. } = event {
            api.prevent_close();
            let _ = window_clone.hide();
          }
        });
      }

      Ok(())
    })
    .run(tauri::generate_context!())
    .expect("error while running tauri application");
}
