#!/usr/bin/env bash
# The site's PNG icons, drawn from the brand's (`assets/brand`), for what does not take `favicon.svg`: the
# home-screen icon iOS asks for (`apple-touch-icon.png`, the mark on the app icon's paper, edge to edge,
# since iOS rounds its corners itself), and the app icon's squircle at 32 and 192 pixels for tabs and
# Android. Run it from anywhere when the brand changes; it needs `rsvg-convert` and `magick`
# (`brew install librsvg imagemagick`). The PNGs are committed.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/../../.." && pwd)
BRAND=$ROOT/assets/brand
PUBLIC=$ROOT/apps/web/public
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

# The mark on its 64-unit grid, which keeps its own clear space round it.
rsvg-convert -w 150 -h 150 "$BRAND/mark-color.svg" -o "$WORK/mark.png"
magick -size 180x180 gradient:'#FFFFFF-#F2F2F4' "$WORK/mark.png" -gravity center -composite \
	-strip "$PUBLIC/apple-touch-icon.png"

# The squircle without the shadow round it: it sits 100 in from each edge of the 1024 icon.
rsvg-convert -w 1024 -h 1024 "$BRAND/app-icon.svg" -o "$WORK/app-icon.png"
for size in 32 192; do
	magick "$WORK/app-icon.png" -crop 824x824+100+100 +repage -resize ${size}x${size} -strip \
		"$PUBLIC/icon-$size.png"
done
