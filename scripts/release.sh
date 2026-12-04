#!/bin/zsh
# Usage: scripts/release.sh <version> [--dry-run]      e.g. scripts/release.sh 0.1.2
#
# Builds Bark and its `bark` command line tool (also the MCP server), packs them into a signed Bark.app
# and the intro-styled installer, notarizes and staples the disk image with `asc`, then bumps the version
# on main, tags it, and publishes the DMG as a release on the public releases repo (BARK_RELEASES_REPO, Makisuo/bark-releases by default). This repo is private,
# so its commits stay out of the notes: put what changed, as Markdown, in BARK_RELEASE_NOTES_FILE. Needs: a Developer ID Application identity in the keychain, `asc` signed in with an App Store
# Connect API key, `gh` signed in, Google Chrome (for the installer's background) and npm.
# Also publishes the app as a zip with RELEASES.json, the feed Bark's in-app updates read.
# --dry-run stops once the signed DMG is in release/, before notarizing, committing or publishing.
set -euo pipefail

VERSION=${1:?usage: scripts/release.sh <version>}
[[ $VERSION =~ '^[0-9]+\.[0-9]+\.[0-9]+$' ]] || { echo "version must look like 1.2.3" >&2; exit 1; }
TAG=v$VERSION
DRY_RUN=${2:-}
RELEASES_REPO=${BARK_RELEASES_REPO:-Makisuo/bark-releases}
NOTES_FILE=${BARK_RELEASE_NOTES_FILE:-}
ROOT=${0:A:h:h}
cd $ROOT

step() { print -P "%F{yellow}==>%f $1" }

# --- Preflight -------------------------------------------------------------------------------------
[[ -z $(git status --porcelain) ]] || { echo "working tree is not clean" >&2; exit 1; }
git fetch -q origin
[[ $(git rev-parse HEAD) == $(git rev-parse origin/main) ]] || { echo "HEAD is not origin/main" >&2; exit 1; }
git rev-parse -q --verify "refs/tags/$TAG" >/dev/null && { echo "$TAG already exists" >&2; exit 1; }
IDENTITY=${BARK_SIGN_IDENTITY:-$(security find-identity -v -p codesigning | sed -n 's/.*"\(Developer ID Application:[^"]*\)".*/\1/p' | head -1)}
[[ -n $IDENTITY ]] || { echo "no Developer ID Application identity in the keychain" >&2; exit 1; }
asc auth status >/dev/null || { echo "asc is not signed in (asc auth login)" >&2; exit 1; }
gh auth status >/dev/null 2>&1 || { echo "gh is not signed in" >&2; exit 1; }
gh release view $TAG -R $RELEASES_REPO >/dev/null 2>&1 && { echo "$RELEASES_REPO already has $TAG" >&2; exit 1; }
[[ -z $NOTES_FILE || -f $NOTES_FILE ]] || { echo "no notes file at $NOTES_FILE" >&2; exit 1; }

WORK=$(mktemp -d)
trap 'rm -rf $WORK' EXIT
ARCH=arm64
DMG=$ROOT/release/Bark-$VERSION-$ARCH.dmg
mkdir -p $ROOT/release

# --- Build -----------------------------------------------------------------------------------------
step "Building $VERSION"
sed -i '' "s/\"version\": \"[^\"]*\"/\"version\": \"$VERSION\"/" apps/shell/package.json
bun install --frozen-lockfile >/dev/null

# --- Updates: preflight ----------------------------------------------------------------------------
# Every Bark reads the latest release's feed (apps/shell/src/updater.ts), so a release must be newer than
# the version it offers now.
bun apps/shell/scripts/update-feed.ts check $VERSION \
	https://github.com/$RELEASES_REPO/releases/latest/download/RELEASES.json ||
	{ git checkout apps/shell/package.json; exit 1 }
# --- end Updates -----------------------------------------------------------------------------------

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
console.log(shell.devDependencies.electron)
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
step "Packaging and signing Bark.app"
bunx @electron/packager@18.4.4 $WORK/app Bark \
	--platform=darwin --arch=$ARCH --electron-version=$(cat $WORK/electron-version) \
	--out=$WORK/out --overwrite --no-prune \
	--icon=$WORK/Bark.icns --extra-resource=$WORK/ui --extra-resource=$WORK/cli/bark \
	--app-bundle-id=dev.bark.browser --app-version=$VERSION \
	--app-category-type=public.app-category.productivity \
	--protocol=http --protocol-name="Web site URL" \
	--protocol=https --protocol-name="Secure web site URL" \
	--osx-sign.identity="$IDENTITY" --osx-sign.ignore='Contents/Resources/bark$' >/dev/null
APP=$WORK/out/Bark-darwin-$ARCH/Bark.app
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
	UPDATE_RESULT=$(asc notarization submit --file $WORK/Bark-notarize.zip --wait --poll-interval 20s --timeout 1h --output json)
	UPDATE_STATUS=$(print -r -- $UPDATE_RESULT | bun -e "const r = await Bun.stdin.json(); console.log(r.status ?? r.data?.attributes?.status ?? '')")
	if [[ $UPDATE_STATUS != Accepted ]]; then
		print -r -- $UPDATE_RESULT >&2
		echo "notarizing the app did not succeed: $UPDATE_STATUS" >&2
		git checkout apps/shell/package.json
		exit 1
	fi
	xcrun stapler staple -q $APP
	xcrun stapler validate -q $APP
	spctl -a -t exec -v $APP
fi
step "Zipping the app and writing the update feed"
rm -f $UPDATE_ZIP
ditto -c -k --sequesterRsrc --keepParent $APP $UPDATE_ZIP
bun apps/shell/scripts/update-feed.ts write $VERSION $RELEASES_REPO $UPDATE_FEED "$NOTES_FILE"
UPDATE_ASSETS=($UPDATE_ZIP $UPDATE_FEED)
# --- end Updates -----------------------------------------------------------------------------------

# --- Installer, notarized ------------------------------------------------------------------------
step "Making the installer"
apps/shell/scripts/dmg/make-dmg.sh $APP $DMG >/dev/null
codesign -s "$IDENTITY" --timestamp $DMG
if [[ $DRY_RUN == --dry-run ]]; then
	git checkout apps/shell/package.json
	step "Dry run: $DMG is signed, not notarized or published"
	exit 0
fi

step "Notarizing (this takes a few minutes)"
RESULT=$(asc notarization submit --file $DMG --wait --poll-interval 20s --timeout 1h --output json)
STATUS=$(print -r -- $RESULT | bun -e "const r = await Bun.stdin.json(); console.log(r.status ?? r.data?.attributes?.status ?? '')")
if [[ $STATUS != Accepted ]]; then
	print -r -- $RESULT >&2
	echo "notarization did not succeed: $STATUS" >&2
	git checkout apps/shell/package.json
	exit 1
fi
# `asc notarization staple` staples fine but then fails its own check because stapling changed the file.
xcrun stapler staple -q $DMG
xcrun stapler validate -q $DMG
spctl -a -t open --context context:primary-signature -v $DMG

# --- Publish -------------------------------------------------------------------------------------
step "Publishing $TAG"
NOTES="Bark $VERSION. On the Mac: Apple Silicon (arm64), macOS 13+, signed and notarized: open the DMG and drag Bark to Applications. Windows and Linux builds are attached once CI has packed them (apps/shell/scripts/package.ts)."
[[ -n $NOTES_FILE ]] && NOTES+=$'\n\n'$(<$NOTES_FILE)
git add apps/shell/package.json
git commit -q -m "Release $VERSION"
git push -q origin HEAD:main
git tag -a $TAG -m "Bark $VERSION"
git push -q origin $TAG
gh release create $TAG $DMG $UPDATE_ASSETS -R $RELEASES_REPO --target main --title "Bark $VERSION" --notes "$NOTES"
step "Released $TAG: https://github.com/$RELEASES_REPO/releases/tag/$TAG"
