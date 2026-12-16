/**
 * How eagerly Bark puts background tabs to sleep to free memory (Settings ▸ General): never unless the computer
 * runs low, as Firefox does; on its usual timers; or sooner, with fewer pages kept live. A sleeping tab
 * keeps its place, history and snapshot, and loads again when selected.
 */
import { Match, Schema } from "effect"

export const MemorySaver = Schema.Literals(["Off", "Balanced", "Maximum"])
export type MemorySaver = typeof MemorySaver.Type

export const MEMORY_SAVER: ReadonlyArray<MemorySaver> = MemorySaver.literals
export const DEFAULT_MEMORY_SAVER: MemorySaver = "Balanced"

export const memorySaverLabel = (mode: MemorySaver): string =>
	Match.value(mode).pipe(
		Match.when("Off", () => "Off"),
		Match.when("Balanced", () => "Balanced"),
		Match.when("Maximum", () => "Maximum"),
		Match.exhaustive,
	)

/** What the mode does, in a line for Settings. */
export const memorySaverDescription = (mode: MemorySaver): string =>
	Match.value(mode).pipe(
		Match.when("Off", () => "Tabs sleep only when the computer runs low on memory."),
		Match.when("Balanced", () => "Tabs you have not seen for an hour or two sleep, depending on memory."),
		Match.when("Maximum", () => "Tabs sleep after 30 minutes, and fewer stay open at once."),
		Match.exhaustive,
	)

/**
 * What a page says it is in the middle of, which would be lost if its tab went to sleep: text typed into
 * it and not sent, its own `onbeforeunload`, a call (even with the camera and microphone off), the
 * camera, microphone or screen, a device it opened (USB, HID, serial, Bluetooth), or a video in Picture
 * in Picture. The page's script reports it (`activity-page.ts`), and the shell decodes it with this.
 */
export const PageUse = Schema.Literals([
	"Typed",
	"BeforeUnload",
	"Call",
	"Capture",
	"Device",
	"PictureInPicture",
])
export type PageUse = typeof PageUse.Type
