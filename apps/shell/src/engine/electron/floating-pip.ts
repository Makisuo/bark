/**
 * Keeps Chromium's Picture in Picture player over other apps' full-screen Spaces, which Electron has no
 * API for: a small addon (`native/floating-pip.mm`, built next to `main.js`) watches for the player's
 * window and makes it a panel macOS allows there. Without the addon, or off macOS, the player still
 * floats over ordinary windows, as Chromium has it.
 */
import { Effect } from "effect"
import { join } from "node:path"

const ADDON = join(import.meta.dirname, "floating-pip.node")

export const floatPictureInPicture: Effect.Effect<void> =
	process.platform === "darwin"
		? Effect.try(() => process.dlopen({ exports: {} }, ADDON)).pipe(
				Effect.tapCause((cause) =>
					Effect.logWarning(
						"Picture in Picture stays off full-screen apps: the addon did not load",
						cause,
					),
				),
				Effect.ignore,
			)
		: Effect.void
