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
#
# Bark runs on castlabs' Electron, which plays Widevine DRM video. Streaming sites (Prime Video, Netflix)
# send keys only to an app whose Electron castlabs' EVS has signed for VMP, which must happen before Apple's
# signing: with EVS_ACCOUNT_NAME and EVS_PASSWD (a castlabs EVS account) set, the app is VMP-signed by
# castlabs' client, which `uvx` runs (https://docs.astral.sh/uv/; castlabs ships it only for Python). Without them it is left unsigned for VMP, and
# protected video does not play in it; a release (not a --dry-run) refuses that.
# --dry-run signs everything and notarizes nothing.
#
# Touch ID signs in to sites with passkeys Bark keeps in the keychain (apps/shell/src/engine/electron/
# ElectronEngine.ts). That needs the app signed with a keychain group, an entitlement macOS honors only with
# a provisioning profile for dev.bark.browser embedded in the app (without one it kills the app at launch).
# The Developer ID profile is apps/shell/macos/Bark.provisionprofile; without it Bark packs with no Touch ID.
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
# Include the browser bundles for styled shots and sandboxed sidebar widgets.
cp apps/shell/dist/{main.js,shot-stage.js,widget-runtime.js,*.cjs,haptics,floating-pip.node} $WORK/app/dist/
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
(cd $WORK/app && npm install --omit=dev --ignore-scripts --no-audit --no-fund --silent)

# --- The command line tool: signed on its own, with the JIT its Bun runtime needs, and left alone by the
# app's signing (`--osx-sign.ignore` below), which would sign it again without those entitlements. --------
mkdir -p $WORK/cli
bun build apps/cli/src/main.ts --compile --target=bun-darwin-$ARCH --outfile $WORK/cli/bark >/dev/null
codesign --force --options runtime --timestamp --entitlements apps/cli/entitlements.plist -s "$IDENTITY" $WORK/cli/bark

# --- Icon --------------------------------------------------------------------------------------------
# The Icon Composer document (assets/brand/Bark.icon) compiles to an asset catalog, which macOS 26 draws in
# the appearance the user picked (light, dark, clear or tinted), and a flat Bark.icns for older macOS.
# Needs Xcode 26's actool.
mkdir -p $WORK/icon
xcrun actool assets/brand/Bark.icon --compile $WORK/icon --app-icon Bark --platform macosx \
	--target-device mac --minimum-deployment-target 12.0 --enable-on-demand-resources NO \
	--development-region en --output-partial-info-plist $WORK/icon-info.plist >/dev/null
[[ -f $WORK/icon/Assets.car && -f $WORK/icon/Bark.icns ]] ||
	{ echo "actool did not compile assets/brand/Bark.icon (it needs Xcode 26)" >&2; exit 1; }
# The app icons Settings offers, as the Dock's pictures, which the shell's build rendered: each alternate,
# and Bark's own in light and dark. They go in Resources/dock-icons (apps/shell/src/app-icon.ts).
(( $(ls apps/shell/dist/dock-icons/*.png | wc -l) == $(ls -d assets/brand/app-icons/*.icon | wc -l) + 2 )) ||
	{ echo "the shell's build did not render every app icon (it needs Xcode 26)" >&2; exit 1; }

# --- Package and sign ----------------------------------------------------------------------------
# The app goes into app.asar, but for what must be a real file: the haptics helper, which is spawned
# (apps/shell/src/haptics.ts), and the Picture in Picture addon, which is loaded as a library. Both stay
# beside it in app.asar.unpacked and are signed there with the rest. The fuses are flipped after packing
# and before signing, since flipping them changes the Electron binary the signature covers.
# castlabs' Electron (`45.5.0+wvcus`) is downloaded from their releases, named as Electron's are.
ELECTRON_VERSION=$(cat $WORK/electron-version)
step "Packaging Bark.app on Electron $ELECTRON_VERSION"
bunx @electron/packager@18.4.4 $WORK/app Bark \
	--platform=darwin --arch=$ARCH --electron-version=$ELECTRON_VERSION \
	--download.mirrorOptions.mirror=https://github.com/castlabs/electron-releases/releases/download/ \
	--out=$WORK/out --overwrite --no-prune --asar.unpack='{*.node,haptics}' \
	--icon=$WORK/icon/Bark.icns --extra-resource=$WORK/ui --extra-resource=apps/shell/dist/dock-icons --extra-resource=$WORK/cli/bark \
	--app-bundle-id=dev.bark.browser --app-version=$VERSION \
	--app-category-type=public.app-category.productivity \
	--protocol=http --protocol-name="Web site URL" \
	--protocol=https --protocol-name="Secure web site URL" >/dev/null
APP=$WORK/out/Bark-darwin-$ARCH/Bark.app
[[ -f $APP/Contents/Resources/app.asar && ! -e $APP/Contents/Resources/app ]] || { echo "Bark.app is not packed into app.asar" >&2; exit 1; }
plutil -extract ElectronAsarIntegrity xml1 -o /dev/null $APP/Contents/Info.plist || { echo "Info.plist carries no hash of app.asar" >&2; exit 1; }
# The asset catalog beside the .icns, named in Info.plist: macOS 26 prefers it, older macOS ignores it.
cp $WORK/icon/Assets.car $APP/Contents/Resources/
plutil -replace CFBundleIconName -string Bark $APP/Contents/Info.plist

step "Flipping Electron's fuses"
bun apps/shell/scripts/fuses.ts $APP

# VMP after the fuses, which change the framework EVS signs, and before Apple's signing, which seals it.
if [[ -n $VMP_SIGN ]]; then
	step "VMP-signing Bark.app with castlabs EVS"
	evs() { uvx --from castlabs-evs==1.3.3 "$@" }
	evs evs-account reauth --account-name "$EVS_ACCOUNT_NAME" --passwd "$EVS_PASSWD" >/dev/null
	evs evs-vmp sign-pkg $WORK/out/Bark-darwin-$ARCH
	evs evs-vmp verify-pkg $WORK/out/Bark-darwin-$ARCH
else
	step "Not VMP-signing (no EVS account): protected video will not play in this build"
fi

step "Signing Bark.app"
# Every file signed asks Apple's timestamp server, hundreds in all, and from CI one of them now and then
# gets no answer ("A timestamp was expected but was not found"). Signing again replaces every signature,
# so try a few times before giving up.
for attempt in 1 2 3 4; do
	bunx --package @electron/osx-sign@1.3.3 electron-osx-sign $APP --identity="$IDENTITY" --platform=darwin \
		--version=${ELECTRON_VERSION%%+*} --ignore='Contents/Resources/bark$' >/dev/null && break
	[[ $attempt == 4 ]] && { echo "Signing Bark.app failed $attempt times" >&2; exit 1; }
	echo "Signing Bark.app failed (attempt $attempt), trying again in $((attempt * 30))s" >&2
	sleep $((attempt * 30))
done
# Widevine's CDM is Google's dylib, signed by Google's team, and loads in the plain `Bark Helper` (a utility
# process, not the Plugin helper). Under the hardened runtime that helper refuses a library another team
# signed ("mapping process and mapped file have different Team IDs"), so every protected video fails with
# a MediaKeys error. Re-sign the helper with library validation off, as Chrome and Spotify ship theirs, and
# then the app, whose seal covers the helper.
HELPER="$APP/Contents/Frameworks/Bark Helper.app"
codesign -d --entitlements :- "$HELPER" > $WORK/helper.plist 2>/dev/null
/usr/libexec/PlistBuddy -c 'Set :com.apple.security.cs.disable-library-validation true' $WORK/helper.plist 2>/dev/null ||
	/usr/libexec/PlistBuddy -c 'Add :com.apple.security.cs.disable-library-validation bool true' $WORK/helper.plist
codesign -d --entitlements :- $APP > $WORK/app.plist 2>/dev/null
PROFILE=apps/shell/macos/Bark.provisionprofile
if [[ -f $PROFILE ]]; then
	# An entitlement the profile does not allow gets the app killed at launch, so check it first.
	security cms -D -i $PROFILE > $WORK/profile.plist
	TEAM=$(plutil -extract TeamIdentifier.0 raw -o - $WORK/profile.plist)
	[[ $(plutil -extract 'Entitlements.com\.apple\.application-identifier' raw -o - $WORK/profile.plist) == $TEAM.dev.bark.browser ]] ||
		{ echo "$PROFILE is not for dev.bark.browser" >&2; exit 1; }
	[[ $(plutil -extract ExpirationDate raw -o - $WORK/profile.plist) > $(date -u +%Y-%m-%dT%H:%M:%SZ) ]] ||
		{ echo "$PROFILE has expired" >&2; exit 1; }
	cp $PROFILE $APP/Contents/embedded.provisionprofile
	plist() { /usr/libexec/PlistBuddy -c "$1" $WORK/app.plist }
	plist "Add :com.apple.application-identifier string $TEAM.dev.bark.browser"
	plist "Add :com.apple.developer.team-identifier string $TEAM"
	plist "Add :keychain-access-groups array"
	plist "Add :keychain-access-groups:0 string $TEAM.dev.bark.browser.webauthn"
else
	step "No provisioning profile at $PROFILE: Touch ID will not sign in to sites in this build"
fi
codesign --force --options runtime --timestamp --entitlements $WORK/helper.plist -s "$IDENTITY" "$HELPER"
codesign --force --options runtime --timestamp --entitlements $WORK/app.plist -s "$IDENTITY" $APP
[[ $(codesign -d --entitlements - "$HELPER" 2>&1) == *disable-library-validation* ]] ||
	{ echo "Bark Helper.app cannot load the Widevine CDM" >&2; exit 1; }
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
