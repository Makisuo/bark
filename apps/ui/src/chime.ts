/**
 * The intro's sound, synthesized rather than shipped as a file. A soft mallet note, as off a marimba bar,
 * lands on each beat of the animation (`Intro.ts`) and climbs a D major chord, over a pad that swells
 * towards the moment the window opens, where a low bloom and a breath of air carry it through. A small
 * reverb puts it in a room.
 *
 * It is plain arithmetic into two arrays of samples, so it runs under test as it does in the browser.
 */

/** When each beat of the intro falls, in seconds from its start. The animation and the sound share them. */
export const INTRO_BEATS = {
	/** A dot of ink lands in the middle of the window, and grows into the mark's bowl. */
	dot: 0.3,
	/** The bowl's counter opens. */
	counter: 0.55,
	/** The stem rises out of the bowl: the mark is whole. */
	stem: 0.8,
	/** Colour floods the paper behind it. */
	bloom: 1.05,
	/** The name rises under the mark. */
	wordmark: 1.4,
	/** The window starts to open through the mark's counter. */
	reveal: 2.2,
	/** How long the opening takes. */
	revealLength: 0.8,
} as const

/** The rate it is rendered at; the browser resamples it for the output device. */
export const CHIME_RATE = 44_100
/** The whole sound, the tail that rings on after the window has opened included. */
const CHIME_SECONDS = 4.8

const TURN = 2 * Math.PI

/** The pitch `semitones` from the A above middle C. */
const pitch = (semitones: number) => 440 * 2 ** (semitones / 12)
const D2 = pitch(-31)
const D3 = pitch(-19)
const A3 = pitch(-12)
const E4 = pitch(-5)
const FS4 = pitch(-3)
const D4 = pitch(-7)
const A4 = pitch(0)
const D5 = pitch(5)
const FS5 = pitch(9)
const A5 = pitch(12)

interface Voice {
	/** When it sounds, in seconds from the intro's start. */
	readonly from: number
	readonly until: number
	/** Where it sits between the left speaker (-1) and the right (1). */
	readonly pan: number
	/** Its sample `seconds` after `from`. Asked once per frame, in order, so a voice may keep state. */
	readonly sample: (seconds: number) => number
}

/**
 * A wooden bar struck with a soft mallet. A bar's overtones are not a string's: the second sits two
 * octaves up and the third near ten times the pitch, and both are gone long before the note is, which
 * is what makes it wood and not a bell.
 */
const mallet = (frequency: number, from: number, level: number, pan: number): Voice => {
	// Low bars ring longer than high ones.
	const ring = 0.42 * Math.sqrt(D4 / frequency)
	return {
		from,
		until: from + ring * 7,
		pan,
		sample: (seconds) =>
			level *
			// A two millisecond attack, so the strike is a knock and not a click.
			(1 - Math.exp(-seconds / 0.002)) *
			(Math.sin(TURN * frequency * seconds) * Math.exp(-seconds / ring) +
				0.28 * Math.sin(TURN * frequency * 4 * seconds) * Math.exp(-seconds / 0.085) +
				0.09 * Math.sin(TURN * frequency * 9.2 * seconds) * Math.exp(-seconds / 0.028)),
	}
}

/** One note of the pad: it swells from the first beat to just past the reveal, and then lets go. */
const pad = (frequency: number, level: number, pan: number): Voice => {
	const peak = INTRO_BEATS.reveal + 0.15 - INTRO_BEATS.dot
	return {
		from: INTRO_BEATS.dot,
		until: CHIME_SECONDS,
		pan,
		sample: (seconds) =>
			level *
			Math.sin(TURN * frequency * seconds) *
			(seconds < peak
				? (1 - Math.cos((Math.PI * seconds) / peak)) / 2
				: Math.exp(-(seconds - peak) / 0.8)),
	}
}

/** The low note under the reveal: felt more than heard. */
const bloom = (frequency: number, level: number): Voice => ({
	from: INTRO_BEATS.reveal,
	until: CHIME_SECONDS,
	pan: 0,
	sample: (seconds) =>
		level *
		Math.sin(TURN * frequency * seconds) *
		(1 - Math.exp(-seconds / 0.06)) *
		Math.exp(-seconds / 0.7),
})

/** Noise that is the same every time: the sound is rendered once per launch, and under test. */
const noise = (seed: number) => {
	let state = seed
	return () => {
		state = (state + 0x6d2b79f5) | 0
		let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
		mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
		return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 31 - 1
	}
}

/** The air the window opens with: noise through a filter that brightens as it goes. */
const air = (seed: number, level: number, pan: number): Voice => {
	const length = INTRO_BEATS.revealLength + 0.3
	const next = noise(seed)
	let low = 0
	let lower = 0
	return {
		from: INTRO_BEATS.reveal - 0.15,
		until: INTRO_BEATS.reveal - 0.15 + length,
		pan,
		sample: (seconds) => {
			const progress = seconds / length
			const cutoff = 500 * 8 ** progress
			low += (1 - Math.exp((-TURN * cutoff) / CHIME_RATE)) * (next() - low)
			lower += (1 - Math.exp((-TURN * cutoff) / 4 / CHIME_RATE)) * (low - lower)
			return level * (low - lower) * Math.sin(Math.PI * progress) ** 2
		},
	}
}

const voices = (): ReadonlyArray<Voice> => [
	mallet(D4, INTRO_BEATS.dot, 1, 0),
	mallet(A4, INTRO_BEATS.counter, 0.8, -0.3),
	mallet(D5, INTRO_BEATS.stem, 0.74, 0.3),
	mallet(FS5, INTRO_BEATS.bloom, 0.68, -0.45),
	mallet(A5, INTRO_BEATS.wordmark, 0.7, 0.4),
	// Each pad note twice, a hair apart in pitch and on opposite sides, so the chord has width.
	...[D3, A3, E4, FS4].flatMap((frequency, index) => {
		const level = index === 2 ? 0.07 : 0.12
		return [pad(frequency * 0.9985, level, -0.8), pad(frequency * 1.0015, level, 0.8)]
	}),
	bloom(D2, 0.42),
	bloom(D3, 0.18),
	air(1, 0.55, -0.6),
	air(2, 0.55, 0.6),
]

/**
 * One channel of a Schroeder reverb: four comb filters side by side, each with a little damping in its
 * loop so the tail darkens as it fades, then two allpass filters that smear the echoes together.
 */
const reverb = (spread: number) => {
	const combs = [1557, 1617, 1491, 1422].map((delay) => ({
		line: new Float32Array(delay + spread),
		at: 0,
		damped: 0,
	}))
	const allpasses = [225, 556].map((delay) => ({ line: new Float32Array(delay + spread), at: 0 }))
	return (input: number) => {
		let wet = 0
		for (const comb of combs) {
			const echo = comb.line[comb.at] ?? 0
			comb.damped = echo * 0.72 + comb.damped * 0.28
			comb.line[comb.at] = input + comb.damped * 0.83
			comb.at = (comb.at + 1) % comb.line.length
			wet += echo
		}
		for (const allpass of allpasses) {
			const delayed = allpass.line[allpass.at] ?? 0
			allpass.line[allpass.at] = wet + delayed * 0.5
			allpass.at = (allpass.at + 1) % allpass.line.length
			wet = delayed - wet
		}
		return wet
	}
}

/** How much of the room is in the sound. */
const WET = 0.045
/** The loudest sample, well under full scale: it plays unasked, so it should not startle. */
const PEAK = 0.6
/** The end is faded to nothing over this long, so the sound stops without a tick. */
const FADE_SECONDS = 0.4

export interface Chime {
	readonly left: Float32Array<ArrayBuffer>
	readonly right: Float32Array<ArrayBuffer>
}

/** The intro's sound, as samples at `CHIME_RATE`. */
export const renderChime = (): Chime => {
	const frames = Math.round(CHIME_SECONDS * CHIME_RATE)
	const left = new Float32Array(frames)
	const right = new Float32Array(frames)
	const playing = voices().map((voice) => ({
		...voice,
		leftGain: Math.cos(((voice.pan + 1) * Math.PI) / 4),
		rightGain: Math.sin(((voice.pan + 1) * Math.PI) / 4),
	}))
	const leftRoom = reverb(0)
	const rightRoom = reverb(23)
	let peak = 0
	for (let frame = 0; frame < frames; frame++) {
		const seconds = frame / CHIME_RATE
		let dryLeft = 0
		let dryRight = 0
		for (const voice of playing) {
			if (seconds < voice.from || seconds >= voice.until) continue
			const sample = voice.sample(seconds - voice.from)
			dryLeft += sample * voice.leftGain
			dryRight += sample * voice.rightGain
		}
		const fade = Math.min(1, (CHIME_SECONDS - seconds) / FADE_SECONDS)
		const outLeft = (dryLeft + WET * leftRoom(dryLeft)) * fade
		const outRight = (dryRight + WET * rightRoom(dryRight)) * fade
		left[frame] = outLeft
		right[frame] = outRight
		peak = Math.max(peak, Math.abs(outLeft), Math.abs(outRight))
	}
	const gain = peak === 0 ? 0 : PEAK / peak
	for (let frame = 0; frame < frames; frame++) {
		left[frame] = (left[frame] ?? 0) * gain
		right[frame] = (right[frame] ?? 0) * gain
	}
	return { left, right }
}
