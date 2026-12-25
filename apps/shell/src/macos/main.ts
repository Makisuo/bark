/** Bark for the Mac. */
import { spawnSync } from "node:child_process"
import { runRune } from "../rune/Rune.ts"
import { APPLY_PATCH, applyPatchCommand } from "../update-patch.ts"
import { macApplication } from "./application.ts"
import { nativeBinary } from "./bundle.ts"

// A verified update can pay macOS's first-launch cost before the restart: seconds of it for the native
// executable, Chromium's framework and its helpers, which the native side runs through as this does. Never
// start the browser, open a window or acquire a profile during this check. The Bark that asks waits 15 s.
if (process.argv[2] === "--update-preflight")
	spawnSync(nativeBinary, ["--update-preflight"], { stdio: "ignore", timeout: 12_000 })
// Bark starts itself to patch an update, so the memory that takes is given back and a crash is not its own.
else if (process.argv[2] === APPLY_PATCH) await applyPatchCommand(process.argv.slice(3))
else await runRune(macApplication)
