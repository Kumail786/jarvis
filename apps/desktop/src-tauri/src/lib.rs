use std::net::{SocketAddr, TcpStream};
use std::process::{Command, Stdio};
use std::time::Duration;

use tauri::menu::{Menu, MenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{Manager, WindowEvent};

const DAEMON_PORT: u16 = 4317;

fn daemon_is_listening() -> bool {
  let addr: SocketAddr = ([127, 0, 0, 1], DAEMON_PORT).into();
  TcpStream::connect_timeout(&addr, Duration::from_millis(300)).is_ok()
}

/// The daemon (packages/tasks + friends, run via apps/cli) is a plain Node process, not
/// something Tauri's sidecar bundling covers out of the box — that would mean vendoring a
/// full Node runtime plus every native addon (better-sqlite3, Playwright's Chromium,
/// Peekaboo) into the bundle, which is real installer engineering beyond this pass. This
/// resolves the CLI entry point from the checkout this app was *built* on, via a path
/// baked in at compile time — it makes the app double-clickable and self-starting on this
/// Mac, not a portable installer for other machines.
fn cli_entry_path() -> std::path::PathBuf {
  std::path::Path::new(concat!(env!("CARGO_MANIFEST_DIR"), "/../../cli/dist/index.js")).to_path_buf()
}

fn ensure_daemon_running() {
  if daemon_is_listening() {
    log::info!("Jarvis daemon already running on port {DAEMON_PORT}");
    return;
  }

  let entry = cli_entry_path();
  if !entry.exists() {
    log::warn!(
      "Can't auto-start the Jarvis daemon — {} doesn't exist (run `pnpm --filter @jarvis/cli build`).",
      entry.display()
    );
    return;
  }

  log::info!("No Jarvis daemon found — starting one from {}", entry.display());
  let spawned = Command::new("node")
    .arg(&entry)
    .arg("start")
    .stdin(Stdio::null())
    .stdout(Stdio::null())
    .stderr(Stdio::null())
    .spawn();

  match spawned {
    Ok(_) => log::info!("Jarvis daemon launch requested."),
    Err(error) => log::error!("Failed to launch the Jarvis daemon: {error}"),
  }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
/// Reads the daemon's shared secret so the webview can authenticate its WebSocket.
///
/// The token is deliberately not embedded in the frontend bundle or passed on a URL the
/// page could leak — the webview asks for it at runtime, and only this app can read the
/// 0600 file. Returns an error while the daemon is still starting and has yet to write it,
/// which the frontend retries.
#[tauri::command]
fn daemon_token() -> Result<String, String> {
  let home = std::env::var("HOME").map_err(|_| "HOME is not set".to_string())?;
  let path = std::path::Path::new(&home).join(".jarvis").join("daemon-token");
  std::fs::read_to_string(&path)
    .map(|token| token.trim().to_string())
    .map_err(|error| format!("Could not read {}: {error}", path.display()))
}

pub fn run() {
  tauri::Builder::default()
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
      std::thread::spawn(ensure_daemon_running);

      let open_item = MenuItem::with_id(app, "open", "Open Jarvis", true, None::<&str>)?;
      let quit_item = MenuItem::with_id(app, "quit", "Quit Jarvis", true, None::<&str>)?;
      let tray_menu = Menu::with_items(app, &[&open_item, &quit_item])?;

      // A monochrome "template" glyph, not the full-color app icon — macOS re-tints
      // template images for the current menu bar (light/dark), which a colored icon
      // can't do and would look visibly wrong in one of the two menu bar themes.
      let tray_icon = tauri::image::Image::from_path(concat!(env!("CARGO_MANIFEST_DIR"), "/icons/tray-icon.png"))
        .unwrap_or_else(|_| app.default_window_icon().cloned().unwrap());

      TrayIconBuilder::new()
        .icon(tray_icon)
        .icon_as_template(true)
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
