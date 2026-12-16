#!/bin/zsh
# Usage: scripts/package-cef.sh [--upload]
#
# Packages the Chromium Embedded Framework scripts/build-cef.sh built, for Apple Silicon, as
# release/cef/bark-cef-<cef>-arm64.tar.xz and records its SHA-256 in chromium/cef-build.json, which
# scripts/fetch-cef.sh (so scripts/pack-rune.sh, and the Release workflow) packs in place of stock CEF.
# --upload puts it on the release the manifest's tag names on this repo, made as a prerelease if it is not
# there. A build of other patches goes under a new tag (cef-<cef>-bark.<n>, in the manifest): a tag's
# assets are never replaced, so a release that packed one can be packed again.
#
# The framework is laid out flat, as stock CEF's is, so it is a drop-in for the one the `cef` crate
# downloads.
set -euo pipefail

UPLOAD=${1:-}
[[ -z $UPLOAD || $UPLOAD == --upload ]] || { echo "usage: scripts/package-cef.sh [--upload]" >&2; exit 2; }
ARCH=arm64
ROOT=${0:A:h:h}
MANIFEST=$ROOT/chromium/cef-build.json
REPO=${BARK_SOURCE_REPO:-Makisuo/bark}
FRAMEWORK="Chromium Embedded Framework.framework"
BUILT=${BARK_CEF_ROOT:-$HOME/Developer/bark-chromium}/cef/chromium/src/out/Release_GN_$ARCH/$FRAMEWORK
[[ -d $BUILT ]] || { echo "no CEF build at $BUILT (scripts/build-cef.sh $ARCH)" >&2; exit 1; }

read -r CEF TAG < <(bun -e 'const m = await Bun.file(process.argv[1]).json(); console.log(m.cef, m.tag)' $MANIFEST)
VERSION=$(plutil -extract CFBundleShortVersionString raw "$BUILT/Resources/Info.plist")
[[ $VERSION == $CEF.* ]] || { echo "$BUILT is CEF $VERSION, chromium/cef-build.json is for $CEF" >&2; exit 1; }
[[ $(nm -gU "$BUILT/Chromium Embedded Framework") == *_bark_cef_tab_id* ]] ||
	{ echo "$BUILT lacks Bark's patches (no bark_cef_tab_id)" >&2; exit 1; }
MACHO=$(lipo -archs "$BUILT/Chromium Embedded Framework")
[[ $MACHO == arm64 ]] || { echo "$BUILT is built for $MACHO" >&2; exit 1; }
# The Chromium the framework is built on, which the engine security check compares with Chrome stable's fixes.
CHROMIUM=$(awk -F= '{ v[$1] = $2 } END { print v["MAJOR"] "." v["MINOR"] "." v["BUILD"] "." v["PATCH"] }' \
	${BUILT:h:h:h}/chrome/VERSION)
[[ $CHROMIUM =~ '^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$' ]] ||
	{ echo "no Chromium version in ${BUILT:h:h:h}/chrome/VERSION (read \"$CHROMIUM\")" >&2; exit 1; }

WORK=$(mktemp -d)
trap 'rm -rf $WORK' EXIT
# Flat, as stock CEF's: the contents of Versions/A, links followed.
mkdir -p "$WORK/$FRAMEWORK"
ditto "$BUILT/Versions/A" "$WORK/$FRAMEWORK"
ARCHIVE=$ROOT/release/cef/bark-cef-$CEF-$ARCH.tar.xz
mkdir -p ${ARCHIVE:h}
print -P "%F{yellow}==>%f Packing ${ARCHIVE:t}" >&2
# Fixed owner, so the archive says nothing of this Mac.
tar -cJf $ARCHIVE --uid 0 --gid 0 --uname root --gname wheel -C $WORK "$FRAMEWORK"
SHA256=$(shasum -a 256 $ARCHIVE | cut -d' ' -f1)
bun -e '
	const [path, arch, sha256, chromium] = process.argv.slice(1)
	const manifest = await Bun.file(path).json()
	manifest.chromium = chromium
	manifest[arch] = { sha256 }
	await Bun.write(path, JSON.stringify(manifest, null, "\t") + "\n")
' $MANIFEST $ARCH $SHA256 $CHROMIUM
echo "${ARCHIVE:t} $SHA256 ($(du -h $ARCHIVE | cut -f1))"

[[ $UPLOAD == --upload ]] || exit 0
if ! gh release view $TAG -R $REPO >/dev/null 2>&1; then
	gh release create $TAG -R $REPO --prerelease --title "Bark's CEF $CEF ($TAG)" --notes \
		"The Chromium Embedded Framework Bark packs: CEF $CEF built with H.264 and AAC and Bark's patches (chromium/patches), by scripts/build-cef.sh. Not an app: scripts/fetch-cef.sh fetches these for the Release workflow."
fi
gh release view $TAG -R $REPO --json assets -q '.assets[].name' | grep -qx ${ARCHIVE:t} &&
	{ echo "$TAG already has ${ARCHIVE:t}: a new build goes under a new tag in chromium/cef-build.json" >&2; exit 1; }
gh release upload $TAG -R $REPO $ARCHIVE
