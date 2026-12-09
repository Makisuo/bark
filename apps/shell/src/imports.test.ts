import { Overlay } from "@bark/protocol"
import { Deferred, Effect } from "effect"
import { describe, expect, it } from "vitest"
import { makeImportSheet } from "./imports.ts"

type Progress = "Scanning" | "Found" | "Importing" | "Done"

/** Ends the scan at `index` with what it found. */
const answer = (scans: ReadonlyArray<Deferred.Deferred<Progress>>, index: number, found: Progress) => {
	const scan = scans[index]
	return scan === undefined ? Effect.die(`No scan ${index} started`) : Deferred.succeed(scan, found)
}

/** Runs `test` with a sheet whose scans wait on the deferreds it is given, in order. */
const withSheet = (
	test: (
		sheet: Effect.Success<ReturnType<typeof makeImportSheet<Progress>>>,
		scans: Array<Deferred.Deferred<Progress>>,
		setOverlay: (next: Overlay | null) => void,
	) => Effect.Effect<void>,
) =>
	Effect.gen(function* () {
		let overlay: Overlay | null = Overlay.cases.ArcImport.make({})
		const scans: Array<Deferred.Deferred<Progress>> = []
		const sheet = yield* makeImportSheet<Progress>({
			tag: "ArcImport",
			scanning: "Scanning",
			scan: () =>
				Effect.suspend(() => {
					const found = Deferred.makeUnsafe<Progress>()
					scans.push(found)
					return Deferred.await(found)
				}),
			overlay: () => overlay,
			overlayExiting: () => false,
			publish: () => undefined,
		})
		yield* test(sheet, scans, (next) => {
			overlay = next
		})
	}).pipe(Effect.runPromise)

describe("makeImportSheet", () => {
	it("shows what a scan found once it is read", () =>
		withSheet((sheet, scans) =>
			Effect.gen(function* () {
				sheet.rescan()
				expect(sheet.progress()).toBe("Scanning")
				yield* Effect.yieldNow
				yield* answer(scans, 0, "Found")
				yield* Effect.yieldNow
				expect(sheet.progress()).toBe("Found")
			}),
		))

	it("drops a slow scan that a later one replaced", () =>
		withSheet((sheet, scans) =>
			Effect.gen(function* () {
				sheet.rescan()
				yield* Effect.yieldNow
				sheet.rescan()
				yield* Effect.yieldNow
				yield* answer(scans, 0, "Found")
				yield* Effect.yieldNow
				expect(sheet.progress()).toBe("Scanning")
			}),
		))

	it("drops a scan read after the sheet closed", () =>
		withSheet((sheet, scans, setOverlay) =>
			Effect.gen(function* () {
				sheet.rescan()
				yield* Effect.yieldNow
				setOverlay(null)
				yield* answer(scans, 0, "Found")
				yield* Effect.yieldNow
				expect(sheet.progress()).toBe("Scanning")
			}),
		))

	it("keeps a running import's progress when the sheet goes, and lets it go once the import ends", () =>
		withSheet((sheet, _scans, setOverlay) =>
			Effect.gen(function* () {
				const finish = yield* Deferred.make<void>()
				sheet.run(
					Effect.gen(function* () {
						sheet.setProgress("Importing")
						yield* Deferred.await(finish)
						sheet.setProgress("Done")
					}),
				)
				yield* Effect.yieldNow
				expect(sheet.importing()).toBe(true)
				setOverlay(null)
				sheet.forget()
				sheet.rescan()
				expect(sheet.progress()).toBe("Importing")
				yield* Deferred.succeed(finish, undefined)
				yield* Effect.yieldNow
				expect(sheet.importing()).toBe(false)
				expect(sheet.progress()).toBeNull()
			}),
		))
})
