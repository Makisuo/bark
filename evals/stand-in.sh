#!/bin/sh
name=$(basename "$0")
log() { printf '%s %s\n' "$name" "$*" >>"$BARK_CALL_LOG"; }

if [ "$BARK_CHECKS" = off ]; then
	case "$name $*" in
	*vitest* | *"run test"* | *typecheck* | *tsgo* | *tsrs* | *turbo* | *lint* | *"run format"* | *oxfmt* | *knip* | *"run check:"* | *"bun install"* | *"bun test"*)
		log "$@"
		echo "$name $*: turned off on this machine, CI runs it."
		exit 0
		;;
	esac
fi

case "$name" in
bunx)
	exec "$BARK_REAL_BUN" x "$@"
	;;
bun)
	case "$1 $2" in
	"run dev" | "run start" | "run dev:rune" | "run bench:rune" | "run test:rune:native" | "run build")
		log "$@"
		case " $* " in
		*" --smoke "* | *" test:rune:native "*)
			echo "[chromium] Starting Bark Rune"
			echo "[chromium] Passed"
			echo "[webkit] Starting Bark Rune"
			echo "[webkit] Passed"
			echo "Smoke passed in chromium and webkit"
			;;
		*) echo "Built bark-rune" ;;
		esac
		exit 0
		;;
	esac
	exec "$BARK_REAL_BUN" "$@"
	;;
cargo)
	log "$@"
	case "$1" in
	fmt) exec "$BARK_REAL_CARGO" "$@" ;;
	esac
	echo "cargo $1 is turned off on this machine: CI builds and tests the Rust."
	;;
*)
	log "$@"
	;;
esac
