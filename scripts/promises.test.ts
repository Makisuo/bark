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

	it("hashes a string's, a template's and a regular expression's spaces as they are", () => {
		const hash = (body: string) => findPromises(file, tagged(body)).promises[0]?.hash
		expect(hash(`expect(x).toBe("a: b")`)).not.toBe(hash(`expect(x).toBe("a:b")`))
		expect(hash("expect(x).toBe(`a  b`)")).not.toBe(hash("expect(x).toBe(`a b`)"))
		expect(hash("expect(x).toMatch(/a b/)")).not.toBe(hash("expect(x).toMatch(/ab/)"))
		expect(hash(`expect(x).toBe( "a b" )`)).toBe(hash(`expect(x).toBe("a b")`))
	})

	it("names a test from a template with nothing in it", () => {
		const source = tagged("").replace(`"keeps the account's bookmarks"`, "`keeps bookmarks`")
		expect(findPromises(file, source)).toEqual({
			promises: [{ id: "feedback#2", test: `${file}::keeps bookmarks`, hash: expect.any(String) }],
			problems: [],
		})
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

	it("refuses a test in a skipped describe, and one skipped by a condition", () => {
		const inSkipped = findPromises(
			file,
			`describe.skip("bookmarks", () => {\n\t// promise: #4\n\tit("keeps them", () => {})\n})\n`,
		).problems
		const curried = findPromises(file, `// promise: #4\nit.skipIf(ci)("keeps them", () => {})\n`).problems
		const inCurried = findPromises(
			file,
			`describe.skipIf(ci)("bookmarks", () => {\n\t// promise: #4\n\tit("keeps them", () => {})\n})\n`,
		).problems
		expect([inSkipped, curried, inCurried].map((each) => each.map((problem) => problem.message))).toEqual(
			[
				[
					"the test below `promise: #4` is inside a `.skip`: a shipped promise runs as every test does",
				],
				["the test below `promise: #4` is .skipIf: a shipped promise runs as every test does"],
				[
					"the test below `promise: #4` is inside a `.skipIf`: a shipped promise runs as every test does",
				],
			],
		)
	})

	it("refuses a tagged describe whose every test is skipped", () => {
		const { problems } = findPromises(
			file,
			`// promise: #4\ndescribe("bookmarks", () => {\n\tit.skip("keeps them", () => {})\n\tit.todo("syncs them")\n})\n`,
		)
		expect(problems.map((each) => each.message)).toEqual([
			"the test below `promise: #4` is a `describe` with no test that runs: a shipped promise runs as every test does",
		])
	})

	it("refuses a constant that is no exported check", () => {
		const { problems } = findPromises(file, `// promise: #4\nconst helper = 1\n`)
		expect(problems.map((each) => each.message)).toEqual([
			"the test below `promise: #4` is not exported: a check is `export const`",
		])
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
