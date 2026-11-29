#!/bin/sh
# Builds MyazinAlerts.app, Myazin Alerts' macOS notifier, into the installed mod's bin/ (or the
# folder given), with Herdr's icon, signed for this Mac. Needs swiftc and codesign, from Xcode's
# Command Line Tools: xcode-select --install.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
out=${1:-${HERDR_APP_HOME:-$HOME/.config/herdr-app}/mods/myazin-alerts/bin}
app="$out/MyazinAlerts.app"

[ "$(uname -s)" = Darwin ] || { echo "MyazinAlerts is for macOS; Linux uses notify-send." >&2; exit 1; }
command -v swiftc >/dev/null || { echo "swiftc is missing: run xcode-select --install" >&2; exit 1; }

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/MyazinAlerts.app/Contents/MacOS" "$tmp/MyazinAlerts.app/Contents/Resources"
swiftc -O -o "$tmp/MyazinAlerts.app/Contents/MacOS/MyazinAlerts" "$here/main.swift"
cp "$here/Info.plist" "$tmp/MyazinAlerts.app/Contents/Info.plist"
# The icon: the person's own Herdr icon (a 1024px PNG in app-icon/), else Herdr's, from wherever
# macOS knows Herdr is; without either the banner shows a blank one.
res="$tmp/MyazinAlerts.app/Contents/Resources"
own=$(find "${HERDR_APP_HOME:-$HOME/.config/herdr-app}/app-icon" -maxdepth 1 -name '*.png' 2>/dev/null | sort | head -n 1)
if [ -n "$own" ]; then
  iconset="$tmp/MyazinAlerts.iconset"
  mkdir -p "$iconset"
  for size in 16 32 128 256 512; do
    sips -z "$size" "$size" "$own" --out "$iconset/icon_${size}x${size}.png" >/dev/null
    sips -z $((size * 2)) $((size * 2)) "$own" --out "$iconset/icon_${size}x${size}@2x.png" >/dev/null
  done
  iconutil -c icns -o "$res/MyazinAlerts.icns" "$iconset"
  echo "Icon: $own"
else
  herdr=$(mdfind "kMDItemCFBundleIdentifier == 'dev.herdr.app'" 2>/dev/null | head -n 1)
  icon="${herdr:-/Applications/Herdr.app}/Contents/Resources/Herdr.icns"
  if [ -f "$icon" ]; then cp "$icon" "$res/MyazinAlerts.icns"; else echo "No icon found; the banner shows a blank one." >&2; fi
fi
codesign --force --sign - "$tmp/MyazinAlerts.app"

mkdir -p "$out"
rm -rf "$app"
mv "$tmp/MyazinAlerts.app" "$app"
echo "Built $app"
