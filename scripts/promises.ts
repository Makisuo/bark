/**
 * What a closed issue's fix shipped stays shipped, unless someone changes it on purpose.
 *
 * A test that proves a fix is tagged on the line right above it with the issue, or with a crash ID for a
 * crash fixed without one:
 *
 *     // promise: #12                 Makisuo/bark-releases#12, where Bark's users report bugs
 *     // promise: feedback#2          Makisuo/bark-feedback#2, what Help ▸ Send Feedback… files
 *     // promise: bark#70             Makisuo/bark#70
 *     // promise: crash-closed-tab-twice   a crash fix with no issue: `crash-` and a few lowercase words
 *     it("…", () => { … })
 *
 * The tag goes above an `it`/`test`/`describe` call (the whole block is the promise) or above a trial check
 * (`export const checkSomething = Effect.fn(…)`). `tests/promises.lock` records each tagged test with a hash
 * of its code, comments and whitespace left out. A tagged test that changes, is renamed, is skipped or is
 * deleted fails `bun run check:promises`, and so does a new one, until the lock is regenerated:
 *
 *     bun run check:promises             check the working tree (CI runs it)
 *     bun run check:promises --update    take the tagged tests as they are now
 *
 * Regenerate only when the promise itself changes, and say in the commit which issue's behaviour changes
 * and why. Without the lock, a fix's test can be rewritten to match a regression and every suite stays
 * green (Cra's #155, rewritten in its 0.1.30, came back to its reporter).
 */
import { createHash } from "node:crypto"
import { readFileSync, writeFileSync } from "node:fs"
import { parseSync } from "oxc-parser"

/** An issue (`#12`, `feedback#2`, `bark#70`) or a crash ID (`crash-closed-tab-twice`). */
const ID = /^(?:(?:feedback|bark)?#\d+|crash-[a-z0-9]+(?:-[a-z0-9]+)*)$/
const MARK = /^\s*promise:(.*)$/
/** Where the tests live: tracked TypeScript under the apps and packages. */
const SOURCES = /^(apps|packages)\/.*\.ts$/

export interface Pinned {
	readonly id: string
	/** `path::name`, the test's file and its name (a check's constant). */
	readonly test: string
	readonly hash: string
}

export interface Problem {
	readonly file: string
	readonly message: string
}

interface Span {
	readonly start: number
	readonly end: number
}

interface Node extends Span {
	readonly type: string
	readonly [key: string]: unknown
}

// BOUNDARY: oxc's AST is plain JSON; each node is told apart by `type` before its fields are read.
const isNode = (value: unknown): value is Node =>
	typeof value === "object" && value !== null && "type" in value && typeof value.type === "string"

/** The statements of a file, each block's too, in source order. */
const statements = (root: Node) => {
	const found: Array<Node> = []
	const visit = (value: unknown) => {
		if (Array.isArray(value)) return value.forEach(visit)
		if (!isNode(value)) return
		if (/(Statement|Declaration)$/.test(value.type) && value.type !== "BlockStatement") found.push(value)
		for (const [key, child] of Object.entries(value)) if (key !== "type") visit(child)
	}
	visit(root)
	return found.sort((a, b) => a.start - b.start)
}

/** The callee's names, root first: `it.effect(…)` is `["it", "effect"]`; a call of a call is none. */
const calleeNames = (callee: unknown): ReadonlyArray<string> | undefined => {
	if (!isNode(callee)) return undefined
	if (callee.type === "Identifier" && typeof callee.name === "string") return [callee.name]
	if (callee.type === "MemberExpression" && isNode(callee.property)) {
		const root = calleeNames(callee.object)
		const name = callee.property.name
		return root && typeof name === "string" ? [...root, name] : undefined
	}
	return undefined
}

const TESTS = new Set(["it", "test", "describe"])
/** What makes a test not run, or run and not count: a promise must run. */
const NOT_RUN = new Set(["skip", "todo", "only", "skipIf", "runIf", "fails"])

/** A string a test is named with: a plain literal, or a template with nothing in it. */
const literal = (node: unknown) => {
	if (!isNode(node)) return undefined
	if (node.type === "Literal" && typeof node.value === "string") return node.value
	if (node.type === "TemplateLiteral" && Array.isArray(node.expressions) && node.expressions.length === 0) {
		const [quasi] = Array.isArray(node.quasis) ? node.quasis : []
		return isNode(quasi) && isNode(quasi.value) && typeof quasi.value.cooked === "string"
			? quasi.value.cooked
			: undefined
	}
	return undefined
}

type Named = { readonly name: string } | { readonly problem: string }

/** The test a statement is, by name, or why it is none a promise can be. */
const named = (statement: Node): Named => {
	if (statement.type === "ExportNamedDeclaration" && isNode(statement.declaration))
		return named(statement.declaration)
	if (statement.type === "VariableDeclaration" && Array.isArray(statement.declarations)) {
		const [first] = statement.declarations
		if (isNode(first) && isNode(first.id) && typeof first.id.name === "string")
			return { name: first.id.name }
	}
	if (statement.type === "ExpressionStatement" && isNode(statement.expression)) {
		const call = statement.expression
		if (call.type !== "CallExpression") return { problem: "is not a test" }
		const names = calleeNames(call.callee)
		if (!names || !TESTS.has(names[0] ?? "")) return { problem: "is not an it, test or describe" }
		const skipped = names.find((name) => NOT_RUN.has(name))
		if (skipped) return { problem: `is \`.${skipped}\`: a shipped promise runs as every test does` }
		const [first] = Array.isArray(call.arguments) ? call.arguments : []
		const name = literal(first)
		return name === undefined ? { problem: "has no literal name" } : { name }
	}
	return { problem: "is not a test or a check" }
}

/** The code with its comments taken out and its whitespace collapsed, hashed. */
const digest = (source: string, span: Span, comments: ReadonlyArray<Span>) => {
	let code = ""
	let at = span.start
	for (const comment of comments) {
		if (comment.start < span.start || comment.end > span.end) continue
		code += source.slice(at, comment.start) + " "
		at = comment.end
	}
	code += source.slice(at, span.end)
	// A space is kept only between two words, where taking it out would join them.
	const normal = code
		.split(/\s+/)
		.filter(Boolean)
		.join(" ")
		.replace(/(?<![\w$]) | (?![\w$])/g, "")
	return createHash("sha256").update(normal).digest("hex").slice(0, 12)
}

/** Whether the span holds only whitespace and comments. */
const blank = (source: string, span: Span, comments: ReadonlyArray<Span>) => {
	let at = span.start
	for (const comment of comments) {
		if (comment.start < span.start || comment.end > span.end) continue
		if (source.slice(at, comment.start).trim() !== "") return false
		at = comment.end
	}
	return source.slice(at, span.end).trim() === ""
}

/** Each promise a file tags, and whatever tag names nothing it can pin. */
export const findPromises = (file: string, source: string) => {
	const promises: Array<Pinned> = []
	const problems: Array<Problem> = []
	const parsed = parseSync(file, source)
	const comments: ReadonlyArray<Span & { readonly value: string }> = parsed.comments
	const all = statements(parsed.program)
	for (const comment of comments) {
		const mark = MARK.exec(comment.value)
		if (!mark) continue
		const ids = (mark[1] ?? "").split(/[\s,]+/).filter(Boolean)
		const wrong = ids.filter((id) => !ID.test(id))
		if (ids.length === 0 || wrong.length > 0) {
			problems.push({
				file,
				message: `\`promise:${mark[1]}\` names no issue (#12, feedback#2, bark#70) or crash ID (crash-a-b)`,
			})
			continue
		}
		// The statement right below: only whitespace and other comments between.
		const next = all.find((statement) => statement.start >= comment.end)
		if (!next || !blank(source, { start: comment.end, end: next.start }, comments)) {
			problems.push({ file, message: `a \`promise:\` line with no test right below it` })
			continue
		}
		const test = named(next)
		if ("problem" in test) {
			problems.push({ file, message: `the test below \`promise:${mark[1]}\` ${test.problem}` })
			continue
		}
		const hash = digest(source, next, comments)
		for (const id of ids) promises.push({ id, test: `${file}::${test.name}`, hash })
	}
	return { promises, problems }
}

const order = (a: Pinned, b: Pinned) => a.id.localeCompare(b.id) || a.test.localeCompare(b.test)

const HEADER = `# Tests that prove a closed issue's or a crash's fix (scripts/promises.ts). Each line: issue or crash ID,
# test, hash of its code. Change a line only when the promise changes on purpose: regenerate with
# \`bun run check:promises --update\` and say in the commit which issue's behaviour changes and why.
`

export const writeLock = (promises: ReadonlyArray<Pinned>) =>
	HEADER +
	[...promises]
		.sort(order)
		.map((each) => `${each.id}\t${each.test}\t${each.hash}\n`)
		.join("")

export const readLock = (text: string): ReadonlyArray<Pinned> =>
	text
		.split("\n")
		.filter((line) => line.trim() !== "" && !line.startsWith("#"))
		.flatMap((line) => {
			const [id, test, hash] = line.split("\t")
			return id && test && hash ? [{ id, test, hash }] : []
		})

/** How the tagged tests differ from the lock: each new, changed or gone one. */
export const compare = (locked: ReadonlyArray<Pinned>, now: ReadonlyArray<Pinned>) => {
	const key = (each: Pinned) => `${each.id} ${each.test}`
	const before = new Map(locked.map((each) => [key(each), each.hash]))
	const after = new Map(now.map((each) => [key(each), each.hash]))
	const differences: Array<string> = []
	for (const each of [...now].sort(order)) {
		const was = before.get(key(each))
		if (was === undefined) differences.push(`${key(each)} is new`)
		else if (was !== each.hash) differences.push(`${key(each)} changed`)
	}
	for (const each of [...locked].sort(order))
		if (!after.has(key(each))) differences.push(`${key(each)} is gone (deleted, renamed or untagged)`)
	return differences
}

const LOCK = "tests/promises.lock"

if (import.meta.main) {
	const root = new URL("../", import.meta.url).pathname
	process.chdir(root)
	const listed = Bun.spawnSync(["git", "ls-files", "--cached", "--others", "--exclude-standard"])
	const files = listed.stdout
		.toString()
		.split("\n")
		.filter((file) => SOURCES.test(file) && !file.includes("/node_modules/"))
	const promises: Array<Pinned> = []
	const problems: Array<Problem> = []
	for (const file of files) {
		const source = (() => {
			try {
				return readFileSync(file, "utf8")
			} catch {
				// Listed by git but deleted in the working tree.
				return ""
			}
		})()
		if (!source.includes("promise:")) continue
		const found = findPromises(file, source)
		promises.push(...found.promises)
		problems.push(...found.problems)
	}
	const tests = new Map<string, string>()
	for (const each of promises) {
		const other = tests.get(each.test)
		if (other !== undefined && other !== each.hash)
			problems.push({ file: each.test, message: "two tagged tests share this name: rename one" })
		tests.set(each.test, each.hash)
	}
	if (problems.length > 0) {
		for (const problem of problems) console.error(`promises: ${problem.file}: ${problem.message}`)
		process.exit(1)
	}
	const ids = new Set(promises.map((each) => each.id))
	const summary = `${promises.length} tests pin ${ids.size} fixes`
	if (process.argv.includes("--update")) {
		writeFileSync(LOCK, writeLock(promises))
		console.log(`promises: ${summary}, written to ${LOCK}`)
	} else {
		const text = (() => {
			try {
				return readFileSync(LOCK, "utf8")
			} catch {
				return ""
			}
		})()
		const differences = compare(readLock(text), promises)
		if (differences.length > 0) {
			console.error(`promises: the tests that prove a shipped fix differ from ${LOCK}:`)
			for (const difference of differences) console.error(`  ${difference}`)
			console.error(
				"If the behaviour is meant to change, run `bun run check:promises --update` and say in the commit\n" +
					"which issue's behaviour changes and why. Otherwise put the test back.",
			)
			process.exit(1)
		}
		console.log(`promises: ${summary}, unchanged`)
	}
}
