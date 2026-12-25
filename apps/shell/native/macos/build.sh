#!/bin/bash
# Called from the Rune crate. Only the final link can see both implementations.
set -euo pipefail
out=$1
target=$2
mac=$(cd "$(dirname "$0")" && pwd)
renderer=$3
# `chromium` as the fourth argument adds Chromium's pages beside WebKit's (`native/chromium`).
chromium=${4:-}
engine="$mac/../webkit"
echo "cargo:rerun-if-changed=$engine"
# Use a fresh module search path. A previous build may have compiled a different adapter.
modules=$(mktemp -d "$out/modules.XXXXXX")
trap 'rm -rf "$modules"' EXIT
mkdir -p "$modules"/{host,desktop,pages,chromium,renderer}
compile() {
  local dir=$1 name=$2
  shift 2
  swiftc -O -target "$target" -parse-as-library -whole-module-optimization \
    -emit-object -emit-module -module-name "$name" -I "$modules/host" \
    -emit-module-path "$modules/$dir/$name.swiftmodule" -o "$out/$name.o" "$@"
}
compile host BarkHost "$mac"/{Host,Inspector,Commands,Icons,Dialogs,Headless,OwnApp,SourceApp,Handoff,Launcher,PictureInPicture}.swift
compile pages BarkPages "$engine"/{Pages,Blocking,PageEngine,Inspector,Agent,Popups,Printing,WebKitIdentity,Extensions,ExtensionPolicy}.swift
compile desktop BarkDesktop "$mac"/{AppHost,Desktop,Windows,Menu,Sight}.swift
compile renderer BarkRune "$renderer"/{Window,Intro,GlassPill,Toast,LinkPreview,Surface,Frames,Orb,Reader,Pointer}.swift
objects=("$out"/{BarkHost,BarkDesktop,BarkPages,BarkRune}.o)
flags=()
if [ "$chromium" = chromium ]; then
  echo "cargo:rerun-if-changed=$mac/../chromium/Pages.swift"
  echo "cargo:rerun-if-changed=$mac/../chromium/PageContainer.swift"
  echo "cargo:rerun-if-changed=$mac/../chromium/Popups.swift"
  echo "cargo:rerun-if-changed=$mac/../chromium/PictureInPicture.swift"
  compile chromium BarkChromium "$mac/../chromium"/{Pages,PageContainer,Popups,PictureInPicture}.swift
  objects+=("$out/BarkChromium.o")
  flags=(-I "$modules/chromium" -D CHROMIUM)
fi
swiftc -O -target "$target" -emit-library -I "$modules/host" -I "$modules/desktop" -I "$modules/pages" -I "$modules/renderer" \
  ${flags[@]+"${flags[@]}"} "$mac/Compose.swift" "${objects[@]}" -o "$out/libBarkNative.dylib"
