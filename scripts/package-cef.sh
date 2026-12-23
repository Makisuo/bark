#!/bin/zsh
# Usage: scripts/package-cef.sh [--upload]
#
# Packages the Chromium Embedded Framework scripts/build-cef.sh built, for Apple Silicon, as
# release/cef/bark-cef-<cef>-arm64.tar.xz and records its SHA-256 and verified patchesSha256 in
# chromium/cef-build.json, which scripts/fetch-cef.sh (so scripts/pack-rune.sh, and the Release workflow)
# packs in place of stock CEF.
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
ROOT=${BARK_REPO_ROOT:-${0:A:h:h}}
SCRIPT_ROOT=${0:A:h:h}
CEF_PATCHES_HELPER=$SCRIPT_ROOT/scripts/cef-patches.ts
MANIFEST=$ROOT/chromium/cef-build.json
PATCHES=$ROOT/chromium/patches
REPO=${BARK_SOURCE_REPO:-Makisuo/bark}
FRAMEWORK="Chromium Embedded Framework.framework"
OUT_DIR=${BARK_CEF_ROOT:-$HOME/Developer/bark-chromium}/cef/chromium/src/out/Release_GN_$ARCH
BUILT=$OUT_DIR/$FRAMEWORK
PROVENANCE=$OUT_DIR/bark-cef-provenance.json
VERSION_A=$BUILT/Versions/A
CURRENT_LINK=$BUILT/Versions/Current
[[ -d $VERSION_A ]] || { echo "no CEF Versions/A build at $BUILT (scripts/build-cef.sh)" >&2; exit 1; }
if [[ -d $BUILT/Versions ]]; then
	if [[ ! -d $CURRENT_LINK || ${CURRENT_LINK:A} != ${VERSION_A:A} ]]; then
		echo "$CURRENT_LINK is missing, dangling, or does not point to Versions/A" >&2
		exit 1
	fi
fi

read -r CEF TAG CHROMIUM_CHECKOUT CEF_API CEF_API_HASH < <(bun -e '
	const m = await Bun.file(process.argv[1]).json()
	console.log(m.cef, m.tag, m.chromiumCheckout ?? "-", m.crate?.api ?? "-", m.crate?.apiHash ?? "-")
' "$MANIFEST")
# The Chromium the framework is built on, which the engine security check compares with Chrome stable's fixes.
CHROMIUM=$(awk -F= '{ v[$1] = $2 } END { print v["MAJOR"] "." v["MINOR"] "." v["BUILD"] "." v["PATCH"] }' \
	"${BUILT:h:h:h}/chrome/VERSION")
[[ $CHROMIUM =~ '^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$' ]] ||
	{ echo "no Chromium version in ${BUILT:h:h:h}/chrome/VERSION (read \"$CHROMIUM\")" >&2; exit 1; }
[[ $CHROMIUM_CHECKOUT == - || $CHROMIUM_CHECKOUT == "$CHROMIUM" ]] ||
	{ echo "$BUILT is Chromium $CHROMIUM, chromium/cef-build.json asks for $CHROMIUM_CHECKOUT" >&2; exit 1; }

WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
# Flat, as stock CEF's: the contents of Versions/A, links followed. Stage first so every check below
# (version, Bark symbols, arch, and build provenance) verifies the exact binary entering the archive.
mkdir -p "$WORK/$FRAMEWORK"
ditto "$BUILT/Versions/A" "$WORK/$FRAMEWORK"
STAGED_BINARY=$WORK/$FRAMEWORK/"Chromium Embedded Framework"
if [[ ! -f $STAGED_BINARY || -L $STAGED_BINARY ]]; then
	echo "$STAGED_BINARY is not a regular non-symlink file" >&2
	exit 1
fi

VERSION=$(plutil -extract CFBundleShortVersionString raw "$WORK/$FRAMEWORK/Resources/Info.plist")
[[ $VERSION == $CEF.* ]] || { echo "$BUILT is CEF $VERSION, chromium/cef-build.json is for $CEF" >&2; exit 1; }
SYMBOLS=$(nm -gU "$STAGED_BINARY")
for sym in _bark_cef_run_action _bark_cef_extensions _bark_pip_set_player; do
	[[ $SYMBOLS == *"$sym"* ]] ||
		{ echo "$BUILT lacks Bark's patches (missing $sym)" >&2; exit 1; }
done
MACHO=$(lipo -archs "$STAGED_BINARY")
[[ $MACHO == arm64 ]] || { echo "$BUILT is built for $MACHO" >&2; exit 1; }
# An older `cef` crate runs on this CEF only when CEF still has the crate's API, unchanged: CEF gives each API
# version a hash of its declarations, asked of the framework itself.
if [[ $CEF_API != - ]]; then
	API_HASH=$(bun -e '
		import { dlopen } from "bun:ffi"
		const [framework, version] = process.argv.slice(1)
		const cef = dlopen(framework, { cef_api_hash: { args: ["i32", "i32"], returns: "cstring" } })
		console.log(String(cef.symbols.cef_api_hash(Number(version), 0) ?? ""))
	' "$STAGED_BINARY" "$CEF_API")
	[[ $API_HASH == "$CEF_API_HASH" ]] ||
		{ echo "$BUILT has hash \"$API_HASH\" for CEF API $CEF_API, not the cef crate's $CEF_API_HASH: the crate cannot run on it" >&2; exit 1; }
fi

# Verify provenance written by scripts/build-cef.sh against the exact staged binary and current patch tree.
PATCHES_SHA256=$(bun "$CEF_PATCHES_HELPER" verify-provenance \
	"$PATCHES" "$MANIFEST" "$STAGED_BINARY" "$PROVENANCE")
ARCHIVE=$ROOT/release/cef/bark-cef-$CEF-$ARCH.tar.xz
mkdir -p "${ARCHIVE:h}"
print -P "%F{yellow}==>%f Packing ${ARCHIVE:t}" >&2
# Fixed owner, so the archive says nothing of this Mac.
tar -cJf "$ARCHIVE" --uid 0 --gid 0 --uname root --gname wheel -C "$WORK" "$FRAMEWORK"
SHA256=$(shasum -a 256 "$ARCHIVE" | cut -d' ' -f1)
bun -e '
	const [path, arch, sha256, chromium, patchesSha256] = process.argv.slice(1)
	const manifest = await Bun.file(path).json()
	manifest.chromium = chromium
	manifest.patchesSha256 = patchesSha256
	manifest[arch] = { sha256 }
	await Bun.write(path, JSON.stringify(manifest, null, "\t") + "\n")
' "$MANIFEST" "$ARCH" "$SHA256" "$CHROMIUM" "$PATCHES_SHA256"
echo "${ARCHIVE:t} $SHA256 ($(du -h "$ARCHIVE" | cut -f1))"

[[ $UPLOAD == --upload ]] || exit 0
if ! gh release view "$TAG" -R "$REPO" >/dev/null 2>&1; then
	gh release create "$TAG" -R "$REPO" --prerelease --title "Bark's CEF $CEF ($TAG)" --notes \
		"The Chromium Embedded Framework Bark packs: CEF $CEF built with H.264 and AAC and Bark's patches (chromium/patches, patchesSha256 $PATCHES_SHA256), by scripts/build-cef.sh. Not an app: scripts/fetch-cef.sh fetches these for the Release workflow."
fi
gh release view "$TAG" -R "$REPO" --json assets -q '.assets[].name' | grep -qx "${ARCHIVE:t}" &&
	{ echo "$TAG already has ${ARCHIVE:t}: a new build goes under a new tag in chromium/cef-build.json" >&2; exit 1; }
gh release upload "$TAG" -R "$REPO" "$ARCHIVE"
