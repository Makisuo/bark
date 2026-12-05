#!/bin/zsh
# Usage: scripts/release.sh <version>                          e.g. scripts/release.sh 0.1.2
#        scripts/release.sh <version> --dry-run [--arch x64]
#
# Releases Bark by starting the Release workflow (.github/workflows/release.yaml) for <version>, which
# bumps the version on main, tags it, packs every platform and publishes them together as a release on the
# public releases repo (BARK_RELEASES_REPO, Makisuo/bark-releases by default). A release is never
# published from here: the release becomes the latest one, whose update feeds every installed Bark reads,
# and one made from a Mac would carry only the Mac's, leaving every Windows and Linux Bark without updates.
# This repo is private, so its commits stay out of the notes: put what changed, as Markdown, in
# BARK_RELEASE_NOTES_FILE. Needs `gh` signed in with access to run this repo's workflows.
#
# --dry-run packs the Mac app here instead, at <version>, and publishes nothing: scripts/pack-mac.sh signs
# it with the keychain's Developer ID Application identity and leaves the DMG, the zip of the signed app
# (not notarized) and the update feed in release/. --arch x64 packs the Intel app. Needs Google Chrome,
# for the installer's background, and npm.
set -euo pipefail

VERSION=${1:?usage: scripts/release.sh <version> [--dry-run [--arch arm64|x64]]}
[[ $VERSION =~ '^[0-9]+\.[0-9]+\.[0-9]+$' ]] || { echo "version must look like 1.2.3" >&2; exit 1; }
shift
TAG=v$VERSION
RELEASES_REPO=${BARK_RELEASES_REPO:-Makisuo/bark-releases}
NOTES_FILE=${BARK_RELEASE_NOTES_FILE:-}
ROOT=${0:A:h:h}
cd $ROOT

step() { print -P "%F{yellow}==>%f $1" }

[[ -z $NOTES_FILE || -f $NOTES_FILE ]] || { echo "no notes file at $NOTES_FILE" >&2; exit 1; }

# --- A dry run: pack the Mac app here, at <version>, and put the version back -----------------------
if [[ ${1:-} == --dry-run ]]; then
	shift
	sed -i '' "s/\"version\": \"[^\"]*\"/\"version\": \"$VERSION\"/" apps/shell/package.json
	trap '[[ -n $(git status --porcelain apps/shell/package.json) ]] && git checkout apps/shell/package.json' EXIT
	bun install --frozen-lockfile >/dev/null
	scripts/pack-mac.sh --dry-run "$@"
	exit 0
fi
(( $# == 0 )) || { echo "usage: scripts/release.sh <version> [--dry-run [--arch arm64|x64]]" >&2; exit 1; }

# --- Preflight: what the workflow would refuse, said before it starts --------------------------------
gh auth status >/dev/null 2>&1 || { echo "gh is not signed in" >&2; exit 1; }
gh release view $TAG -R $RELEASES_REPO >/dev/null 2>&1 && { echo "$RELEASES_REPO already has $TAG" >&2; exit 1; }
# Every Bark reads the latest release's feed (apps/shell/src/updater.ts), so a release must be newer than
# the version it offers now. A tag already pushed is a failed run being run again, which the workflow builds.
git fetch -q --tags origin
if ! git rev-parse -q --verify "refs/tags/$TAG" >/dev/null; then
	bun apps/shell/scripts/update-feed.ts check $VERSION \
		https://github.com/$RELEASES_REPO/releases/latest/download/RELEASES.json
fi

# --- Start the Release workflow -------------------------------------------------------------------
step "Starting the Release workflow for $TAG, from origin/main"
gh workflow run release.yaml --ref main -f version=$VERSION -f notes="$([[ -n $NOTES_FILE ]] && cat $NOTES_FILE)"
step "Started. Follow it with: gh run watch \$(gh run list --workflow release.yaml -L 1 --json databaseId -q '.[0].databaseId')"
