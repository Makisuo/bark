import { Effect, FileSystem } from "effect"
import * as NodeServices from "@effect/platform-node/NodeServices"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { Storage } from "./storage.ts"

/** Runs `test` with the storage and a directory of its own, which goes when the test is over. */
const withStorage = <A>(test: (storage: Storage["Service"], directory: string) => Effect.Effect<A>) =>
	Effect.gen(function* () {
		const fs = yield* FileSystem.FileSystem
		const directory = yield* fs.makeTempDirectoryScoped({ prefix: "bark-storage-" })
		return yield* test(yield* Storage, directory)
	}).pipe(Effect.scoped, Effect.provide([Storage.layer, NodeServices.layer]), Effect.runPromise)

describe("Storage", () => {
	it("reads a file that is not there as undefined, and one it wrote as its text", async () => {
		const [missing, written, text] = await withStorage((storage, directory) =>
			Effect.gen(function* () {
				const file = join(directory, "layout.json")
				const before = yield* storage.read(file)
				const wrote = yield* storage.write(file, '{"sidebarWidth":260}')
				return [before, wrote, yield* storage.read(file)] as const
			}),
		)
		expect(missing).toBeUndefined()
		expect(written).toBe(true)
		expect(text).toBe('{"sidebarWidth":260}')
	})

	it("says a file was not written instead of failing", async () => {
		const written = await withStorage((storage, directory) =>
			storage.write(join(directory, "no-such-directory", "layout.json"), "{}"),
		)
		expect(written).toBe(false)
	})

	it("keeps the last of several writes started together", async () => {
		const text = await withStorage((storage, directory) =>
			Effect.gen(function* () {
				const file = join(directory, "sidebar.json")
				yield* Effect.forEach(["one", "two", "three"], (each) => storage.write(file, each), {
					concurrency: "unbounded",
					discard: true,
				})
				return yield* storage.read(file)
			}),
		)
		expect(text).toBe("three")
	})

	it("appends lines, and makes and removes directories with what is in them", async () => {
		const [log, afterRemove] = await withStorage((storage, directory) =>
			Effect.gen(function* () {
				const profile = join(directory, "profiles", "work")
				yield* storage.makeDirectory(profile)
				const file = join(profile, "agent-log.ndjson")
				yield* storage.append(file, "first")
				yield* storage.append(file, "second")
				const lines = yield* storage.read(file)
				yield* storage.removeDirectory(profile)
				return [lines, yield* storage.read(file)] as const
			}),
		)
		expect(log).toBe("first\nsecond\n")
		expect(afterRemove).toBeUndefined()
	})
})
