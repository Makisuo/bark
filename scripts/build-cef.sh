#!/bin/zsh
# Builds the Chromium Embedded Framework from source with the codecs stock CEF leaves out (H.264, AAC),
# at exactly the CEF commit chromium/cef-build.json names (`cefBranch`, `cefCommit`), so the result is a
# drop-in for the framework the `cef` crate downloads.
#
#   scripts/build-cef.sh [automate-git flags…]
#
# For Apple Silicon, the only Mac Bark is for. Flags go to CEF's automate-git.py. A build that was cut short goes
# on where it stopped; after a sync that was cut short, move $BARK_CEF_ROOT/cef/chromium away first.
#
# BARK_CEF_ROOT (default ~/Developer/bark-chromium) holds depot_tools and the checkout: about 120 GB. The minimal distribution lands in $BARK_CEF_ROOT/cef/chromium/src/cef/binary_distrib.
# `chromiumCheckout` in chromium/cef-build.json is the Chromium tag to build on, when it is newer than the one
# CEF's commit asks for (Chrome's security fixes reach a branch before CEF moves to them). automate-git moves a
# checkout to another Chromium by deleting it with every build in it, so this script stops instead: give each
# Chromium a BARK_CEF_ROOT of its own.
# The `cef` crate may be older than this CEF, as long as CEF still has its API (`crate` in the manifest,
# docs/chromium-embedder.md): scripts/check-cef-versions.sh, which CI runs, fails until they agree.
#
# Bark's patches (chromium/patches): `cef-series` goes to the CEF checkout (`src/cef`), which makes Bark's
# pages Chrome's own tabs (docs/chromium-embedder.md), and `series` to Chromium (`src`), in order. Both lists
# are validated before anything is touched, and each is checked to apply whole before any of it is applied.
# Some of `series` changes lines beside CEF's own patches, so this script has CEF patch Chromium first, once,
# and tells CEF's build not to again (cef-patch-once.patch). `bark-cef-patched` in Chromium's checkout says
# which CEF patches it has. After a successful build a provenance stamp (`bark-cef-provenance.json`) is written
# beside the built framework so `scripts/package-cef.sh` refuses to package stale or uncompiled patch edits.
#
# A `cef-fit-*` patch of `cef-series` goes on first, to CEF's own checkout ($BARK_CEF_ROOT/cef/cef), before
# automate-git copies it into Chromium's: it moves CEF's own patches to `chromiumCheckout` where they do not
# fit it, and names that Chromium as the one CEF is for, so automate-git leaves its patches as they are.
# --force-update and --force-clean would put CEF's own back, and --force-patch-update would take Bark's changes
# out of the files CEF patches too, so with such a patch they are refused.
#
# Codecs: proprietary_codecs + ffmpeg_branding=Chrome add H.264 and AAC. FFmpeg is linked into the
# framework, as in Chrome: is_component_ffmpeg (a separate libffmpeg.dylib) breaks CEF's build, whose V8
# snapshot generator then cannot find the library. What LGPL asks of that, and the patents behind H.264 and
# AAC, are licensing questions (docs/chromium-embedder.md).
set -euo pipefail

REPO_ROOT=${BARK_REPO_ROOT:-${0:A:h:h}}
SCRIPT_ROOT=${0:A:h:h}
CEF_PATCHES_HELPER=$SCRIPT_ROOT/scripts/cef-patches.ts
MANIFEST=$REPO_ROOT/chromium/cef-build.json
PATCHES=$REPO_ROOT/chromium/patches
read -r CEF_BRANCH CEF_COMMIT CHROMIUM_CHECKOUT < <(
	bun -e '
		const m = await Bun.file(process.argv[1]).json()
		if (!m.cefBranch || !m.cefCommit) process.exit(1)
		console.log(m.cefBranch, m.cefCommit, m.chromiumCheckout ?? "")
	' "$MANIFEST"
)
ROOT=${BARK_CEF_ROOT:-$HOME/Developer/bark-chromium}

ARCH=arm64
ARCH_FLAG=--arm64-build
SRC=$ROOT/cef/chromium/src
BUILT=$SRC/out/Release_GN_$ARCH/"Chromium Embedded Framework.framework"
BUILT_BINARY=$BUILT/Versions/A/"Chromium Embedded Framework"
PROVENANCE=$SRC/out/Release_GN_$ARCH/bark-cef-provenance.json

# Validate CLI flags before touching the checkout so non-building flags (--help, --dry-run, --no-build, …),
# unsupported flags, or checkout-overriding flags (--branch, --checkout, --url, --no-update, …) can never skip
# syncing or compilation and stamp a stale checkout or binary. Sync-only flags go only to phase 1.
typeset -a SYNC_FLAGS BUILD_FLAGS
for arg in "$@"; do
	case "$arg" in
		--force-update|--force-clean|--force-clean-deps|--no-depot-tools-update|--force-patch-update)
			SYNC_FLAGS+=("$arg")
			;;
		--verbose|--force-config)
			SYNC_FLAGS+=("$arg")
			BUILD_FLAGS+=("$arg")
			;;
		--force-build|--force-distrib)
			BUILD_FLAGS+=("$arg")
			;;
		*)
			echo "scripts/build-cef.sh: unsupported or unsafe automate-git flag: $arg" >&2
			echo "allowed flags: --force-update --force-clean --force-clean-deps --no-depot-tools-update --force-patch-update --force-config --force-build --force-distrib --verbose" >&2
			exit 2
			;;
	esac
done

# Snapshot the patch directory into a private temporary directory BEFORE phase 1, then validate,
# hash, and derive both application lists exclusively from that immutable snapshot so mid-sync or
# mid-build working-tree edits can never diverge from the patches applied and recorded in provenance.
# Capture command substitution into a scalar first so non-zero exit status is never swallowed by a loop.
PATCH_SNAPSHOT=$(mktemp -d)
trap 'rm -rf "$PATCH_SNAPSHOT"' EXIT
for f in "$PATCHES"/*(N.); do
	cp "$f" "$PATCH_SNAPSHOT/"
done
APPLIED_PATCHES_SHA=$(bun "$CEF_PATCHES_HELPER" hash "$PATCH_SNAPSHOT")
cef_series_output=$(bun "$CEF_PATCHES_HELPER" list "$PATCH_SNAPSHOT" cef-series)
chromium_series_output=$(bun "$CEF_PATCHES_HELPER" list "$PATCH_SNAPSHOT" series)
typeset -a CEF_FIT_PATCHES CEF_PATCHES CHROMIUM_PATCHES
CEF_PATCHES=(${(f)cef_series_output})
CHROMIUM_PATCHES=(${(f)chromium_series_output})
CEF_FIT_PATCHES=(${(M)CEF_PATCHES:#cef-fit-*})

mkdir -p "$ROOT/cef"
if [[ -z ${BARK_CEF_AUTOMATE:-} ]]; then
	[[ -d $ROOT/depot_tools ]] || git clone https://chromium.googlesource.com/chromium/tools/depot_tools.git "$ROOT/depot_tools"
	curl -fsSL -o "$ROOT/automate-git.py" \
		"https://raw.githubusercontent.com/chromiumembedded/cef/$CEF_COMMIT/tools/automate/automate-git.py"
	export PATH=$ROOT/depot_tools:$PATH
fi

export CEF_USE_GN=1
export GN_DEFINES="is_official_build=true proprietary_codecs=true ffmpeg_branding=Chrome"
export CEF_ARCHIVE_FORMAT=tar.bz2

typeset -a CHECKOUT_FLAGS
if [[ -n $CHROMIUM_CHECKOUT ]]; then
	CHECKOUT_FLAGS=("--chromium-checkout=refs/tags/$CHROMIUM_CHECKOUT")
	if [[ -f $SRC/chrome/VERSION ]]; then
		PRESENT=$(awk -F= '{ v[$1] = $2 } END { print v["MAJOR"] "." v["MINOR"] "." v["BUILD"] "." v["PATCH"] }' "$SRC/chrome/VERSION")
		if [[ $PRESENT != "$CHROMIUM_CHECKOUT" ]]; then
			echo "scripts/build-cef.sh: $SRC is Chromium $PRESENT, not $CHROMIUM_CHECKOUT: moving it would delete it and its builds. Set BARK_CEF_ROOT to a new folder" >&2
			exit 1
		fi
	fi
fi

automate() {
	if [[ -n ${BARK_CEF_AUTOMATE:-} ]]; then
		"$BARK_CEF_AUTOMATE" \
			--download-dir="$ROOT/cef" \
			--depot-tools-dir="$ROOT/depot_tools" \
			--branch="$CEF_BRANCH" \
			--checkout="$CEF_COMMIT" \
			"${CHECKOUT_FLAGS[@]}" \
			"$ARCH_FLAG" \
			--minimal-distrib-only \
			--no-debug-build \
			--with-pgo-profiles \
			--no-chromium-history \
			--no-distrib-docs \
			--build-log-file \
			"$@"
	else
		python3 "$ROOT/automate-git.py" \
			--download-dir="$ROOT/cef" \
			--depot-tools-dir="$ROOT/depot_tools" \
			--branch="$CEF_BRANCH" \
			--checkout="$CEF_COMMIT" \
			"${CHECKOUT_FLAGS[@]}" \
			"$ARCH_FLAG" \
			--minimal-distrib-only \
			--no-debug-build \
			--with-pgo-profiles \
			--no-chromium-history \
			--no-distrib-docs \
			--build-log-file \
			"$@"
	fi
}

# The named patches as one stream, which git applies, or undoes, as the stack they are: a patch may build on the
# files of one before it, and alone neither goes on without that one nor comes off once another is on top.
patch_stream() {
	local name
	for name in "$@"; do cat "$PATCH_SNAPSHOT/$name"; done
}

# Prints how many of the patches, from the first on, `dir` already has.
count_applied() {
	local dir=$1
	shift
	local -i count
	for ((count = $#; count > 0; count--)); do
		patch_stream "${@[1,count]}" | git -C "$dir" apply --reverse --check 2>/dev/null && break
	done
	echo $count
}

# Preflights every patch from the immutable snapshot against `dir`: passes if already applied or applies cleanly.
check_patches() {
	local dir=$1
	shift
	local name patch
	shift "$(count_applied "$dir" "$@")"
	(( $# > 0 )) || return 0
	patch_stream "$@" | git -C "$dir" apply --check 2>/dev/null && return 0
	for name in "$@"; do
		[[ -z $name ]] && continue
		patch=$PATCH_SNAPSHOT/$name
		if git -C "$dir" apply --reverse --check "$patch" 2>/dev/null; then
			continue
		elif git -C "$dir" apply --check "$patch" 2>/dev/null; then
			continue
		else
			echo "Preflight failed for $name in $dir (rebase needed):" >&2
			git -C "$dir" apply --check "$patch"
			exit 1
		fi
	done
}

# Applies patches from the immutable snapshot in `dir` once: any patch already applied is left as it is.
apply_patches() {
	local dir=$1
	shift
	local name patch
	local -i applied=$(count_applied "$dir" "$@")
	for name in "${@[1,applied]}"; do echo "Already applied: $name"; done
	shift $applied
	for name in "$@"; do
		[[ -z $name ]] && continue
		patch=$PATCH_SNAPSHOT/$name
		if git -C "$dir" apply --reverse --check "$patch" 2>/dev/null; then
			echo "Already applied: $name"
		else
			git -C "$dir" apply "$patch"
			echo "Applied: $name"
		fi
	done
}

CEF_DIR=$ROOT/cef/cef
if (( ${#CEF_FIT_PATCHES} > 0 )); then
	for flag in "${SYNC_FLAGS[@]}"; do
		if [[ $flag == (--force-update|--force-clean|--force-patch-update) ]]; then
			echo "scripts/build-cef.sh: $flag undoes ${CEF_FIT_PATCHES[*]}: move $ROOT/cef/chromium away to sync afresh" >&2
			exit 2
		fi
	done
	[[ -d $CEF_DIR ]] || git clone https://github.com/chromiumembedded/cef.git "$CEF_DIR"
	# automate-git makes src/cef again only when it moves CEF itself, which is done here before it looks.
	if [[ $(git -C "$CEF_DIR" rev-parse HEAD) != "$CEF_COMMIT" ]]; then
		git -C "$CEF_DIR" cat-file -e "$CEF_COMMIT^{commit}" 2>/dev/null || git -C "$CEF_DIR" fetch origin
		rm -rf "$SRC/cef"
	fi
	git -C "$CEF_DIR" checkout --quiet --force "$CEF_COMMIT"
	check_patches "$CEF_DIR" "${CEF_FIT_PATCHES[@]}"
	apply_patches "$CEF_DIR" "${CEF_FIT_PATCHES[@]}"
fi
automate --no-build "${SYNC_FLAGS[@]}"
ACTUAL_CEF_COMMIT=$(git -C "$SRC/cef" rev-parse HEAD)
if [[ $ACTUAL_CEF_COMMIT != "$CEF_COMMIT" ]]; then
	echo "scripts/build-cef.sh: $SRC/cef is at $ACTUAL_CEF_COMMIT, not chromium/cef-build.json's $CEF_COMMIT" >&2
	exit 1
fi
check_patches "$SRC/cef" "${CEF_PATCHES[@]}"
apply_patches "$SRC/cef" "${CEF_PATCHES[@]}"
CEF_PATCHED=$SRC/bark-cef-patched
CEF_PATCHED_WITH=$(cat "$SRC/cef/patch/patch.cfg" "$SRC/cef/patch/patches/"*.patch | shasum -a 256 | cut -d' ' -f1)
if [[ ! -f $CEF_PATCHED || $(<"$CEF_PATCHED") != "$CEF_PATCHED_WITH" ]]; then
	for name in "${CHROMIUM_PATCHES[@]}"; do
		if git -C "$SRC" apply --reverse --check "$PATCH_SNAPSHOT/$name" 2>/dev/null; then
			echo "scripts/build-cef.sh: $SRC has Bark's $name on other patches of CEF's than $SRC/cef has: move $ROOT/cef/chromium away to sync afresh" >&2
			exit 1
		fi
	done
	python3 "$SRC/cef/tools/patcher.py"
	echo "$CEF_PATCHED_WITH" > "$CEF_PATCHED"
fi
export BARK_CEF_PATCHED=1
check_patches "$SRC" "${CHROMIUM_PATCHES[@]}"
apply_patches "$SRC" "${CHROMIUM_PATCHES[@]}"
# Remove stale provenance AND the previous framework executable before compiling so a skipped or
# aborted build can never leave a pre-existing binary behind to be stamped with new patch provenance. The link
# to it beside Versions stays: a build that only links again does not make it anew, and nothing could load the
# framework without it.
rm -f "$PROVENANCE" "$BUILT_BINARY"
automate --no-update --force-build "${BUILD_FLAGS[@]}"
if [[ ! -f $BUILT_BINARY || -L $BUILT_BINARY ]]; then
	echo "scripts/build-cef.sh: build did not produce a fresh framework binary at $BUILT_BINARY" >&2
	exit 1
fi
# Record exact provenance of the freshly built Versions/A framework binary using the branch, commit and
# patch digest captured before compilation started (immune to mid-build manifest or patch edits).
bun "$CEF_PATCHES_HELPER" write-provenance \
	"$CEF_BRANCH" "$CEF_COMMIT" "$APPLIED_PATCHES_SHA" "$BUILT_BINARY" "$PROVENANCE" >/dev/null
echo "Recorded build provenance: $PROVENANCE (patchesSha256 $APPLIED_PATCHES_SHA)"
