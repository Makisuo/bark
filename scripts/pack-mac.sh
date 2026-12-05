#!/bin/zsh
# Usage: scripts/pack-mac.sh [--dry-run]
#
# Packs Bark for the Mac at the version in apps/shell/package.json, into release/: the notarized
# installer (Bark-<version>-arm64.dmg), the zip of the notarized app that in-app updates download
# (Bark-<version>-arm64.zip) and the feed that offers it (RELEASES.json). scripts/release.sh runs it on a
# Mac, and the Release workflow (.github/workflows/release.yaml) on a macOS runner.
#
# Signs with BARK_SIGN_IDENTITY, or the Developer ID Application identity in the keychain. Notarizes with
# Apple's notarytool when ASC_KEY_PATH, ASC_KEY_ID and ASC_ISSUER_ID name an App Store Connect API key (as
# in CI), and with `asc` otherwise. The feed links to BARK_RELEASES_REPO (Makisuo/bark-releases by default)
# and carries BARK_RELEASE_NOTES_FILE's Markdown. Needs Google Chrome, for the installer's background.
#
# Bark runs on castlabs' Electron, which plays Widevine DRM video. Streaming sites (Prime Video, Netflix)
# send keys only to an app whose Electron castlabs' EVS has signed for VMP, which must happen before Apple's
# signing: with EVS_ACCOUNT_NAME and EVS_PASSWD (a castlabs EVS account) set, the app is VMP-signed by
# castlabs' client, which `uvx` runs (https://docs.astral.sh/uv/; castlabs ships it only for Python). Without them it is left unsigned for VMP, and
# protected video does not play in it; a release (not a --dry-run) refuses that.
# --dry-run signs everything and notarizes nothing.
set -euo pipefail

DRY_RUN=${1:-}
RELEASES_REPO=${BARK_RELEASES_REPO:-Makisuo/bark-releases}
NOTES_FILE=${BARK_RELEASE_NOTES_FILE:-}
ROOT=${0:A:h:h}
cd $ROOT

step() { print -P "%F{yellow}==>%f $1" }

VERSION=$(bun -e "console.log((await Bun.file('apps/shell/package.json').json()).version)")
IDENTITY=${BARK_SIGN_IDENTITY:-$(security find-identity -v -p codesigning | sed -n 's/.*"\(Developer ID Application:[^"]*\)".*/\1/p' | head -1)}
[[ -n $IDENTITY ]] || { echo "no Developer ID Application identity in the keychain" >&2; exit 1; }
[[ -z $NOTES_FILE || -f $NOTES_FILE ]] || { echo "no notes file at $NOTES_FILE" >&2; exit 1; }
VMP_SIGN=
if [[ -n ${EVS_ACCOUNT_NAME:-} && -n ${EVS_PASSWD:-} ]]; then
	VMP_SIGN=1
elif [[ $DRY_RUN != --dry-run ]]; then
	echo "set EVS_ACCOUNT_NAME and EVS_PASSWD (castlabs EVS) to VMP-sign the release" >&2
	exit 1
fi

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
ARCH=arm64
DMG=$ROOT/release/Bark-$VERSION-$ARCH.dmg
mkdir -p $ROOT/release

# --- Build -----------------------------------------------------------------------------------------
step "Building $VERSION"
(cd apps/ui && bunx vite build >/dev/null)
(cd apps/shell && bun run build >/dev/null)
(cd apps/cli && bun run build >/dev/null)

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
console.log((await Bun.file(Bun.resolveSync('electron/package.json', '$ROOT/apps/shell')).json()).version)
" > $WORK/electron-version
(cd $WORK/app && npm install --omit=dev --no-audit --no-fund --silent)

# --- The command line tool: signed on its own, with the JIT its Bun runtime needs, and left alone by the
# app's signing (`--osx-sign.ignore` below), which would sign it again without those entitlements. --------
mkdir -p $WORK/cli
cp apps/cli/dist/bark $WORK/cli/bark
codesign --force --options runtime --timestamp --entitlements apps/cli/entitlements.plist -s "$IDENTITY" $WORK/cli/bark

# --- Icon --------------------------------------------------------------------------------------------
mkdir -p $WORK/Bark.iconset
for size in 16 32 128 256 512; do
	sips -z $size $size assets/brand/app-icon.png --out $WORK/Bark.iconset/icon_${size}x${size}.png >/dev/null
	sips -z $((size * 2)) $((size * 2)) assets/brand/app-icon.png --out $WORK/Bark.iconset/icon_${size}x${size}@2x.png >/dev/null
done
iconutil -c icns $WORK/Bark.iconset -o $WORK/Bark.icns

# --- Package and sign ----------------------------------------------------------------------------
# castlabs' Electron (`45.5.0+wvcus`) is downloaded from their releases, named as Electron's are.
ELECTRON_VERSION=$(cat $WORK/electron-version)
step "Packaging Bark.app on Electron $ELECTRON_VERSION"
bunx @electron/packager@18.4.4 $WORK/app Bark \
	--platform=darwin --arch=$ARCH --electron-version=$ELECTRON_VERSION \
	--download.mirrorOptions.mirror=https://github.com/castlabs/electron-releases/releases/download/ \
	--out=$WORK/out --overwrite --no-prune \
	--icon=$WORK/Bark.icns --extra-resource=$WORK/ui --extra-resource=$WORK/cli/bark \
	--app-bundle-id=dev.bark.browser --app-version=$VERSION \
	--app-category-type=public.app-category.productivity \
	--protocol=http --protocol-name="Web site URL" \
	--protocol=https --protocol-name="Secure web site URL" >/dev/null
APP=$WORK/out/Bark-darwin-$ARCH/Bark.app

# VMP first: Apple's signing below then seals the signature EVS leaves in Electron's framework.
if [[ -n $VMP_SIGN ]]; then
	step "VMP-signing Bark.app with castlabs EVS"
	evs() { uvx --from castlabs-evs "$@" }
	evs evs-account reauth --account-name "$EVS_ACCOUNT_NAME" --passwd "$EVS_PASSWD" >/dev/null
	evs evs-vmp sign-pkg $WORK/out/Bark-darwin-$ARCH
	evs evs-vmp verify-pkg $WORK/out/Bark-darwin-$ARCH
else
	step "Not VMP-signing (no EVS account): protected video will not play in this build"
fi

step "Signing Bark.app"
bunx --package @electron/osx-sign@1.3.3 electron-osx-sign $APP \
	--identity="$IDENTITY" --ignore='Contents/Resources/bark$' --version=${ELECTRON_VERSION%%+*} >/dev/null
codesign --verify --deep --strict $APP
$APP/Contents/Resources/bark --version | grep -qx "bark v$VERSION" || { echo "the bundled bark does not run" >&2; exit 1; }

# --- Updates: the notarized app, zipped, and its feed ----------------------------------------------
# Squirrel.Mac (apps/shell/src/updater.ts) updates from a zip of the app, not the DMG, and the zip must
# hold a notarized app with its ticket stapled: notarize a zip of the app, staple the app, zip it again.
# The installer below is then made from the stapled app. A dry run zips the signed app unnotarized.
UPDATE_ZIP=$ROOT/release/Bark-$VERSION-$ARCH.zip
UPDATE_FEED=$ROOT/release/RELEASES.json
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
bun apps/shell/scripts/update-feed.ts write $VERSION $RELEASES_REPO $UPDATE_FEED "$NOTES_FILE"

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
