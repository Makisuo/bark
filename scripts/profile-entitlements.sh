#!/bin/zsh
# Usage: scripts/profile-entitlements.sh <profile.plist> <entitlements.plist>
#
# Adds to Bark.app's entitlements what its provisioning profile (decoded with `security cms -D`) lets it
# claim: its identity, the keychain group of Touch ID passkeys, and Apple's managed browser passkey
# capability only when the profile grants it. macOS kills an app that claims what its profile does not
# grant, at launch, so the capability never comes from anywhere but the profile. Says which it did.
set -euo pipefail

(( $# == 2 )) || { echo "usage: scripts/profile-entitlements.sh <profile.plist> <entitlements.plist>" >&2; exit 1; }
PROFILE=$1
ENTITLEMENTS=$2
BROWSER_PASSKEYS=com.apple.developer.web-browser.public-key-credential

add() { /usr/libexec/PlistBuddy -c "Add $1" $ENTITLEMENTS >/dev/null }

TEAM=$(plutil -extract TeamIdentifier.0 raw -o - $PROFILE)
add ":com.apple.application-identifier string $TEAM.dev.bark.browser"
add ":com.apple.developer.team-identifier string $TEAM"
add ":keychain-access-groups array"
add ":keychain-access-groups:0 string $TEAM.dev.bark.browser.webauthn"
if [[ $(plutil -extract "Entitlements.${BROWSER_PASSKEYS//./\\.}" raw -o - $PROFILE 2>/dev/null || true) == true ]]; then
	add ":$BROWSER_PASSKEYS bool true"
	echo "The profile grants $BROWSER_PASSKEYS: Bark.app claims it"
else
	echo "The profile does not grant $BROWSER_PASSKEYS: Bark.app does not claim it"
fi
