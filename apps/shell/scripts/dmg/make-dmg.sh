#!/bin/zsh
# Usage: make-dmg.sh <Bark.app> <out.dmg>
# Packs a built Bark.app into a disk image whose window looks like the intro: background.html, rendered
# at 1x and 2x with headless Chrome, is its background, with Bark and Applications either side of the arrow.
set -euo pipefail
HERE=${0:A:h}
APP=${1:?usage: make-dmg.sh <Bark.app> <out.dmg>}
OUT=${2:?usage: make-dmg.sh <Bark.app> <out.dmg>}
W=$(mktemp -d)
cleanup() {
	hdiutil detach /Volumes/Bark -quiet 2>/dev/null || true
	rm -rf "$W"
}
trap cleanup EXIT

C="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
"$C" --headless=new --disable-gpu --hide-scrollbars --window-size=660,400 --force-device-scale-factor=1 --screenshot="$W/bg.png" "file://$HERE/background.html"
"$C" --headless=new --disable-gpu --hide-scrollbars --window-size=660,400 --force-device-scale-factor=2 --screenshot="$W/bg@2x.png" "file://$HERE/background.html"
mkdir -p "$W/src/.background"
tiffutil -cathidpicheck "$W/bg.png" "$W/bg@2x.png" -out "$W/src/.background/background.tiff" >/dev/null
ditto "$APP" "$W/src/Bark.app"
ln -s /Applications "$W/src/Applications"
hdiutil detach /Volumes/Bark -quiet 2>/dev/null || true
SIZE_MB=$(( $(du -sm "$W/src" | awk '{print $1}') + 128 ))
hdiutil create -quiet -srcfolder "$W/src" -volname Bark -fs HFS+ -format UDRW -size "${SIZE_MB}m" "$W/rw.dmg"
hdiutil attach -quiet -readwrite -noverify -noautoopen "$W/rw.dmg"
osascript <<'AS'
tell application "Finder"
  tell disk "Bark"
    open
    set current view of container window to icon view
    set toolbar visible of container window to false
    set statusbar visible of container window to false
    set the bounds of container window to {200, 120, 860, 548}
    set opts to the icon view options of container window
    set arrangement of opts to not arranged
    set icon size of opts to 112
    set text size of opts to 13
    set background picture of opts to file ".background:background.tiff"
    set position of item "Bark.app" of container window to {180, 186}
    set position of item "Applications" of container window to {480, 186}
    update without registering applications
    delay 2
    close
  end tell
end tell
AS
sync
hdiutil detach /Volumes/Bark -quiet
rm -f "$OUT"
hdiutil convert -quiet "$W/rw.dmg" -format UDZO -imagekey zlib-level=9 -o "$OUT"
echo "$OUT"
