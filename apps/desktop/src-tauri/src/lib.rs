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

/// The daemon needs Node 22 or newer (see the root package.json `engines`).
const MIN_NODE_MAJOR: u32 = 22;

/// Returns the interpreter's major version, or None if it isn't a working Node.
fn node_major(candidate: &std::path::Path) -> Option<u32> {
  let output = Command::new(candidate).arg("-p").arg("process.versions.node").output().ok()?;
  if !output.status.success() {
    return None;
  }
  let version = String::from_utf8(output.stdout).ok()?;
  version.trim().split('.').next()?.parse().ok()
}

/// Finds a Node new enough to run the daemon.
///
/// An app launched from Finder does NOT inherit a login shell's PATH — it gets roughly
/// `/usr/bin:/bin:/usr/sbin:/sbin`, which on a normal Mac contains no Node at all. Spawning a
/// bare `node` therefore works under `tauri dev` (launched from a terminal) and fails the
/// moment the bundled app is double-clicked, with the only symptom being a window that never
/// connects. So candidates are probed explicitly.
///
/// Each one is version-checked rather than merely existence-checked, because "some Node" is
/// not good enough: this machine has four, and two of them are v20, which the daemon's
/// dependencies do not run on. Picking the first Node on disk would fail confusingly at
/// require-time instead of here.
fn resolve_node() -> Option<std::path::PathBuf> {
  let mut candidates: Vec<std::path::PathBuf> = Vec::new();

  // An explicit override wins, so a user with an unusual install can always point at it.
  if let Ok(explicit) = std::env::var("JARVIS_NODE") {
    candidates.push(explicit.into());
  }

  // The Node that built this app: whatever the developer had working at build time.
  candidates.push(env!("JARVIS_BUILD_NODE").into());

  candidates.push("/opt/homebrew/bin/node".into());
  candidates.push("/usr/local/bin/node".into());

  // nvm installs live outside every system path; newest first so an upgrade is picked up.
  if let Ok(home) = std::env::var("HOME") {
    let versions = std::path::Path::new(&home).join(".nvm/versions/node");
    if let Ok(entries) = std::fs::read_dir(&versions) {
      let mut found: Vec<_> = entries.flatten().map(|entry| entry.path()).collect();
      found.sort();
      found.reverse();
      candidates.extend(found.into_iter().map(|path| path.join("bin/node")));
    }
  }

  // Last resort: ask a login shell, which sources the profile that sets up nvm/asdf/etc.
  if let Ok(shell) = std::env::var("SHELL") {
    if let Ok(output) = Command::new(shell).arg("-lc").arg("command -v node").output() {
      if let Ok(path) = String::from_utf8(output.stdout) {
        let path = path.trim();
        if !path.is_empty() {
          candidates.push(path.into());
        }
      }
    }
  }

  for candidate in candidates {
    match node_major(&candidate) {
      Some(major) if major >= MIN_NODE_MAJOR => {
        log::info!("Using Node {major} at {}", candidate.display());
        return Some(candidate);
      }
      Some(major) => log::debug!("Skipping Node {major} at {} (need >= {MIN_NODE_MAJOR})", candidate.display()),
      None => {}
    }
  }

  None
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

  let Some(node) = resolve_node() else {
    log::error!(
      "Can't auto-start the Jarvis daemon — no Node >= {MIN_NODE_MAJOR} found. \
       Set JARVIS_NODE to a Node binary, or start the daemon yourself with `jarvis start`."
    );
    return;
  };

  log::info!("No Jarvis daemon found — starting one from {}", entry.display());
  let spawned = Command::new(&node)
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
      // Logging in release too, not just debug. A packaged app that fails to start its
      // daemon or fails to load its frontend has no terminal attached, so gating this on
      // debug_assertions makes exactly the failures that only happen when packaged
      // invisible. Webview console output is forwarded here as well.
      app.handle().plugin(
        tauri_plugin_log::Builder::default()
          .level(log::LevelFilter::Info)
          .build(),
      )?;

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
