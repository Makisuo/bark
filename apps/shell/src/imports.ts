/**
 * The sheet that imports from another browser, Arc's or Chrome and its kind's: how far its import is,
 * read for the sheet while it or the onboarding shows it, and whether an import is running. The sheet can
 * close while one runs, and opening it again shows its progress.
 */
import type { Overlay } from "@bark/protocol"
import { Effect } from "effect"

/** `S` is where an import is: being looked for, ready to choose from, importing or done. */
export interface ImportSheetOptions<S> {
	/** The overlay that is the sheet; the onboarding shows it too. */
	readonly tag: "ArcImport" | "ChromiumImport"
	/** What the sheet shows while the browser is looked for. */
	readonly scanning: S
	/** Looks for the browser and what it has. */
	readonly scan: () => Effect.Effect<S>
	readonly overlay: () => Overlay | null
	/** Whether the overlay is animating away, during which the sheet still shows what it had. */
	readonly overlayExiting: () => boolean
	readonly publish: () => void
}

interface ImportSheet<S> {
	/** How far the import is while its sheet or the onboarding is open or animating away. */
	readonly progress: () => S | null
	readonly setProgress: (progress: S) => void
	/** Whether an import is running. */
	readonly importing: () => boolean
	/** Looks for the browser for whichever of them is open, unless an import is running, whose progress it shows. */
	readonly rescan: () => void
	/** Runs the import; once it ends, a sheet closed meanwhile has nothing left to show. */
	readonly run: <E>(program: Effect.Effect<void, E>) => void
	/** The sheet is gone: what it showed goes too, unless an import is running. */
	readonly forget: () => void
}

export const makeImportSheet = Effect.fnUntraced(function* <S>(options: ImportSheetOptions<S>) {
	const runFork = Effect.runForkWith(yield* Effect.context<never>())
	const { tag, overlay, publish } = options
	let progress: S | null = null
	/** Bumped on every scan, so a slow read for an earlier one is dropped. */
	let scans = 0
	let importing = false

	/** Whether what is over the page shows the sheet: itself, or the onboarding's step. */
	const shows = () => {
		const shown = overlay()
		return shown?._tag === tag || (shown?._tag === "Intro" && shown.onboarding)
	}

	const sheet: ImportSheet<S> = {
		progress: () => progress,
		setProgress: (next) => {
			progress = next
			publish()
		},
		importing: () => importing,
		rescan: () => {
			if (importing) return
			const scan = ++scans
			progress = options.scanning
			publish()
			runFork(
				options.scan().pipe(
					Effect.map((found) => {
						if (scan !== scans || importing || !shows()) return
						progress = found
						publish()
					}),
				),
			)
		},
		run: (program) => {
			importing = true
			runFork(
				program.pipe(
					Effect.ensuring(
						Effect.sync(() => {
							importing = false
							if (!shows() && !options.overlayExiting()) progress = null
							publish()
						}),
					),
				),
			)
		},
		forget: () => {
			if (!importing) progress = null
		},
	}
	return sheet
})
