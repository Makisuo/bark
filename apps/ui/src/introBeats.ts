/**
 * When each beat of the intro falls, in seconds from its start. The animation (`Intro.ts`, `styles.css`)
 * and its sound (`IntroSound.ts`) share them.
 *
 * They are set by the sound, which opens on four notes 0.42 seconds apart and then rings until it fades:
 * the sound starts on the first beat, each step of the dog lands on a note, the colour comes in on the
 * last of them, and the window opens as the sound starts to fade.
 */
export const INTRO_BEATS = {
	/** A dot of ink lands in the middle of the window, and grows into the dog. The sound starts. */
	dot: 0.3,
	/** Its eye opens. */
	eye: 0.72,
	/** It hops, and its ear and hind leg are drawn in: the mark is whole. */
	ear: 1.15,
	/** Colour floods the paper behind it. */
	bloom: 1.57,
	/** The name rises under the mark. */
	wordmark: 1.9,
	/** The window starts to open through the dog's eye. */
	reveal: 2.6,
	/** How long the opening takes. */
	revealLength: 0.8,
} as const
