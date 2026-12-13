#!/usr/bin/env bash
# Put the owner's Herdr icon on Herdr.app as a custom Finder icon, the same as
# pasting a picture into the app's Get Info window. An app update replaces the
# bundle and the icon with it, so run this again after updating Herdr.
#
# Usage: set-app-icon.sh [path/to/Herdr.app [path/to/icon.png]]
#
# Without arguments it looks for Herdr.app in ~/Applications and /Applications
# and takes ~/.config/herdr-app/app-icon/ram.png. A missing app or picture is
# not an error: there is nothing to do. macOS only.
set -euo pipefail

if [ "$(uname -s)" != "Darwin" ]; then
  echo "set-app-icon: macOS only; skipped." >&2
  exit 0
fi

png="${2:-${HERDR_APP_HOME:-$HOME/.config/herdr-app}/app-icon/ram.png}"
app="${1:-}"
if [ -z "$app" ]; then
  for candidate in "$HOME/Applications/Herdr.app" "/Applications/Herdr.app"; do
    if [ -d "$candidate" ]; then
      app="$candidate"
      break
    fi
  done
fi

if [ -z "$app" ] || [ ! -d "$app" ]; then
  echo "set-app-icon: Herdr.app not found; skipped." >&2
  exit 0
fi
if [ ! -r "$png" ]; then
  echo "set-app-icon: $png is missing; skipped." >&2
  exit 0
fi

# Finder keeps a custom icon in a file called "Icon" plus a carriage return in
# the bundle root. It is newer than the picture while the icon is current.
icon_file="$app/$(printf 'Icon\r')"
if [ "$icon_file" -nt "$png" ]; then
  echo "set-app-icon: $app already has the icon."
  exit 0
fi

# NSWorkspace with a nil image would remove a custom icon, so refuse a picture
# AppKit cannot read.
result="$(osascript -l JavaScript -e '
  ObjC.import("AppKit");
  function run(argv) {
    var image = $.NSImage.alloc.initWithContentsOfFile(argv[0]);
    if (image.isNil() || image.size.width === 0) return "unreadable";
    var done = $.NSWorkspace.sharedWorkspace.setIconForFileOptions(image, argv[1], 0);
    return done ? "ok" : "refused";
  }
' "$png" "$app")"

case "$result" in
  ok) echo "set-app-icon: $app now shows $png." ;;
  unreadable)
    echo "set-app-icon: $png is not a readable image." >&2
    exit 1
    ;;
  *)
    echo "set-app-icon: macOS refused to change the icon of $app." >&2
    exit 1
    ;;
esac
