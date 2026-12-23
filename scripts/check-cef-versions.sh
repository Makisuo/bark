#!/usr/bin/env bash
# Checks that every place naming Bark's CEF agrees and that chromium/patches/ is well-formed, so a bump
# or patch-hygiene slip is caught before a build rather than after:
#
#   - the `cef` crate's exact version in each Cargo.toml that depends on it, and in each Cargo.lock;
#   - the CEF version the crate is built for (its +metadata, and CEF_VERSION in its bindings) and
#     chromium/cef-build.json's `cef`, `chromium`, `cefBranch`, `cefCommit` and `tag`; or, when Bark's CEF is
#     newer than any crate, the manifest's `crate`: the CEF the crate is for and its API version, which
#     scripts/package-cef.sh checks the built framework still has (`apiHash`);
#   - chromium/patches/cef-series and chromium/patches/series: every listed patch exists, no duplicate
#     entries, no orphan *.patch files, and every patch carries `Upstream-Status:` and `Owner:` metadata
#     headers above its first `diff --git` line;
#   - chromium/cef-build.json's `patchesSha256` against the current patch tree (warns when unbuilt patch
#     edits are present; fails if `patchesSha256` is missing or malformed).
#
#   scripts/check-cef-versions.sh
#
# Reads the crate's bindings through `cargo metadata`, which downloads the crate when it is not cached.
# Runs on Linux and macOS (CI runs it on Linux); needs bash, jq and cargo.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
MANIFEST=$ROOT/chromium/cef-build.json
PATCHES=$ROOT/chromium/patches
# The crates that depend on `cef` (the Rune host takes it through bark-chromium).
CRATES=(apps/shell/native/chromium apps/shell/native/chromium/helper)

failures=0
fail() {
	if [[ -n ${GITHUB_ACTIONS:-} ]]; then echo "::error::$1" >&2; else echo "error: $1" >&2; fi
	failures=$((failures + 1))
}
warn() {
	if [[ -n ${GITHUB_ACTIONS:-} ]]; then echo "::warning::$1" >&2; else echo "warning: $1" >&2; fi
}

sha256_stdin() {
	if command -v sha256sum >/dev/null 2>&1; then
		sha256sum | awk '{print $1}'
	else
		shasum -a 256 | awk '{print $1}'
	fi
}

CEF=$(jq -r '.cef // empty' "$MANIFEST")
CHROMIUM=$(jq -r '.chromium // empty' "$MANIFEST")
BRANCH=$(jq -r '.cefBranch // empty' "$MANIFEST")
COMMIT=$(jq -r '.cefCommit // empty' "$MANIFEST")
TAG=$(jq -r '.tag // empty' "$MANIFEST")
PATCHES_SHA=$(jq -r '.patchesSha256 // empty' "$MANIFEST")
CHROMIUM_CHECKOUT=$(jq -r '.chromiumCheckout // empty' "$MANIFEST")
# The CEF the `cef` crate is for: Bark's own, unless `crate` names an older one whose API it still has.
CRATE_CEF=$(jq -r '.crate.cef // .cef // empty' "$MANIFEST")
CRATE_API=$(jq -r '.crate.api // empty' "$MANIFEST")
CRATE_API_HASH=$(jq -r '.crate.apiHash // empty' "$MANIFEST")

[[ -n $CEF && -n $CHROMIUM && -n $TAG ]] || fail "chromium/cef-build.json: missing cef, chromium or tag"
[[ $TAG == "cef-$CEF-"* ]] || fail "chromium/cef-build.json: tag $TAG is not for CEF $CEF (cef-$CEF-…)"
[[ $BRANCH =~ ^[0-9]+$ && $COMMIT =~ ^[0-9a-f]{40}$ ]] ||
	fail "chromium/cef-build.json: cefBranch must be digits and cefCommit a 40-char git SHA"
CHROMIUM_BUILD=$(cut -d. -f3 <<<"$CHROMIUM")
[[ $BRANCH == "$CHROMIUM_BUILD" ]] ||
	fail "chromium/cef-build.json: cefBranch $BRANCH does not match Chromium $CHROMIUM (branch $CHROMIUM_BUILD)"
[[ -z $CHROMIUM_CHECKOUT || $(cut -d. -f3 <<<"$CHROMIUM_CHECKOUT") == "$BRANCH" ]] ||
	fail "chromium/cef-build.json: chromiumCheckout $CHROMIUM_CHECKOUT is not on cefBranch $BRANCH"
[[ -z $CHROMIUM_CHECKOUT || $CHROMIUM_CHECKOUT == "$CHROMIUM" ]] ||
	fail "chromium/cef-build.json: the packaged CEF is Chromium $CHROMIUM, not chromiumCheckout $CHROMIUM_CHECKOUT: build and package it"
if [[ $CRATE_CEF != "$CEF" ]]; then
	[[ $CRATE_API =~ ^[0-9]+$ && $CRATE_API_HASH =~ ^[0-9a-f]{40}$ ]] ||
		fail "chromium/cef-build.json: a crate of another CEF ($CRATE_CEF) needs crate.api and crate.apiHash"
	((${CRATE_CEF%%.*} <= ${CEF%%.*})) ||
		fail "chromium/cef-build.json: the cef crate is for CEF $CRATE_CEF, newer than Bark's $CEF"
fi
[[ $PATCHES_SHA =~ ^[0-9a-f]{64}$ ]] ||
	fail "chromium/cef-build.json: patchesSha256 must be a 64-char hex SHA-256"

# Patch series integrity: every listed patch exists, no internal whitespace/path separators, no duplicates,
# no orphan *.patch files, and every patch declares Upstream-Status: and Owner: headers above its diff.
trim_line() {
	local s=$1
	s="${s#"${s%%[![:space:]]*}"}"
	s="${s%"${s##*[![:space:]]}"}"
	printf '%s' "$s"
}

listed_patches=()
for list in cef-series series; do
	if [[ ! -f $PATCHES/$list ]]; then
		fail "chromium/patches/$list is missing"
		continue
	fi
	while IFS= read -r raw_patch || [[ -n $raw_patch ]]; do
		patch=$(trim_line "$raw_patch")
		[[ -z $patch || $patch == \#* ]] && continue
		if [[ $patch =~ [[:space:]] ]]; then
			fail "chromium/patches/$list: patch name contains whitespace: \"$patch\""
			continue
		fi
		if [[ $patch == */* || $patch == *\\* || $patch == *..* ]]; then
			fail "chromium/patches/$list: patch name must be a plain filename: \"$patch\""
			continue
		fi
		if [[ ! -f $PATCHES/$patch ]]; then
			fail "chromium/patches/$list names $patch, which does not exist"
			continue
		fi
		dup=0
		for seen in "${listed_patches[@]+"${listed_patches[@]}"}"; do
			if [[ $seen == "$patch" ]]; then
				fail "chromium/patches/$list lists $patch more than once"
				dup=1
				break
			fi
		done
		((dup == 0)) || continue
		listed_patches+=("$patch")
		header=$(awk '/^diff --git /{exit} {print}' "$PATCHES/$patch")
		grep -qE '^Upstream-Status:[[:space:]]+(Pending|Submitted|Backport|Inappropriate)\b' <<<"$header" ||
			fail "chromium/patches/$patch: missing valid Upstream-Status: header above diff (Pending|Submitted|Backport|Inappropriate)"
		grep -qE '^Owner:[[:space:]]+\S+' <<<"$header" ||
			fail "chromium/patches/$patch: missing Owner: header above diff"
	done <"$PATCHES/$list"
done

while IFS= read -r file; do
	name=$(basename "$file")
	found=0
	for seen in "${listed_patches[@]+"${listed_patches[@]}"}"; do
		if [[ $seen == "$name" ]]; then
			found=1
			break
		fi
	done
	((found == 1)) || fail "chromium/patches/$name is not listed in cef-series or series (orphan patch)"
done < <(find "$PATCHES" -maxdepth 1 -name '*.patch' | sort)

if [[ -f $PATCHES/cef-series && -f $PATCHES/series && $PATCHES_SHA =~ ^[0-9a-f]{64}$ && $failures -eq 0 ]]; then
	actual_patches_sha=$(
		{
			for list in cef-series series; do
				printf -- '--- %s\n' "$list"
				cat "$PATCHES/$list"
				printf '\n'
				while IFS= read -r raw_patch || [[ -n $raw_patch ]]; do
					patch=$(trim_line "$raw_patch")
					[[ -z $patch || $patch == \#* ]] && continue
					[[ -f $PATCHES/$patch ]] || continue
					printf -- '--- %s\n' "$patch"
					cat "$PATCHES/$patch"
					printf '\n'
				done <"$PATCHES/$list"
			done
		} | sha256_stdin
	)
	if [[ $actual_patches_sha != "$PATCHES_SHA" ]]; then
		warn "chromium/patches/ ($actual_patches_sha) differs from chromium/cef-build.json patchesSha256 ($PATCHES_SHA): rebuild CEF (scripts/build-cef.sh, scripts/package-cef.sh) to ship the new patches; engine-security.ts will not credit unbuilt Bug: headers"
	fi
fi

# The exact `cef` version each crate asks for: cef = "=X" or cef = { version = "=X", … }.
CRATE=
for crate in "${CRATES[@]}"; do
	toml=$ROOT/$crate/Cargo.toml
	version=$(sed -nE 's/^cef[[:space:]]*=[[:space:]]*(\{[^}]*version[[:space:]]*=[[:space:]]*)?"=([^"]+)".*/\2/p' "$toml")
	if [[ -z $version ]]; then
		fail "$crate/Cargo.toml: no exact (=x.y.z) version for the cef crate"
		continue
	fi
	if [[ -z $CRATE ]]; then
		CRATE=$version
	elif [[ $version != "$CRATE" ]]; then
		fail "$crate/Cargo.toml asks for cef =$version, ${CRATES[0]}/Cargo.toml for =$CRATE"
	fi
done
[[ -n $CRATE ]] || { echo "error: no Cargo.toml names the cef crate" >&2; exit 1; }

# Each lockfile that has the crate locks it, and cef-dll-sys, at that version, built for CEF $CRATE_CEF.
while IFS= read -r lock; do
	for package in cef cef-dll-sys; do
		locked=$(awk -v name="$package" '
			$0 == "[[package]]" { inside = 0 }
			$0 == "name = \"" name "\"" { inside = 1; next }
			inside && /^version = / { gsub(/"/, "", $3); print $3; inside = 0 }
		' "$lock")
		[[ -z $locked ]] && continue
		while IFS= read -r version; do
			[[ $version == "$CRATE+$CRATE_CEF" ]] ||
				fail "${lock#"$ROOT"/}: $package $version, not $CRATE+$CRATE_CEF (Cargo.toml's =$CRATE, chromium/cef-build.json's CEF $CRATE_CEF)"
		done <<<"$locked"
	done
done < <(find "$ROOT/apps" -name Cargo.lock -not -path '*/target/*' -not -path '*/node_modules/*')

# The CEF the crate's bindings were generated from: "<cef>+g<short commit>+chromium-<chromium>". Cargo
# cannot resolve the crate while the checks above fail, so this waits for them.
if ((failures > 0)); then
	echo "$failures CEF version mismatch(es); the cef crate's bindings were not checked" >&2
	exit 1
fi
SYS_TOML=$(cargo metadata --format-version 1 --locked --manifest-path "$ROOT/${CRATES[0]}/Cargo.toml" |
	jq -r --arg v "$CRATE+$CRATE_CEF" '.packages[] | select(.name == "cef-dll-sys" and .version == $v) | .manifest_path')
if [[ -z $SYS_TOML ]]; then
	fail "cargo metadata has no cef-dll-sys $CRATE+$CRATE_CEF"
else
	BINDINGS=$(dirname "$SYS_TOML")/src/bindings/aarch64_apple_darwin.rs
	CEF_VERSION=$(sed -n 's/^pub const CEF_VERSION: [^=]*= b"\([^"\\]*\).*/\1/p' "$BINDINGS")
	expected_prefix="$CRATE_CEF+g"
	API_LAST=$(sed -n 's/^pub const CEF_API_VERSION_LAST: i32 = \([0-9]*\);.*/\1/p' "$BINDINGS")
	if [[ $CRATE_CEF != "$CEF" ]]; then
		[[ $CEF_VERSION == "$expected_prefix"* ]] ||
			fail "the cef crate $CRATE is built for CEF ${CEF_VERSION:-?}, chromium/cef-build.json's crate says $CRATE_CEF"
		[[ $API_LAST == "$CRATE_API" ]] ||
			fail "the cef crate $CRATE uses CEF API ${API_LAST:-?}, chromium/cef-build.json's crate says $CRATE_API"
	elif [[ $CEF_VERSION != "$expected_prefix"*"+chromium-$CHROMIUM" ]]; then
		fail "the cef crate $CRATE is built for CEF ${CEF_VERSION:-?}, chromium/cef-build.json says $CEF on Chromium $CHROMIUM"
	else
		short=${CEF_VERSION#"$expected_prefix"}
		short=${short%%+*}
		[[ $COMMIT == "$short"* ]] ||
			fail "chromium/cef-build.json names cefCommit $COMMIT, but the cef crate $CRATE is built from $short"
	fi
fi

if ((failures > 0)); then
	echo "$failures CEF version mismatch(es)" >&2
	exit 1
fi
echo "CEF versions agree: cef crate =$CRATE (CEF $CRATE_CEF${CRATE_API:+, API $CRATE_API}), CEF $CEF (${COMMIT:0:7}, branch $BRANCH), Chromium $CHROMIUM, build $TAG (${#listed_patches[@]} patches)"
