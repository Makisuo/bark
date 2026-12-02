/**
 * Plays the intro's sound (`chime.ts`) through the page's audio, in time with the animation it belongs
 * to (`Intro.ts`), and lets it go quietly when the intro is skipped.
 */
import { Command, Component } from "@effect/ui"
import { Context, Effect, Layer } from "effect"
import { CHIME_RATE, renderChime } from "./chime.ts"

interface Playing {
	readonly context: AudioContext
	readonly volume: GainNode
	readonly source: AudioBufferSourceNode
}

/** How long a skipped intro's sound takes to fade: quick, and without the tick a cut would make. */
const FADE_SECONDS = 0.3

export class IntroSound extends Context.Service<IntroSound>()("bark/IntroSound", {
	make: Effect.sync(() => {
		let playing: Playing | undefined

		const fade = () => {
			if (playing === undefined) return
			const { context, volume, source } = playing
			playing = undefined
			volume.gain.setTargetAtTime(0, context.currentTime, FADE_SECONDS / 5)
			source.stop(context.currentTime + FADE_SECONDS)
		}

		return {
			/**
			 * Starts the sound for an animation that began when this was asked. Working the samples out takes
			 * a moment, which the sound makes up by starting that far in: it opens on silence, so nothing of
			 * it is lost, and its notes land on the animation's beats.
			 */
			play: Effect.sync(() => {
				const began = performance.now()
				fade()
				const { left, right } = renderChime()
				const context = new AudioContext()
				const buffer = context.createBuffer(2, left.length, CHIME_RATE)
				buffer.copyToChannel(left, 0)
				buffer.copyToChannel(right, 1)
				const source = context.createBufferSource()
				const volume = context.createGain()
				source.buffer = buffer
				source.connect(volume).connect(context.destination)
				source.addEventListener("ended", () => {
					if (playing?.context === context) playing = undefined
					void context.close()
				})
				playing = { context, volume, source }
				source.start(0, (performance.now() - began) / 1000)
			}),
			fade: Effect.sync(fade),
		}
	}),
}) {
	static readonly layer = Layer.effect(this, this.make)
}

export class PlayChime extends Command.Service<PlayChime>()("intro/PlayChime", {
	args: {},
	success: Component.Noop,
}) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const sound = yield* IntroSound
			return () => sound.play.pipe(Effect.as(Component.noop))
		}),
	)
}

export class FadeChime extends Command.Service<FadeChime>()("intro/FadeChime", {
	args: {},
	success: Component.Noop,
}) {
	static readonly layer = this.toLayer(
		Effect.gen(function* () {
			const sound = yield* IntroSound
			return () => sound.fade.pipe(Effect.as(Component.noop))
		}),
	)
}
