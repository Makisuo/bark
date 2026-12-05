#!/bin/zsh
# Usage: scripts/pack-mac.sh [--arch arm64|x64] [--dry-run]
#
# Packs Bark for the Mac at the version in apps/shell/package.json, for Apple Silicon (arm64, the
# default) or Intel (x64), into release/: the notarized installer (Bark-<version>-<arch>.dmg), the zip of
# the notarized app that in-app updates download (Bark-<version>-<arch>.zip) and the feed that offers it
# (RELEASES.json for arm64, RELEASES-x64.json for x64; apps/shell/src/updates.ts). An Apple Silicon Mac
# packs both. The Release workflow (.github/workflows/release.yaml) runs it on a macOS runner, once per
# arch; on a Mac, `scripts/release.sh <version> --dry-run` packs without releasing.
#
# The app's code is packed into app.asar, and Electron's fuses (apps/shell/scripts/fuses.ts) are flipped
# before it is signed, so the signed Bark runs only that archive, checked against the hash its signed
# Info.plist carries, and cannot be started as plain Node or opened to a debugger.
#
# Signs with BARK_SIGN_IDENTITY, or the Developer ID Application identity in the keychain. Notarizes with
# Apple's notarytool when ASC_KEY_PATH, ASC_KEY_ID and ASC_ISSUER_ID name an App Store Connect API key (as
# in CI), and with `asc` otherwise. The feed links to BARK_RELEASES_REPO (Makisuo/bark-releases by default)
# and carries BARK_RELEASE_NOTES_FILE's Markdown. Needs Google Chrome, for the installer's background.
# --dry-run signs everything and notarizes nothing.
set -euo pipefail

DRY_RUN=
ARCH=arm64
while (( $# )); do
	case $1 in
		--dry-run) DRY_RUN=--dry-run ;;
		--arch) ARCH=${2:-}; shift ;;
		--arch=*) ARCH=${1#--arch=} ;;
		*) echo "usage: scripts/pack-mac.sh [--arch arm64|x64] [--dry-run]" >&2; exit 1 ;;
	esac
	shift
done
[[ $ARCH == arm64 || $ARCH == x64 ]] || { echo "cannot pack for ${ARCH:-nothing}: use arm64 or x64" >&2; exit 1; }
RELEASES_REPO=${BARK_RELEASES_REPO:-Makisuo/bark-releases}
NOTES_FILE=${BARK_RELEASE_NOTES_FILE:-}
ROOT=${0:A:h:h}
cd $ROOT

step() { print -P "%F{yellow}==>%f $1" }

VERSION=$(bun -e "console.log((await Bun.file('apps/shell/package.json').json()).version)")
IDENTITY=${BARK_SIGN_IDENTITY:-$(security find-identity -v -p codesigning | sed -n 's/.*"\(Developer ID Application:[^"]*\)".*/\1/p' | head -1)}
[[ -n $IDENTITY ]] || { echo "no Developer ID Application identity in the keychain" >&2; exit 1; }
[[ -z $NOTES_FILE || -f $NOTES_FILE ]] || { echo "no notes file at $NOTES_FILE" >&2; exit 1; }

# Notarizes a zip or disk image and waits, failing unless Apple accepts it.
notarize() {
	local result
	if [[ -n ${ASC_KEY_PATH:-} ]]; then
		result=$(xcrun notarytool submit $1 --key $ASC_KEY_PATH --key-id $ASC_KEY_ID --issuer $ASC_ISSUER_ID \
			--wait --timeout 1h --output-format json)
	else
		result=$(asc notarization submit --file $1 --wait --poll-interval 20s --timeout 1h --output json)
	fi
	local notarized=$(print -r -- $result | bun -e "const r = await Bun.stdin.json(); console.log(r.status ?? r.data?.attributes?.status ?? '')")
	if [[ $notarized != Accepted ]]; then
		print -r -- $result >&2
		echo "notarizing ${1:t} did not succeed: $notarized" >&2
		return 1
	fi
}

WORK=$(mktemp -d)
trap 'rm -rf $WORK' EXIT
DMG=$ROOT/release/Bark-$VERSION-$ARCH.dmg
mkdir -p $ROOT/release

# --- Build -----------------------------------------------------------------------------------------
step "Building $VERSION for $ARCH"
(cd apps/ui && bunx vite build >/dev/null)
# The haptics helper and the Picture in Picture addon are built for both arches (apps/shell/scripts/build.ts).
(cd apps/shell && bun run build >/dev/null)

# --- Stage the app: the shell's bundles, its two runtime libraries, and the UI as a resource -------
step "Staging the app"
mkdir -p $WORK/app/dist $WORK/ui
# Every preload the build makes (`*.cjs`): the shell loads each by name, and a missing one fails quietly.
cp apps/shell/dist/{main.js,*.cjs,haptics,floating-pip.node} $WORK/app/dist/
cp -R apps/ui/dist $WORK/ui/dist
bun -e "
const shell = await Bun.file('apps/shell/package.json').json()
const keep = ['electron-chrome-extensions', 'electron-chrome-web-store']
await Bun.write('$WORK/app/package.json', JSON.stringify({
	name: 'bark', productName: 'Bark', version: '$VERSION', type: 'module', main: 'dist/main.js',
	dependencies: Object.fromEntries(keep.map((name) => [name, shell.dependencies[name]])),
}, null, 2))
console.log(shell.devDependencies.electron)
" > $WORK/electron-version
(cd $WORK/app && npm install --omit=dev --no-audit --no-fund --silent)

# --- The command line tool: signed on its own, with the JIT its Bun runtime needs, and left alone by the
# app's signing (`--osx-sign.ignore` below), which would sign it again without those entitlements. --------
mkdir -p $WORK/cli
bun build apps/cli/src/main.ts --compile --target=bun-darwin-$ARCH --outfile $WORK/cli/bark >/dev/null
codesign --force --options runtime --timestamp --entitlements apps/cli/entitlements.plist -s "$IDENTITY" $WORK/cli/bark

# --- Icon --------------------------------------------------------------------------------------------
mkdir -p $WORK/Bark.iconset
for size in 16 32 128 256 512; do
	sips -z $size $size assets/brand/app-icon.png --out $WORK/Bark.iconset/icon_${size}x${size}.png >/dev/null
	sips -z $((size * 2)) $((size * 2)) assets/brand/app-icon.png --out $WORK/Bark.iconset/icon_${size}x${size}@2x.png >/dev/null
done
iconutil -c icns $WORK/Bark.iconset -o $WORK/Bark.icns

# --- Package and sign ----------------------------------------------------------------------------
# The app goes into app.asar, but for what must be a real file: the haptics helper, which is spawned
# (apps/shell/src/haptics.ts), and the Picture in Picture addon, which is loaded as a library. Both stay
# beside it in app.asar.unpacked and are signed there with the rest. The fuses are flipped after packing
# and before signing, since flipping them changes the Electron binary the signature covers.
step "Packaging Bark.app"
ELECTRON_VERSION=$(cat $WORK/electron-version)
bunx @electron/packager@18.4.4 $WORK/app Bark \
	--platform=darwin --arch=$ARCH --electron-version=$ELECTRON_VERSION \
	--out=$WORK/out --overwrite --no-prune --asar.unpack='{*.node,haptics}' \
	--icon=$WORK/Bark.icns --extra-resource=$WORK/ui --extra-resource=$WORK/cli/bark \
	--app-bundle-id=dev.bark.browser --app-version=$VERSION \
	--app-category-type=public.app-category.productivity \
	--protocol=http --protocol-name="Web site URL" \
	--protocol=https --protocol-name="Secure web site URL" >/dev/null
APP=$WORK/out/Bark-darwin-$ARCH/Bark.app
[[ -f $APP/Contents/Resources/app.asar && ! -e $APP/Contents/Resources/app ]] || { echo "Bark.app is not packed into app.asar" >&2; exit 1; }
plutil -extract ElectronAsarIntegrity xml1 -o /dev/null $APP/Contents/Info.plist || { echo "Info.plist carries no hash of app.asar" >&2; exit 1; }

step "Flipping Electron's fuses"
bun apps/shell/scripts/fuses.ts $APP

step "Signing Bark.app"
bunx --package @electron/osx-sign@1.3.3 electron-osx-sign $APP --identity="$IDENTITY" --platform=darwin \
	--version=$ELECTRON_VERSION --ignore='Contents/Resources/bark$' >/dev/null
codesign --verify --deep --strict $APP
# Notarizing needs the hardened runtime on the app.
[[ $(codesign -dv $APP 2>&1) == *'flags='*'(runtime)'* ]] || { echo "Bark.app is not signed with the hardened runtime" >&2; exit 1; }
# The x64 tool runs here only under Rosetta: check it where it can run.
if [[ $ARCH == $(uname -m | sed 's/x86_64/x64/') ]] || arch -x86_64 /usr/bin/true 2>/dev/null; then
	[[ $($APP/Contents/Resources/bark --version) == "bark v$VERSION" ]] || { echo "the bundled bark does not run" >&2; exit 1; }
fi

# --- Updates: the notarized app, zipped, and its feed ----------------------------------------------
# Squirrel.Mac (apps/shell/src/updater.ts) updates from a zip of the app, not the DMG, and the zip must
# hold a notarized app with its ticket stapled: notarize a zip of the app, staple the app, zip it again.
# The installer below is then made from the stapled app. A dry run zips the signed app unnotarized.
UPDATE_ZIP=$ROOT/release/Bark-$VERSION-$ARCH.zip
UPDATE_FEED=$ROOT/release/$([[ $ARCH == arm64 ]] && echo RELEASES.json || echo RELEASES-$ARCH.json)
if [[ $DRY_RUN != --dry-run ]]; then
	step "Notarizing the app for updates (this takes a few minutes)"
	ditto -c -k --sequesterRsrc --keepParent $APP $WORK/Bark-notarize.zip
	notarize $WORK/Bark-notarize.zip
	xcrun stapler staple -q $APP
	xcrun stapler validate -q $APP
	spctl -a -t exec -v $APP
fi
step "Zipping the app and writing the update feed"
rm -f $UPDATE_ZIP
ditto -c -k --sequesterRsrc --keepParent $APP $UPDATE_ZIP
bun apps/shell/scripts/update-feed.ts write $VERSION $RELEASES_REPO $UPDATE_FEED "$NOTES_FILE" $ARCH

# --- Installer, notarized ------------------------------------------------------------------------
step "Making the installer"
apps/shell/scripts/dmg/make-dmg.sh $APP $DMG >/dev/null
codesign -s "$IDENTITY" --timestamp $DMG
if [[ $DRY_RUN == --dry-run ]]; then
	step "Dry run: $DMG is signed, not notarized"
	exit 0
fi

step "Notarizing the installer (this takes a few minutes)"
notarize $DMG
# `asc notarization staple` staples fine but then fails its own check because stapling changed the file.
xcrun stapler staple -q $DMG
xcrun stapler validate -q $DMG
spctl -a -t open --context context:primary-signature -v $DMG
step "Packed $DMG, $UPDATE_ZIP and $UPDATE_FEED"
