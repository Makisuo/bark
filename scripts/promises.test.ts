import { describe, expect, it } from "vitest"
import { compare, findPromises, readLock, writeLock } from "./promises.ts"

const file = "apps/ui/src/example.test.ts"

const tagged = (body: string, tag = "// promise: feedback#2") => `import { it } from "vitest"
${tag}
it("keeps the account's bookmarks", () => {
	${body}
})
`

describe("findPromises", () => {
	it("pins the test right below a tag, under each issue it names", () => {
		const { promises, problems } = findPromises(
			file,
			tagged("expect(1).toBe(1)", "// promise: #4 crash-closed-tab"),
		)
		expect(problems).toEqual([])
		expect(promises.map((each) => [each.id, each.test])).toEqual([
			["#4", `${file}::keeps the account's bookmarks`],
			["crash-closed-tab", `${file}::keeps the account's bookmarks`],
		])
	})

	it("hashes the test's code, not its comments or whitespace", () => {
		const [plain] = findPromises(file, tagged("expect(1).toBe(1)")).promises
		const [commented] = findPromises(file, tagged("// why\n\t\texpect(1)  .toBe(1)")).promises
		const [changed] = findPromises(file, tagged("expect(1).toBe(2)")).promises
		expect(commented?.hash).toBe(plain?.hash)
		expect(changed?.hash).not.toBe(plain?.hash)
	})

	it("pins a trial check by its name", () => {
		const source = `// promise: crash-pointer-move\nexport const checkPointer = Effect.fn("Trial.checkPointer")(function* () {})\n`
		expect(findPromises(file, source).promises.map((each) => each.test)).toEqual([
			`${file}::checkPointer`,
		])
	})

	it("refuses a tag that names no issue, a skipped test, and a tag with nothing below it", () => {
		const wrong = findPromises(file, tagged("", "// promise: issue 4")).problems
		const skipped = findPromises(file, tagged("", "// promise: #4").replace("it(", "it.skip(")).problems
		const untagged = findPromises(file, `const a = 1\n\nconst b = 2\n`).problems
		const orphan = findPromises(file, `it("a", () => {\n\t// promise: #4\n})\n`).problems
		expect([wrong, skipped, untagged, orphan].map((each) => each.length)).toEqual([1, 1, 0, 1])
		expect(skipped[0]?.message).toContain(".skip")
	})
})

describe("compare", () => {
	const lock = (body: string) => readLock(writeLock(findPromises(file, tagged(body)).promises))

	it("passes a lock taken from the same tests", () => {
		expect(
			compare(lock("expect(1).toBe(1)"), findPromises(file, tagged("expect(1).toBe(1)")).promises),
		).toEqual([])
	})

	it("fails a tagged test that changed, a new one and one that went", () => {
		const locked = lock("expect(1).toBe(1)")
		expect(compare(locked, findPromises(file, tagged("expect(1).toBe(2)")).promises)).toEqual([
			`feedback#2 ${file}::keeps the account's bookmarks changed`,
		])
		expect(compare([], locked)).toEqual([`feedback#2 ${file}::keeps the account's bookmarks is new`])
		expect(compare(locked, [])).toEqual([
			`feedback#2 ${file}::keeps the account's bookmarks is gone (deleted, renamed or untagged)`,
		])
	})
})
