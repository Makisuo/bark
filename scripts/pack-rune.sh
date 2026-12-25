#!/bin/zsh
# Usage: scripts/pack-rune.sh [--dry-run]
#
# Packs Bark for the Mac at the version in apps/shell/package.json, for Apple Silicon (Bark has no Intel
# app), into release/: the notarized installer (Bark-<version>-arm64.dmg), the zip of the notarized app
# that in-app updates download (Bark-<version>-arm64.zip) and the feed that offers it (RELEASES.json;
# apps/shell/src/updates.ts). It runs on an Apple Silicon Mac. The Release workflow
# (.github/workflows/release.yaml) runs it on a macOS runner; on a Mac, `scripts/release.sh <version>
# --dry-run` packs without releasing.
#
# Bark.app is two processes and what they carry (docs/releasing.md):
#   Contents/MacOS/Bark              the launcher (apps/shell/native/launcher.swift), which starts
#   Contents/Resources/app/bark-shell
#                                    the shell, compiled ahead of time with Bun (apps/shell/scripts/rune.ts),
#                                    which starts and keeps up
#   Contents/MacOS/bark-rune         the native window (apps/ui/native/rune), with
#   Contents/Frameworks/libBarkNative.dylib, its Swift half, and Chromium's pages (docs/rune-chromium.md):
#   Contents/Frameworks/Chromium Embedded Framework.framework
#                                    CEF: Bark's build of it (scripts/fetch-cef.sh), or the stock one the
#                                    `cef` crate downloaded (scripts/rune.ts);
#   Contents/Frameworks/bark-rune Helper.app, bark-rune Helper (GPU).app, (Renderer), (Plugin), (Alerts)
#                                    Chromium's other processes, as CEF lays an app out on macOS, named for
#                                    the executable that starts them (CEF's rule; a path given instead would
#                                    run every kind from one helper). Each runs the same small executable
#                                    (apps/shell/native/chromium/helper), which enters Chromium's sandbox
#                                    and loads the framework beside it. LSUIElement, so none shows in the
#                                    Dock; the Renderer and the GPU process may JIT
#                                    (apps/shell/macos/helper-*.entitlements).
#   Contents/Resources/app/          bark-shell and what it loads beside it: the widget and haptics helpers,
#                                    the styled shots' 3D stage (shot-stage.js),
#                                    the USB security key helper, widget.js, the intro's sound and grain.
#   Contents/Resources/dock-icons/   the app icons' pictures for the Dock; Resources/bark, the command line
#                                    tool; Bark.icns and Assets.car, the app's icon.
#   Contents/Resources/NOTICE-blocking.md
#                                    the licences and attribution of the blocking lists the app carries;
#                                    NOTICE-browser-icons.md, those of the other browsers' logos.
#
# With EVS_ACCOUNT_NAME and EVS_PASSWD (a castlabs EVS account, docs/releasing.md) it first VMP-signs
# Chromium for Widevine, with castlabs' Python client (python3). Signs with BARK_SIGN_IDENTITY, or the
# Developer ID Application identity in the keychain, every binary inside out with the hardened runtime and
# a timestamp. Notarizes with Apple's notarytool when
# ASC_KEY_PATH, ASC_KEY_ID and ASC_ISSUER_ID name an App Store Connect API key (as in CI), and with `asc`
# otherwise. The feed links to BARK_RELEASES_REPO (Makisuo/bark-releases by default) and carries
# BARK_RELEASE_NOTES_FILE's Markdown. Needs Xcode 26 (for the icon), Rust,
# Bun 1.5 or later (which compiles the shell ahead of time), and Google Chrome (for the installer's background).
# --dry-run signs everything and notarizes nothing.
set -euo pipefail

DRY_RUN=
while (( $# )); do
	case $1 in
		--dry-run) DRY_RUN=--dry-run ;;
		*) echo "usage: scripts/pack-rune.sh [--dry-run]" >&2; exit 1 ;;
	esac
	shift
done
[[ $(uname -m) == arm64 ]] || { echo "Bark packs on an Apple Silicon Mac" >&2; exit 1; }
# Apple Silicon, in file names and Bun's targets.
ARCH=arm64
RELEASES_REPO=${BARK_RELEASES_REPO:-Makisuo/bark-releases}
NOTES_FILE=${BARK_RELEASE_NOTES_FILE:-}
# The oldest macOS Bark runs on; apps/shell/scripts/rune.ts builds for it.
MINIMUM_MACOS=13.0
# castlabs' EVS client, which VMP-signs Chromium when EVS_ACCOUNT_NAME and EVS_PASSWD are set.
EVS_VERSION=1.3.4
ROOT=${0:A:h:h}
cd $ROOT

step() { print -P "%F{yellow}==>%f $1" }

VERSION=$(bun -e "console.log((await Bun.file('apps/shell/package.json').json()).version)")
IDENTITY=${BARK_SIGN_IDENTITY:-$(security find-identity -v -p codesigning | sed -n 's/.*"\(Developer ID Application:[^"]*\)".*/\1/p' | head -1)}
[[ -n $IDENTITY ]] || { echo "no Developer ID Application identity in the keychain" >&2; exit 1; }
[[ -z $NOTES_FILE || -f $NOTES_FILE ]] || { echo "no notes file at $NOTES_FILE" >&2; exit 1; }
TRIPLE=aarch64-apple-darwin
MACHO_ARCH=arm64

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

# Signs one file or bundle with the hardened runtime and a timestamp. Every file signed asks Apple's
# timestamp server, and from CI one of them now and then gets no answer ("A timestamp was expected but was
# not found"), so it tries a few times before giving up.
sign() {
	local entitlements=$1; shift
	local args=(--force --options runtime --timestamp -s "$IDENTITY")
	[[ -n $entitlements ]] && args+=(--entitlements $entitlements)
	for attempt in 1 2 3 4; do
		codesign $args "$@" && return 0
		[[ $attempt == 4 ]] && { echo "signing $* failed $attempt times" >&2; return 1; }
		echo "signing $* failed (attempt $attempt), trying again in $((attempt * 15))s" >&2
		sleep $((attempt * 15))
	done
}

WORK=$(mktemp -d)
trap 'rm -rf $WORK' EXIT
DMG=$ROOT/release/Bark-$VERSION-$ARCH.dmg
mkdir -p $ROOT/release

# --- Build ---------------------------------------------------------------------------------------
step "Building $VERSION for $ARCH"
# What ships is the published framework, never a local one being tried (apps/shell/scripts/rune.ts).
unset BARK_CEF_FRAMEWORK
(cd apps/shell && bun run build >/dev/null)
DIST=apps/shell/dist/rune
RUNE=$DIST/release/bark-rune
lipo $RUNE -verify_arch $MACHO_ARCH || { echo "$RUNE is not built for $ARCH" >&2; exit 1; }
for helper in widget haptics; do lipo $DIST/$helper -verify_arch $MACHO_ARCH; done
# Chromium's helper processes, for bark-rune Helper.app and its variants.
cargo build --locked --release --quiet --manifest-path apps/shell/native/chromium/helper/Cargo.toml \
	--target $TRIPLE --target-dir $DIST
CHROMIUM_HELPER=$DIST/$TRIPLE/release/bark-chromium-helper
# The framework to pack, which the shell's build chose and checked (scripts/fetch-cef.sh) and Frameworks/ in
# dist/rune points at: Bark's build of it, with the codecs and Bark's patches (chromium/cef-build.json), or the
# stock one, with a warning, when there is none. bark-rune finds what the patches add at run time.
CEF_FRAMEWORK="$DIST/Frameworks/Chromium Embedded Framework.framework"
[[ -d $CEF_FRAMEWORK ]] || { echo "the shell's build left no Chromium Embedded Framework (is BARK_CHROMIUM=0 set?)" >&2; exit 1; }
CEF_FRAMEWORK=${CEF_FRAMEWORK:A}
# The USB security key helper's PIN prompt (apps/shell/src/engine/webauthn/host.ts).
cargo build --locked --release --quiet --manifest-path apps/shell/native/security-key/Cargo.toml \
	--target $TRIPLE --target-dir apps/shell/dist/keys
SECURITY_KEY=apps/shell/dist/keys/$TRIPLE/release/bark-security-key
# The command line tool: a Bun binary, signed with the JIT its runtime needs. (In a folder of its own: the
# app executable, Bark, would be the same file on a case-insensitive disk.)
mkdir -p $WORK/cli
bun build apps/cli/src/main.ts --compile --target=bun-darwin-$ARCH --outfile $WORK/cli/bark >/dev/null
# The shell, which the build compiled ahead of time for this Mac (apps/shell/scripts/rune.ts).
SHELL_EXE=$DIST/bark-shell
lipo $SHELL_EXE -verify_arch $MACHO_ARCH || { echo "$SHELL_EXE is not built for $ARCH" >&2; exit 1; }

# --- Icon ----------------------------------------------------------------------------------------
# The Icon Composer document (assets/brand/Bark.icon) compiles to an asset catalog, which macOS 26 draws in
# the appearance the user picked (light, dark, clear or tinted), and a flat Bark.icns for older macOS.
mkdir -p $WORK/icon
xcrun actool assets/brand/Bark.icon --compile $WORK/icon --app-icon Bark --platform macosx \
	--target-device mac --minimum-deployment-target $MINIMUM_MACOS --enable-on-demand-resources NO \
	--development-region en --output-partial-info-plist $WORK/icon-info.plist >/dev/null
[[ -f $WORK/icon/Assets.car && -f $WORK/icon/Bark.icns ]] ||
	{ echo "actool did not compile assets/brand/Bark.icon (it needs Xcode 26)" >&2; exit 1; }
(( $(ls $DIST/dock-icons/*.png | wc -l) == $(ls -d assets/brand/app-icons/*.icon | wc -l) + 2 )) ||
	{ echo "the shell's build did not render every app icon (it needs Xcode 26)" >&2; exit 1; }

# --- Stage Bark.app ------------------------------------------------------------------------------
step "Staging Bark.app"
APP=$WORK/out/Bark.app
C=$APP/Contents
mkdir -p $C/MacOS $C/Frameworks $C/Resources/app
# One bundle executable (`CFBundleExecutable = Bark`): when opened by macOS directly it runs the launcher
# (`Launcher.swift`), and when spawned by `bark-shell` with `BARK_RUNE_NATIVE=1` it runs Rune and Chromium.
# Keeping Rune/Chromium as `CFBundleExecutable` lets macOS AMFI honor `Contents/embedded.provisionprofile`
# (Touch ID keychain group and Apple's browser passkey capability) for the browser process itself.
cp $RUNE $C/MacOS/Bark
# Bark names its Swift half by the path Cargo built it at: point it into the app instead.
NATIVE_LIB=$(otool -L $C/MacOS/Bark | awk '/libBarkNative\.dylib/ { print $1 }')
[[ -f $NATIVE_LIB ]] || { echo "Bark does not link libBarkNative.dylib" >&2; exit 1; }
cp $NATIVE_LIB $C/Frameworks/libBarkNative.dylib
install_name_tool -id @rpath/libBarkNative.dylib $C/Frameworks/libBarkNative.dylib
install_name_tool -change $NATIVE_LIB @executable_path/../Frameworks/libBarkNative.dylib $C/MacOS/Bark
# Chromium: the framework, copied whole (Bark loads it at run time, from ../Frameworks), and a helper
# app for each kind of process Chromium starts, which CEF finds by this executable's name beside the framework.
CEF="$C/Frameworks/Chromium Embedded Framework.framework"
ditto $CEF_FRAMEWORK $CEF
HELPERS=("Bark Helper" "Bark Helper (GPU)" "Bark Helper (Renderer)" "Bark Helper (Plugin)"
	"Bark Helper (Alerts)")
for helper in $HELPERS; do
	H="$C/Frameworks/$helper.app/Contents"
	mkdir -p $H/MacOS
	cp $CHROMIUM_HELPER "$H/MacOS/$helper"
	# What each kind is to the system: an app of Bark's, with no Dock icon or menu of its own.
	kind=${${helper#Bark Helper}//[^A-Za-z]/}
	hplist() { /usr/libexec/PlistBuddy -c "$1" $H/Info.plist >/dev/null }
	hplist "Add :CFBundleDevelopmentRegion string en"
	hplist "Add :CFBundleExecutable string $helper"
	hplist "Add :CFBundleIdentifier string dev.bark.browser.helper${kind:+.${kind:l}}"
	hplist "Add :CFBundleInfoDictionaryVersion string 6.0"
	hplist "Add :CFBundleName string Bark Helper${kind:+ ($kind)}"
	hplist "Add :CFBundleDisplayName string Bark Helper${kind:+ ($kind)}"
	hplist "Add :CFBundlePackageType string APPL"
	hplist "Add :CFBundleShortVersionString string $VERSION"
	hplist "Add :CFBundleVersion string $VERSION"
	hplist "Add :LSMinimumSystemVersion string $MINIMUM_MACOS"
	hplist "Add :LSUIElement bool true"
	hplist "Add :NSSupportsAutomaticGraphicsSwitching bool true"
	# As Chrome's helpers: its allocator replaces the system's nano zone, which must then be off.
	hplist "Add :LSEnvironment dict"
	hplist "Add :LSEnvironment:MallocNanoZone string 0"
	plutil -lint -s $H/Info.plist
done
cp $DIST/{bark-shell,widget.js,shot-stage.js,widget,haptics,intro.mp3,welcome.mp3,intro-specks-1.png,intro-specks-2.png,intro-specks-3.png} $C/Resources/app/
cp $SECURITY_KEY $C/Resources/app/bark-security-key
cp -R $DIST/dock-icons $C/Resources/dock-icons
cp $WORK/cli/bark $C/Resources/bark
! cmp -s $C/MacOS/Bark $C/Resources/bark || { echo "the launcher is the command line tool" >&2; exit 1; }
cp $WORK/icon/Bark.icns $WORK/icon/Assets.car $C/Resources/
cp apps/shell/src/blocking/NOTICE.md $C/Resources/NOTICE-blocking.md
cp apps/ui/public/browser-icons/NOTICE.md $C/Resources/NOTICE-browser-icons.md
# Nothing in the app may name a file on the Mac that built it. (The helpers are one file, checked once:
# otool takes "Bark Helper (GPU)" for a member of an archive.)
for binary in $C/MacOS/* $C/Frameworks/*.dylib "$C/Frameworks/Bark Helper.app/Contents/MacOS/Bark Helper"; do
	! otool -L $binary | tail -n +2 | grep -v -e '^\s*/System/' -e '^\s*/usr/lib/' -e '@rpath/' -e '@executable_path/' ||
		{ echo "${binary:t} links a library outside the app and the system" >&2; exit 1; }
done
for binary in $C/MacOS/* $C/Frameworks/*.dylib $C/Frameworks/*.app/Contents/MacOS/* "$CEF/Chromium Embedded Framework" \
	$CEF/Libraries/*.dylib $C/Resources/app/{bark-shell,widget,haptics,bark-security-key} $C/Resources/bark; do
	lipo $binary -verify_arch $MACHO_ARCH || { echo "${binary:t} does not run on $ARCH" >&2; exit 1; }
done

plist() { /usr/libexec/PlistBuddy -c "$1" $C/Info.plist >/dev/null }
plist "Add :CFBundleDevelopmentRegion string en"
plist "Add :CFBundleExecutable string Bark"
plist "Add :CFBundleIdentifier string dev.bark.browser"
plist "Add :CFBundleInfoDictionaryVersion string 6.0"
plist "Add :CFBundleName string Bark"
plist "Add :CFBundleDisplayName string Bark"
plist "Add :CFBundlePackageType string APPL"
plist "Add :CFBundleShortVersionString string $VERSION"
# Version 1 installers start the shell directly on a match. Give them a nonmatching
# version so even the update from those builds opens Bark.app through Launch Services.
plist "Add :BarkUpdatePreflight integer 2"
# This Bark can be opened before the one it replaces has quit: it waits for the profile (`ProfileLock`).
plist "Add :BarkUpdateOverlap integer 1"
# This Bark can patch itself into the next (apps/shell/src/update-patch.ts): the format it reads.
plist "Add :BarkUpdatePatch integer 1"
plist "Add :CFBundleVersion string $VERSION"
plist "Add :CFBundleIconFile string Bark"
plist "Add :CFBundleIconName string Bark"
plist "Add :LSMinimumSystemVersion string $MINIMUM_MACOS"
plist "Add :LSApplicationCategoryType string public.app-category.productivity"
# Safe Browsing's Google API key (docs/releasing.md, "Safe Browsing"): the launcher hands it to Chromium. Without
# one Bark's Chromium asks Google for no list updates. Never committed: a secret of the release's own.
[[ -z ${BARK_GOOGLE_API_KEY:-} ]] || plist "Add :BarkGoogleAPIKey string $BARK_GOOGLE_API_KEY"
plist "Add :NSHighResolutionCapable bool true"
plist "Add :NSSupportsAutomaticGraphicsSwitching bool true"
plist "Add :NSHumanReadableCopyright string Bark is MIT licensed."
# A browser: the system may open web links in it, and web pages on disk.
plist "Add :CFBundleURLTypes array"
plist "Add :CFBundleURLTypes:0 dict"
plist "Add :CFBundleURLTypes:0:CFBundleURLName string Web site URL"
plist "Add :CFBundleURLTypes:0:CFBundleURLSchemes array"
plist "Add :CFBundleURLTypes:0:CFBundleURLSchemes:0 string http"
plist "Add :CFBundleURLTypes:1 dict"
plist "Add :CFBundleURLTypes:1:CFBundleURLName string Secure web site URL"
plist "Add :CFBundleURLTypes:1:CFBundleURLSchemes array"
plist "Add :CFBundleURLTypes:1:CFBundleURLSchemes:0 string https"
plist "Add :CFBundleDocumentTypes array"
plist "Add :CFBundleDocumentTypes:0 dict"
plist "Add :CFBundleDocumentTypes:0:CFBundleTypeName string Web page"
plist "Add :CFBundleDocumentTypes:0:CFBundleTypeRole string Viewer"
plist "Add :CFBundleDocumentTypes:0:LSHandlerRank string Alternate"
plist "Add :CFBundleDocumentTypes:0:LSItemContentTypes array"
plist "Add :CFBundleDocumentTypes:0:LSItemContentTypes:0 string public.html"
plist "Add :CFBundleDocumentTypes:0:LSItemContentTypes:1 string public.xhtml"
# What macOS says when a page asks for each (`usageDescriptions` in PageEngine.swift).
plist "Add :NSCameraUsageDescription string A website you visit in Bark wants to use your camera."
plist "Add :NSMicrophoneUsageDescription string A website you visit in Bark wants to use your microphone."
plist "Add :NSLocationWhenInUseUsageDescription string A website you visit in Bark wants to know your location."
plist "Add :NSLocationUsageDescription string A website you visit in Bark wants to know your location."
plist "Add :NSBluetoothAlwaysUsageDescription string A website you visit in Bark wants to use Bluetooth to sign in with a passkey on another device."
# What macOS says when it asks whether Bark may reach the local network, the first time a page there is opened.
plist "Add :NSLocalNetworkUsageDescription string Bark opens websites and devices on your local network, such as your router, when you visit them."
# Pages load from anywhere, as in any browser.
plist "Add :NSAppTransportSecurity dict"
plist "Add :NSAppTransportSecurity:NSAllowsArbitraryLoads bool true"
print -n 'APPL????' > $C/PkgInfo
plutil -lint -s $C/Info.plist

# --- VMP, with castlabs EVS ------------------------------------------------------------------------
# Widevine gives its best streams only to a browser whose CDM host castlabs' EVS signed for VMP (docs/
# releasing.md). On macOS that comes before Apple's signing, which then seals the signatures with the rest.
# Chromium checks the process the CDM runs in, `bark-rune Helper`, and the framework, each against a
# signature CEF looks for beside it: the helper's in the app's Resources, the framework's in its own.
# `vmp sign-pkg` knows Electron's layout, not CEF's, so each is signed on its own (`vmp sign`), which needs
# an EVS account with castlabs' VMP for custom Chromium (3PL). Without EVS_ACCOUNT_NAME and EVS_PASSWD the
# app is left unsigned for VMP, and Widevine plays at its lowest level, where the site allows it at all; so
# it is when EVS refuses to sign (an account not yet granted VMP for custom Chromium), with a warning.
no_vmp() {
	[[ ${GITHUB_ACTIONS:-} == true ]] && echo "::warning title=No VMP::$1" || step $1
}
if [[ -n ${EVS_ACCOUNT_NAME:-} && -n ${EVS_PASSWD:-} ]]; then
	step "VMP-signing Chromium with castlabs EVS"
	python3 -m venv $WORK/evs
	$WORK/evs/bin/python -m pip install --quiet --disable-pip-version-check castlabs-evs==$EVS_VERSION
	# The client reads the account from EVS_ACCOUNT_NAME and EVS_PASSWD, and asks nothing (EVS_NO_ASK).
	evs() { EVS_NO_ASK=1 $WORK/evs/bin/python -m "$@" }
	evs castlabs_evs.account reauth >/dev/null
	VMP_HOST="$C/Frameworks/Bark Helper.app/Contents/MacOS/Bark Helper"
	VMP_SIGNATURES=("$C/Resources/Bark Helper.sig" "$CEF/Resources/Chromium Embedded Framework.sig")
	if evs castlabs_evs.vmp sign $VMP_HOST $VMP_SIGNATURES[1] &&
		evs castlabs_evs.vmp sign "$CEF/Chromium Embedded Framework" $VMP_SIGNATURES[2] &&
		[[ -s $VMP_SIGNATURES[1] && -s $VMP_SIGNATURES[2] ]]; then
		:
	else
		# Half a VMP signature is none: Chromium checks both.
		rm -f $VMP_SIGNATURES
		no_vmp "castlabs EVS did not VMP-sign Chromium: Widevine plays at its lowest level"
	fi
else
	no_vmp "Not VMP-signing (EVS_ACCOUNT_NAME and EVS_PASSWD are not set): Widevine plays at its lowest level"
fi

# --- Sign, inside out ----------------------------------------------------------------------------
# Touch ID passkeys need a keychain group, and iCloud Keychain passkeys need Apple's managed
# web-browser.public-key-credential capability. macOS honors either only with a provisioning profile for
# dev.bark.browser embedded in the app (without a matching profile AMFI kills the app at launch).
step "Signing Bark.app"
ENTITLEMENTS=$WORK/Bark.entitlements
cp apps/shell/macos/Bark.entitlements $ENTITLEMENTS
PROFILE=apps/shell/macos/Bark.provisionprofile
EMBEDDED_PROFILE=
if [[ -f $PROFILE ]]; then
	security cms -D -i $PROFILE > $WORK/profile.plist
	TEAM=$(plutil -extract TeamIdentifier.0 raw -o - $WORK/profile.plist)
	[[ $(plutil -extract 'Entitlements.com\.apple\.application-identifier' raw -o - $WORK/profile.plist) == $TEAM.dev.bark.browser ]] ||
		{ echo "$PROFILE is not for dev.bark.browser" >&2; exit 1; }
	[[ $(plutil -extract ExpirationDate raw -o - $WORK/profile.plist) > $(date -u +%Y-%m-%dT%H:%M:%SZ) ]] ||
		{ echo "$PROFILE has expired" >&2; exit 1; }
	if [[ $IDENTITY == *"($TEAM)"* ]]; then
		cp $PROFILE $C/embedded.provisionprofile
		EMBEDDED_PROFILE=1
		CLAIMED=$(scripts/profile-entitlements.sh $WORK/profile.plist $ENTITLEMENTS)
		step $CLAIMED
		plutil -lint -s $ENTITLEMENTS
	else
		step "Signing identity ($IDENTITY) does not match $PROFILE's team ($TEAM): packing without passkey entitlements"
	fi
else
	step "No provisioning profile at $PROFILE: Touch ID passkeys will not be available in this build"
fi
sign "" $C/Frameworks/libBarkNative.dylib
# Chromium: the framework's libraries, the framework, then each helper with what its processes need. V8
# in the Renderer and SwiftShader in the GPU process write code to run (allow-jit); the rest run none.
sign "" $CEF/Libraries/*.dylib
sign "" $CEF
for helper in $HELPERS; do
	case $helper in
		*'(Renderer)') sign apps/shell/macos/helper-renderer.entitlements "$C/Frameworks/$helper.app" ;;
		*'(GPU)') sign apps/shell/macos/helper-gpu.entitlements "$C/Frameworks/$helper.app" ;;
		# The utility processes, among them Widevine's CDM, Google's library (helper.entitlements).
		'Bark Helper') sign apps/shell/macos/helper.entitlements "$C/Frameworks/$helper.app" ;;
		*) sign "" "$C/Frameworks/$helper.app" ;;
	esac
done
sign "" $C/Resources/app/widget $C/Resources/app/haptics $C/Resources/app/bark-security-key
sign apps/cli/entitlements.plist $C/Resources/bark
sign apps/shell/macos/shell.entitlements $C/Resources/app/bark-shell
sign $ENTITLEMENTS $APP
codesign --verify --deep --strict $APP
for code in $CEF $C/Frameworks/*.app; do codesign --verify --deep --strict $code; done
for code in $APP $C/MacOS/* $C/Frameworks/*.dylib $CEF $CEF/Libraries/*.dylib $C/Frameworks/*.app \
	$C/Frameworks/*.app/Contents/MacOS/* $C/Resources/app/{bark-shell,widget,haptics,bark-security-key} $C/Resources/bark; do
	# Notarizing needs the hardened runtime on every executable.
	[[ $(codesign -dv $code 2>&1) == *'flags='*'(runtime)'* ]] || { echo "${code:t} is not signed with the hardened runtime" >&2; exit 1; }
done
[[ $(codesign -dv $C/MacOS/Bark 2>&1) == *$'\nIdentifier=dev.bark.browser\n'* ]] ||
	{ echo "Bark is not signed as dev.bark.browser, so 1Password will not trust it" >&2; exit 1; }
if [[ -n $EMBEDDED_PROFILE ]]; then
	[[ $(codesign -d --entitlements - --xml $APP 2>/dev/null) == *"$TEAM.dev.bark.browser.webauthn"* ]] ||
		{ echo "Bark.app is missing its WebAuthn keychain group entitlement" >&2; exit 1; }
	# Prove macOS AMFI honors the embedded provisioning profile on Bark.app's executable (an unsatisfied
	# entitlement kills it with SIGKILL / 137; `--fixture` on a shipped build exits 2 without starting AppKit).
	fixture_rc=0
	BARK_HEADLESS=1 $C/MacOS/Bark --fixture >/dev/null 2>&1 || fixture_rc=$?
	(( fixture_rc == 2 )) ||
		{ echo "Bark.app executable was rejected at launch (exit $fixture_rc; AMFI provisioning profile mismatch?)" >&2; exit 1; }
fi
# Nothing in the app points outside it, which notarizing refuses.
for link in ${(f)"$(find $APP -type l)"}; do
	[[ ${link:A} == $APP/* ]] || { echo "${link#$APP/} points outside the app" >&2; exit 1; }
done
# Each helper may JIT where its processes need to, and load another team's library (Widevine's CDM) only
# in the one that runs it, and no more.
for helper in $HELPERS; do
	granted=$(codesign -d --entitlements - --xml "$C/Frameworks/$helper.app" 2>/dev/null)
	jit=$(print -r -- $granted | grep -c allow-jit || true)
	foreign=$(print -r -- $granted | grep -c disable-library-validation || true)
	case $helper in
		*'(Renderer)'|*'(GPU)') (( jit == 1 && foreign == 0 )) ;;
		'Bark Helper') (( jit == 0 && foreign == 1 )) ;;
		*) (( jit == 0 && foreign == 0 )) ;;
	esac || { echo "$helper is not signed with its entitlements" >&2; exit 1; }
done
# The shell may JIT as Bun's runtime does (apps/shell/macos/shell.entitlements). What runs here: the
# command line tool. (The shell would start Bark: the smoke run before packing runs it.)
[[ $(codesign -d --entitlements - --xml $C/Resources/app/bark-shell 2>/dev/null) == *allow-jit* ]] ||
	{ echo "bark-shell is not signed with its entitlements" >&2; exit 1; }
[[ $($C/Resources/bark --version) == "bark v$VERSION" ]] || { echo "the bundled bark does not run" >&2; exit 1; }

# --- Updates: the notarized app, zipped, and its feed ----------------------------------------------
# An update downloads the zip of the app (apps/shell/src/macos/Updater.ts), not the DMG, and the zip holds a
# notarized app with its ticket stapled: notarize a zip of the app, staple the app, zip it again. The
# installer below is then made from the stapled app. A dry run zips the signed app unnotarized.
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
# The app as packed, beside what ships, to try: `open release/Bark-<version>-<arch>.app`.
rm -rf $ROOT/release/Bark-$VERSION-$ARCH.app
ditto $APP $ROOT/release/Bark-$VERSION-$ARCH.app

# --- Installer, notarized ------------------------------------------------------------------------
step "Making the installer"
apps/shell/scripts/dmg/make-dmg.sh $APP $DMG >/dev/null
codesign -s "$IDENTITY" --timestamp $DMG
if [[ $DRY_RUN == --dry-run ]]; then
	step "Dry run: $DMG and ${UPDATE_ZIP:t} are signed, not notarized"
	exit 0
fi

step "Notarizing the installer (this takes a few minutes)"
notarize $DMG
# `asc notarization staple` staples fine but then fails its own check because stapling changed the file.
xcrun stapler staple -q $DMG
xcrun stapler validate -q $DMG
spctl -a -t open --context context:primary-signature -v $DMG
step "Packed $DMG, $UPDATE_ZIP and $UPDATE_FEED"
