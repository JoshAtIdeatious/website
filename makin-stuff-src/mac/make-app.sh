#!/bin/bash
# Builds Makin' Stuff.app: a double-clickable Mac app with the whole site bundled inside.
set -euo pipefail
cd "$(dirname "$0")/.."
APP="Makin' Stuff.app"

npm run build >/dev/null

rm -rf "$APP"
osacompile -o "$APP" -e '
on run
  set res to POSIX path of (path to me) & "Contents/Resources/forge/"
  do shell script quoted form of (res & "launch.sh") & " > /dev/null 2>&1 &"
end run'

RES="$APP/Contents/Resources"
mkdir -p "$RES/forge"
cp -R dist "$RES/forge/site"
cp mac/server.py mac/launch.sh "$RES/forge/"
chmod +x "$RES/forge/launch.sh"

# App icon
ICONSET="$(mktemp -d)/MakinStuff.iconset"
mkdir -p "$ICONSET"
for s in 16 32 128 256 512; do
  sips -z $s $s mac/icon-1024.png --out "$ICONSET/icon_${s}x${s}.png" >/dev/null
  sips -z $((s*2)) $((s*2)) mac/icon-1024.png --out "$ICONSET/icon_${s}x${s}@2x.png" >/dev/null
done
iconutil -c icns "$ICONSET" -o "$RES/applet.icns"

PLIST="$APP/Contents/Info.plist"
plutil -replace CFBundleName -string "Makin' Stuff" "$PLIST"
/usr/libexec/PlistBuddy -c "Add :CFBundleIdentifier string com.forge.cad" "$PLIST" 2>/dev/null || /usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier com.forge.cad" "$PLIST"
/usr/libexec/PlistBuddy -c "Add :LSUIElement bool true" "$PLIST" 2>/dev/null || true
codesign --force --deep -s - "$APP" 2>/dev/null || true
touch "$APP"
echo "Built $APP"
