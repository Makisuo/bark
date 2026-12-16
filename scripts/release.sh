#!/bin/zsh
# Usage: scripts/release.sh <version> [--beta [--ref <branch>]]  e.g. scripts/release.sh 0.2.0
#        scripts/release.sh <version> --dry-run
#
# Releases Bark by starting the Release workflow (.github/workflows/release.yaml) for <version>, which
# tags the version, packs the Mac app for Apple Silicon (scripts/pack-rune.sh; Bark has no Intel app) and
# publishes it on the public releases repo. --beta publishes a GitHub prerelease and leaves main and the
# stable download links alone, and --ref builds it from a branch other than main (pushed to origin), whose
# own Release workflow runs. The notes are for Bark's users, not a list of commits: put what changed, as
# Markdown, in BARK_RELEASE_NOTES_FILE. Needs `gh` signed in with access to run this repo's workflows.
#
# --dry-run packs the app here instead, at <version>, and publishes nothing: scripts/pack-rune.sh signs it
# with the keychain's Developer ID Application identity and leaves the DMG, the zip of the signed app (not
# notarized), the update feed and the app itself in release/. Needs an Apple Silicon Mac, Xcode 26 or
# later, Rust and Google Chrome (for the installer's background).
set -euo pipefail

USAGE="usage: scripts/release.sh <version> [--beta [--ref <branch>] | --dry-run]"
VERSION=${1:?$USAGE}
[[ $VERSION =~ '^[0-9]+\.[0-9]+\.[0-9]+$' ]] || { echo "version must look like 1.2.3" >&2; exit 1; }
shift
TAG=v$VERSION
RELEASES_REPO=${BARK_RELEASES_REPO:-Makisuo/bark-releases}
NOTES_FILE=${BARK_RELEASE_NOTES_FILE:-}
ROOT=${0:A:h:h}
cd $ROOT

step() { print -P "%F{yellow}==>%f $1" }

[[ -z $NOTES_FILE || -f $NOTES_FILE ]] || { echo "no notes file at $NOTES_FILE" >&2; exit 1; }

# A release ships an engine with every Critical and High security fix Chrome stable has shipped: Chromium fixes
# security bugs only in its newest builds (apps/shell/scripts/engine-security.ts, docs/releasing.md "Engine security"). Its report
# names each fix the CEF lacks and the build to move to. The Release workflow checks the branch it releases;
# this says so before it starts. With BARK_ALLOW_OLD_ENGINE=1 (the default until Bark's CEF is rebuilt on a
# Chromium with those fixes; the engine bump sets it to 0) it prints its report and ships anyway, and so does the
# workflow (allow_old_engine), whose release notes then say so. 1, true and yes turn it on, in any case;
# anything else (0, false, no) stops on a failure.
BARK_ALLOW_OLD_ENGINE=${BARK_ALLOW_OLD_ENGINE:-1}
allow_old_engine() { [[ ${BARK_ALLOW_OLD_ENGINE:l} == (1|true|yes) ]] }
#   engine_check <what> [<commit>]: the engine chromium/cef-build.json names at <commit>, or in the working tree
#   (what a dry run packs). The patches are this checkout's either way; the workflow checks the branch's own.
engine_check() {
	step "Checking $1's engine for Chrome stable's security fixes"
	local engine= checked=0
	if [[ -n ${2:-} ]]; then
		# A manifest that names no Chromium stops the release: an empty one would check this checkout's.
		engine=$(git show "$2:chromium/cef-build.json" | bun -e 'const { chromium } = await Bun.stdin.json(); if (typeof chromium !== "string" || chromium === "") process.exit(1); console.log(chromium)') ||
			{ echo "Release stopped: chromium/cef-build.json at $1 names no Chromium version" >&2; exit 1; }
	fi
	BARK_ENGINE_CHROMIUM=${engine:-${BARK_ENGINE_CHROMIUM:-}} bun apps/shell/scripts/engine-security.ts --check ||
		checked=$?
	(( checked == 0 )) && return 0
	if allow_old_engine; then
		step "Releasing anyway (BARK_ALLOW_OLD_ENGINE=$BARK_ALLOW_OLD_ENGINE): the release notes will say the engine check failed"
		return 0
	fi
	case $checked in
		1) echo "Release stopped: the engine lacks a Critical or High fix Chrome stable has shipped (BARK_ALLOW_OLD_ENGINE=1 to ship it anyway)" >&2; exit 1 ;;
		*) echo "Release stopped: the engine could not be checked (see above; BARK_ALLOW_OLD_ENGINE=1 to ship it anyway)" >&2; exit 1 ;;
	esac
}

# --- A dry run: pack the app here, at <version>, and put the version back ---------------------------
if [[ ${1:-} == --dry-run ]]; then
	shift
	(( $# == 0 )) || { echo $USAGE >&2; exit 1; }
	engine_check "the working tree"
	BACKUP=$(mktemp)
	cp apps/shell/package.json "$BACKUP"
	trap 'mv -f "$BACKUP" apps/shell/package.json' EXIT
	sed -i '' "s/\"version\": \"[^\"]*\"/\"version\": \"$VERSION\"/" apps/shell/package.json
	scripts/pack-rune.sh --dry-run
	exit 0
fi
BETA=false
REF=main
if [[ ${1:-} == --beta ]]; then
	BETA=true
	shift
	if [[ ${1:-} == --ref ]]; then
		REF=${2:?$USAGE}
		shift 2
	fi
fi
(( $# == 0 )) || { echo $USAGE >&2; exit 1; }

# --- Preflight: what the workflow would refuse, said before it starts --------------------------------
gh auth status >/dev/null 2>&1 || { echo "gh is not signed in" >&2; exit 1; }
gh release view $TAG -R $RELEASES_REPO >/dev/null 2>&1 && { echo "$RELEASES_REPO already has $TAG" >&2; exit 1; }
bun apps/shell/scripts/update-feed.ts check "$VERSION" "$RELEASES_REPO"
git ls-remote --exit-code --heads origin $REF >/dev/null || { echo "origin has no branch $REF" >&2; exit 1; }
git fetch -q origin $REF
engine_check origin/$REF FETCH_HEAD

# --- Start the Release workflow -------------------------------------------------------------------
step "Starting the Release workflow for $TAG, from origin/$REF"
ALLOW_OLD_ENGINE=false
if allow_old_engine; then ALLOW_OLD_ENGINE=true; fi
gh workflow run release.yaml --ref $REF -f version=$VERSION -f beta=$BETA -f ref=$REF \
	-f allow_old_engine=$ALLOW_OLD_ENGINE \
	-f notes="$([[ -n $NOTES_FILE ]] && cat $NOTES_FILE)"
step "Started. Follow it with: gh run watch \$(gh run list --workflow release.yaml -L 1 --json databaseId -q '.[0].databaseId')"
