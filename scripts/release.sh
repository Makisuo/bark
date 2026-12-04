#!/bin/zsh
# Usage: scripts/release.sh <version> [--dry-run]      e.g. scripts/release.sh 0.1.2
#
# Releases Bark from this Mac. The Release workflow (.github/workflows/release.yaml) does the same in CI,
# with the Windows and Linux builds too, and is the usual way: this is for when CI cannot.
#
# Packs the signed, notarized Mac app (scripts/pack-mac.sh), then bumps the version on main, tags it, and
# publishes the DMG, the update zip and RELEASES.json, the feed Bark's in-app updates read, as a release on
# the public releases repo (BARK_RELEASES_REPO, Makisuo/bark-releases by default). This repo is private, so
# its commits stay out of the notes: put what changed, as Markdown, in BARK_RELEASE_NOTES_FILE. Needs: a
# Developer ID Application identity in the keychain, `asc` signed in with an App Store Connect API key,
# `gh` signed in, Google Chrome (for the installer's background) and npm.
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
[[ $DRY_RUN == --dry-run ]] || asc auth status >/dev/null || { echo "asc is not signed in (asc auth login)" >&2; exit 1; }
gh auth status >/dev/null 2>&1 || { echo "gh is not signed in" >&2; exit 1; }
gh release view $TAG -R $RELEASES_REPO >/dev/null 2>&1 && { echo "$RELEASES_REPO already has $TAG" >&2; exit 1; }
[[ -z $NOTES_FILE || -f $NOTES_FILE ]] || { echo "no notes file at $NOTES_FILE" >&2; exit 1; }

# --- Version ---------------------------------------------------------------------------------------
sed -i '' "s/\"version\": \"[^\"]*\"/\"version\": \"$VERSION\"/" apps/shell/package.json
trap '[[ -n $(git status --porcelain apps/shell/package.json) ]] && git checkout apps/shell/package.json' EXIT
bun install --frozen-lockfile >/dev/null
# Every Bark reads the latest release's feed (apps/shell/src/updater.ts), so a release must be newer than
# the version it offers now.
bun apps/shell/scripts/update-feed.ts check $VERSION \
	https://github.com/$RELEASES_REPO/releases/latest/download/RELEASES.json

# --- Pack ------------------------------------------------------------------------------------------
scripts/pack-mac.sh $DRY_RUN
[[ $DRY_RUN == --dry-run ]] && exit 0

# --- Publish -------------------------------------------------------------------------------------
step "Publishing $TAG"
NOTES="Bark $VERSION. On the Mac: Apple Silicon (arm64), macOS 13+, signed and notarized: open the DMG and drag Bark to Applications."
[[ -n $NOTES_FILE ]] && NOTES+=$'\n\n'$(<$NOTES_FILE)
git add apps/shell/package.json
git commit -q -m "Release $VERSION"
git push -q origin HEAD:main
git tag -a $TAG -m "Bark $VERSION"
git push -q origin $TAG
gh release create $TAG release/Bark-$VERSION-arm64.{dmg,zip} release/RELEASES.json -R $RELEASES_REPO \
	--target main --title "Bark $VERSION" --notes "$NOTES"
step "Released $TAG: https://github.com/$RELEASES_REPO/releases/tag/$TAG"
