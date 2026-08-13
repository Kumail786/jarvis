use std::process::Command;

/// Records the absolute path of the Node that built this app.
///
/// The bundled app is launched from Finder, which supplies a minimal PATH containing no
/// Node, so the runtime resolver in lib.rs cannot rely on `node` being findable. The build
/// runs from a shell that demonstrably *has* a working Node — it just ran vite — so that
/// path is the single best hint available, and baking it in costs nothing.
///
/// The empty fallback keeps a Node-less build compiling; the resolver simply probes it,
/// finds nothing, and moves on to the next candidate.
fn build_node_path() -> String {
  Command::new("sh")
    .arg("-c")
    .arg("command -v node")
    .output()
    .ok()
    .filter(|output| output.status.success())
    .and_then(|output| String::from_utf8(output.stdout).ok())
    .map(|path| path.trim().to_string())
    .filter(|path| !path.is_empty())
    .unwrap_or_default()
}

fn main() {
  println!("cargo:rustc-env=JARVIS_BUILD_NODE={}", build_node_path());
  tauri_build::build()
}
