/**
 * The files the shell keeps in the profile, read and written through Effect's `FileSystem`. What each
 * file holds is its owner's to decode (`saved.ts`, `profiles.ts`, `permissions.ts`): a missing file is the
 * ordinary case on a first launch, so reading gives `undefined` instead of failing, and a write that
 * fails is logged and otherwise forgotten, as the browser carries on with what it has in memory.
 */
import { Context, Effect, FileSystem, Layer, Semaphore } from "effect"
import * as NodeServices from "@effect/platform-node/NodeServices"

export class Storage extends Context.Service<Storage>()("bark/Storage", {
	make: Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		/** Writes go one at a time, in the order they were asked for, so a later one is never overtaken. */
		const writes = yield* Semaphore.make(1)

		/** BOUNDARY: the file is whatever is on disk; a missing or unreadable one reads as `undefined`. */
		const read = (file: string): Effect.Effect<string | undefined> =>
			fs.readFileString(file).pipe(Effect.orElseSucceed(() => undefined))

		/** Writes the file, and says whether it was written. */
		const write = (file: string, data: string | Uint8Array): Effect.Effect<boolean> =>
			(typeof data === "string" ? fs.writeFileString(file, data) : fs.writeFile(file, data)).pipe(
				writes.withPermit,
				Effect.as(true),
				Effect.catch((error) =>
					Effect.logWarning(`Could not write ${file}`, error).pipe(Effect.as(false)),
				),
			)

		/** Adds a line to the end of the file, which is made when it is not there. */
		const append = (file: string, line: string): Effect.Effect<void> =>
			fs.writeFileString(file, `${line}\n`, { flag: "a" }).pipe(
				writes.withPermit,
				Effect.catch((error) => Effect.logWarning(`Could not write ${file}`, error)),
			)

		/** Makes the directory, and those above it, when they are not there yet. */
		const makeDirectory = (directory: string): Effect.Effect<void> =>
			fs
				.makeDirectory(directory, { recursive: true })
				.pipe(Effect.catch((error) => Effect.logWarning(`Could not make ${directory}`, error)))

		/** Deletes the directory and everything in it; one that is not there is already deleted. */
		const removeDirectory = (directory: string): Effect.Effect<void> =>
			fs
				.remove(directory, { recursive: true, force: true })
				.pipe(Effect.catch((error) => Effect.logWarning(`Could not delete ${directory}`, error)))

		/** BOUNDARY: the file's bytes, or `undefined` for a missing or unreadable one. */
		const readBytes = (file: string): Effect.Effect<Uint8Array | undefined> =>
			fs.readFile(file).pipe(Effect.orElseSucceed(() => undefined))

		/** The names of the files in the directory; one that is not there has none. */
		const list = (directory: string): Effect.Effect<ReadonlyArray<string>> =>
			fs.readDirectory(directory).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))

		/** Deletes the file; one that is not there is already deleted. */
		const remove = (file: string): Effect.Effect<void> =>
			fs
				.remove(file, { force: true })
				.pipe(Effect.catch((error) => Effect.logWarning(`Could not delete ${file}`, error)))

		return { read, readBytes, list, write, append, makeDirectory, remove, removeDirectory }
	}),
}) {
	static readonly layer = Layer.effect(this, this.make).pipe(Layer.provide(NodeServices.layer))
}
