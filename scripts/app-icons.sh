#!/bin/zsh
# Usage: scripts/app-icons.sh
#
# Renders the pictures Settings ▸ Appearance ▸ App icon shows (apps/ui/public/app-icons/*.webp) from the
# Icon Composer documents: Bark's own (assets/brand/Bark.icon), light and dark, and each alternate
# (assets/brand/app-icons/*.icon). Run it after changing one, and commit what it writes. The Dock's larger
# pictures are rendered by the shell's build instead (apps/shell/scripts/build.ts), and not committed.
#
# Needs Xcode 26 (its Icon Composer's ictool) and cwebp (`brew install webp`).
set -euo pipefail
ROOT=${0:A:h:h}
cd $ROOT

ICTOOL="$(xcode-select -p)/../Applications/Icon Composer.app/Contents/Executables/ictool"
[[ -x $ICTOOL ]] || { echo "no Icon Composer at $ICTOOL: select Xcode 26 with xcode-select" >&2; exit 1; }
command -v cwebp >/dev/null || { echo "cwebp is missing: brew install webp" >&2; exit 1; }

OUT=apps/ui/public/app-icons
WORK=$(mktemp -d)
trap 'rm -rf $WORK' EXIT
mkdir -p $OUT

# 128 pixels: the picker draws them at 52 points and the chosen one at 64, on a 2x screen.
render() {
	"$ICTOOL" $1 --export-image --output-file $WORK/$2.png --platform macOS --rendition $3 \
		--width 128 --height 128 --scale 1 >/dev/null
	cwebp -quiet -q 90 -alpha_q 100 $WORK/$2.png -o $OUT/$2.webp
}

render assets/brand/Bark.icon Default Default
render assets/brand/Bark.icon Default-Dark Dark
for icon in assets/brand/app-icons/*.icon; do
	render $icon ${icon:t:r} Default
done
echo "Rendered $(ls $OUT | wc -l | tr -d ' ') pictures into $OUT"
