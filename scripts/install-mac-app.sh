#!/usr/bin/env bash
# Builds Jarvis and installs it into /Applications as a real, double-clickable app.
#
# This intentionally does not sign or notarize anything (see README's Security Model) —
# it's a local build-and-copy, not App Store distribution. The installed app still runs
# its daemon from inside this checkout (apps/desktop/src-tauri/src/lib.rs resolves the
# CLI entry point relative to where it was built), so don't move or delete this folder
# after running this script.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

echo "==> Building the Jarvis workspace"
pnpm build

echo "==> Building the Jarvis.app bundle (this can take a while on a clean Rust cache)"
pnpm --filter @jarvis/desktop tauri:build

BUNDLE_DIR="apps/desktop/src-tauri/target/release/bundle/macos"
APP_SRC="$BUNDLE_DIR/Jarvis.app"

if [ ! -d "$APP_SRC" ]; then
  echo "error: expected to find $APP_SRC after the build, but it doesn't exist." >&2
  echo "Check the tauri:build output above for errors." >&2
  exit 1
fi

APP_DEST="/Applications/Jarvis.app"

if [ -d "$APP_DEST" ]; then
  if [ -t 0 ]; then
    read -r -p "Jarvis.app already exists in /Applications — replace it? [y/N] " REPLY
    case "$REPLY" in
      [yY]*) ;;
      *) echo "Leaving the existing install in place. Nothing changed."; exit 0 ;;
    esac
  fi
  rm -rf "$APP_DEST"
fi

echo "==> Installing to $APP_DEST"
if command -v ditto >/dev/null 2>&1; then
  ditto "$APP_SRC" "$APP_DEST"
else
  cp -R "$APP_SRC" "$APP_DEST"
fi

echo
echo "Jarvis is installed. Open it from Finder → Applications, or search \"Jarvis\" in Spotlight."
