/**
 * The trackpad's haptic feedback, which Electron has no API for: a small helper (`native/haptics.swift`,
 * built next to `main.js`) plays a pattern for each line it reads. It starts with the layer and is fed
 * from a queue, so playing one never waits. On a Mac without the helper, or off macOS, nothing plays.
 */
import type { HapticPattern } from "@bark/protocol"
import { Context, Effect, Layer, Match, Queue, Stream } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import * as NodeServices from "@effect/platform-node/NodeServices"
import { join } from "node:path"

const HELPER = join(import.meta.dirname, "haptics")

/** A drag plays many ticks a second; past this many waiting, the oldest are dropped, as they are late. */
const BACKLOG = 4

const lineOf = (pattern: HapticPattern) =>
	Match.value(pattern).pipe(
		Match.when("Alignment", () => "alignment\n"),
		Match.when("LevelChange", () => "level\n"),
		Match.when("Generic", () => "generic\n"),
		Match.exhaustive,
	)

export class Haptics extends Context.Service<Haptics>()("bark/Haptics", {
	make: Effect.gen(function* () {
		const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
		const queue = yield* Queue.sliding<HapticPattern>(BACKLOG)
		const encoder = new TextEncoder()

		if (process.platform === "darwin") {
			yield* spawner
				.exitCode(
					ChildProcess.make(HELPER, [], {
						stdin: Stream.fromQueue(queue).pipe(
							Stream.map((pattern) => encoder.encode(lineOf(pattern))),
						),
						stdout: "ignore",
						stderr: "ignore",
					}),
				)
				.pipe(
					Effect.tapCause((cause) =>
						Effect.logWarning("Haptics are off: the helper did not run", cause),
					),
					Effect.ignore,
					Effect.forkScoped,
				)
		}

		/** Plays the pattern on the trackpad, if a finger is on one that can. */
		const play = (pattern: HapticPattern) => void Queue.offerUnsafe(queue, pattern)

		return { play } as const
	}),
}) {
	static readonly layer = Layer.effect(this, this.make).pipe(Layer.provide(NodeServices.layer))
}
