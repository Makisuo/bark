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
 * green, and the bug comes back to the person who reported it.
 */
import { createHash } from "node:crypto"
import { readFileSync, writeFileSync } from "node:fs"
import { dirname, join, normalize } from "node:path"
import { fileURLToPath } from "node:url"
import { isNode, literal, type Node, notRun, parse, type Span, testNames, walk } from "./ast.ts"

/** An issue (`#12`, `feedback#2`, `bark#70`) or a crash ID (`crash-closed-tab-twice`). */
const ID = /^(?:(?:feedback|bark)?#\d+|crash-[a-z0-9]+(?:-[a-z0-9]+)*)$/
const MARK = /^\s*promise:(.*)$/
/** Where the tests live: tracked TypeScript under the apps and packages. */
const SOURCES = /^(apps|packages)\/.*\.tsx?$/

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

interface Statement {
	readonly node: Node
	/** The nodes around it, outermost first. */
	readonly around: ReadonlyArray<Node>
}

/** The statements of a file, each block's too, in source order. */
const statements = (root: unknown) => {
	const found: Array<Statement> = []
	walk(root, (node, around) => {
		if (/(Statement|Declaration)$/.test(node.type) && node.type !== "BlockStatement")
			found.push({ node, around })
	})
	return found.sort((a, b) => a.node.start - b.node.start)
}

type Named = { readonly name: string } | { readonly problem: string }

/** The test a statement is, by name, or why it is none a promise can be. */
const named = ({ node: statement, around }: Statement): Named => {
	if (statement.type === "ExportNamedDeclaration" && isNode(statement.declaration)) {
		const declaration = statement.declaration
		if (declaration.type === "VariableDeclaration" && Array.isArray(declaration.declarations)) {
			const [first] = declaration.declarations
			if (isNode(first) && isNode(first.id) && typeof first.id.name === "string")
				return { name: first.id.name }
		}
		return { problem: "is not an exported check (`export const checkSomething = …`)" }
	}
	if (statement.type === "VariableDeclaration")
		return { problem: "is not exported: a check is `export const`" }
	if (statement.type === "ExpressionStatement" && isNode(statement.expression)) {
		const call = statement.expression
		if (call.type !== "CallExpression") return { problem: "is not a test" }
		if (!testNames(call)) return { problem: "is not an it, test or describe" }
		const skipped = notRun(call, around)
		if (skipped) return { problem: `is ${skipped}: a shipped promise runs as every test does` }
		const [first] = Array.isArray(call.arguments) ? call.arguments : []
		const name = literal(first)
		return name === undefined ? { problem: "has no literal name" } : { name }
	}
	return { problem: "is not a test or a check" }
}

/**
 * The code as it is hashed: its comments taken out and its whitespace collapsed, and its strings, templates
 * and regular expressions kept to the letter, so a change of a string's spaces is a change.
 */
const normalized = (source: string, statement: Node, comments: ReadonlyArray<Span>) => {
	const literals: Array<Span> = []
	walk(statement, (node) => {
		if (node.type === "Literal" || node.type === "TemplateElement") literals.push(node)
	})
	const cuts = [
		...comments
			.filter((each) => each.start >= statement.start && each.end <= statement.end)
			.map((each) => ({ ...each, kept: false })),
		...literals.map((each) => ({ start: each.start, end: each.end, kept: true })),
	].sort((a, b) => a.start - b.start)
	let code = ""
	const kept: Array<string> = []
	let at = statement.start
	for (const cut of cuts) {
		if (cut.start < at) continue
		code += source.slice(at, cut.start) + (cut.kept ? " $L " : " ")
		if (cut.kept) kept.push(source.slice(cut.start, cut.end))
		at = cut.end
	}
	code += source.slice(at, statement.end)
	// A space is kept only between two words, where taking it out would join them.
	const normal = code
		.split(/\s+/)
		.filter(Boolean)
		.join(" ")
		.replace(/(?<![\w$]) | (?![\w$])/g, "")
	return normal + "\n" + JSON.stringify(kept)
}

/** What a test is read with beside its own file: the repository's files, and each one's text. */
export interface Context {
	readonly files: ReadonlyArray<string>
	readonly read: (file: string) => string | undefined
}

const NO_CONTEXT: Context = { files: [], read: () => undefined }

/** The names a declaration's pattern binds: `a`, `{ a, b: c }`, `[a, ...rest]`. */
const bound = (pattern: unknown): ReadonlyArray<string> => {
	const names: Array<string> = []
	walk(pattern, (node, around) => {
		// A key of an object pattern, or a default's value, binds nothing.
		const parent = around.at(-1)
		if (node.type !== "Identifier" || typeof node.name !== "string") return
		if (parent?.type === "Property" && parent.key === node && parent.value !== node) return
		if (parent?.type === "AssignmentPattern" && parent.right === node) return
		names.push(node.name)
	})
	return names
}

interface Declared {
	readonly node: Node
	/** The block or program it is declared in: what it is seen from. */
	readonly scope: Span
}

const IMPORTED = /^Import(Default|Namespace)?Specifier$/

/** The module an import's name comes from, kept by the name's own node. */
const importedFrom = new WeakMap<Node, string>()

/** Every declaration of the file, by the names it binds. */
const declarationsOf = (program: Node) => {
	const found = new Map<string, Array<Declared>>()
	walk(program, (node, around) => {
		const names =
			node.type === "VariableDeclarator"
				? bound(node.id)
				: (node.type === "FunctionDeclaration" || node.type === "ClassDeclaration") && isNode(node.id)
					? bound(node.id)
					: IMPORTED.test(node.type)
						? bound(node.local)
						: []
		if (names.length === 0) return
		// An import's name, by itself and its module: another name in the same import is not read.
		const declaration = around.at(-1)
		if (IMPORTED.test(node.type) && isNode(declaration?.source))
			importedFrom.set(node, String(declaration.source.value))
		const scope =
			[...around].reverse().find((each) => /^(Program|BlockStatement|StaticBlock)$/.test(each.type)) ??
			program
		// A variable's whole statement, so `const a = 1, b = a` is read as written.
		const statement = node.type === "VariableDeclarator" ? (around.at(-1) ?? node) : node
		for (const name of names) found.set(name, [...(found.get(name) ?? []), { node: statement, scope }])
	})
	return found
}

/** The names a node reads. */
const readNames = (node: Node) => {
	const names = new Set<string>()
	walk(node, (each) => {
		if (each.type === "Identifier" && typeof each.name === "string") names.add(each.name)
	})
	return names
}

const inside = (inner: Span, outer: Span) => inner.start >= outer.start && inner.end <= outer.end

/** The calls that run around a test, in the file or a `describe` that holds it. */
const HOOKS = new Set(["beforeEach", "afterEach", "beforeAll", "afterAll"])

/**
 * The hooks that run around `statement`: each `beforeEach`, `afterEach`, `beforeAll` or `afterAll` called
 * at the top of the file or of a block that holds it, as a `describe`'s.
 */
const hooksOf = (statement: Node, program: Node) => {
	let blocks: ReadonlyArray<Node> = []
	walk(program, (node, around) => {
		if (node === statement) blocks = around.filter((each) => /^(Program|BlockStatement)$/.test(each.type))
	})
	return blocks.flatMap((block) =>
		(Array.isArray(block.body) ? block.body : []).filter(
			(each): each is Node =>
				isNode(each) &&
				each.type === "ExpressionStatement" &&
				isNode(each.expression) &&
				each.expression.type === "CallExpression" &&
				isNode(each.expression.callee) &&
				each.expression.callee.type === "Identifier" &&
				HOOKS.has(String(each.expression.callee.name)),
		),
	)
}

/**
 * What a pinned test depends on in its own file, beside itself: the hooks that run around it, each
 * declaration it or they read that is seen from it (a helper, a fixture's value, a `describe`'s
 * constant, an import), and theirs in turn, in source order.
 */
const supportOf = (statement: Node, program: Node) => {
	const declared = declarationsOf(program)
	const hooks = hooksOf(statement, program)
	const taken = new Set<Node>(hooks)
	const queue: Array<Node> = [statement, ...hooks]
	const within = (node: Node) => inside(node, statement) || hooks.some((hook) => inside(node, hook))
	for (let reader = queue.shift(); reader !== undefined; reader = queue.shift())
		for (const name of readNames(reader))
			for (const { node, scope } of declared.get(name) ?? [])
				if (!taken.has(node) && !within(node) && inside(reader, scope)) {
					taken.add(node)
					queue.push(node)
				}
	return [...taken].sort((a, b) => a.start - b.start)
}

/**
 * The files a test and what it reads name by a string, as a fixture is: one beside the test, or one
 * whose path ends with the name, under the repository's files.
 */
const fixturesOf = (file: string, nodes: ReadonlyArray<Node>, { files }: Context) => {
	const named = new Set<string>()
	for (const node of nodes)
		walk(node, (each) => {
			if (
				each.type === "Literal" &&
				typeof each.value === "string" &&
				/^[\w./-]+\.\w+$/.test(each.value)
			)
				named.add(each.value)
		})
	const found = new Set<string>()
	for (const name of named) {
		const beside = normalize(join(dirname(file), name))
		for (const each of files)
			if (each !== file && (each === beside || each.endsWith("/" + name.replace(/^\.\//, ""))))
				found.add(each)
	}
	return [...found].sort()
}

/** A pinned test's hash: its code, the hooks around it, the code and imports they read, and the fixtures they name. */
const digest = (
	file: string,
	source: string,
	statement: Node,
	program: Node,
	comments: ReadonlyArray<Span>,
	context: Context,
) => {
	const support = supportOf(statement, program)
	const hash = createHash("sha256").update(normalized(source, statement, comments))
	for (const node of support)
		hash.update(
			"\n--\n" +
				normalized(source, node, comments) +
				(importedFrom.has(node) ? ` from ${JSON.stringify(importedFrom.get(node))}` : ""),
		)
	for (const fixture of fixturesOf(file, [statement, ...support], context))
		hash.update(`\n-- ${fixture}\n` + (context.read(fixture) ?? "(missing)"))
	return hash.digest("hex").slice(0, 12)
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
export const findPromises = (file: string, source: string, context: Context = NO_CONTEXT) => {
	const promises: Array<Pinned> = []
	const problems: Array<Problem> = []
	const parsed = parse(file, source)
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
		const next = all.find((statement) => statement.node.start >= comment.end)
		if (!next || !blank(source, { start: comment.end, end: next.node.start }, comments)) {
			problems.push({ file, message: `a \`promise:\` line with no test right below it` })
			continue
		}
		const test = named(next)
		if ("problem" in test) {
			problems.push({ file, message: `the test below \`promise:${mark[1]}\` ${test.problem}` })
			continue
		}
		const hash = digest(file, source, next.node, parsed.program, comments, context)
		for (const id of ids) promises.push({ id, test: `${file}::${test.name}`, hash })
	}
	// One `.only` in the file runs it alone, and none of the pinned tests beside it.
	if (promises.length > 0)
		walk(parsed.program, (node) => {
			if (testNames(node)?.includes("only"))
				problems.push({
					file,
					message: "has an `.only`, which keeps the pinned tests beside it from running",
				})
		})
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
	process.chdir(fileURLToPath(new URL("../", import.meta.url)))
	const listed = Bun.spawnSync(["git", "ls-files", "--cached", "--others", "--exclude-standard"])
	// No list of files would find no promise, and `--update` would empty the lock.
	if (!listed.success) {
		console.error("promises: git ls-files failed:", listed.stderr.toString())
		process.exit(1)
	}
	const files = listed.stdout
		.toString()
		.split("\n")
		.filter((file) => file !== "" && !file.includes("node_modules/"))
	const read = (file: string) => {
		try {
			return readFileSync(file, "utf8")
		} catch {
			return undefined
		}
	}
	const context: Context = { files, read }
	const promises: Array<Pinned> = []
	const problems: Array<Problem> = []
	for (const file of files.filter((each) => /\.tsx?$/.test(each))) {
		const source = (() => {
			try {
				return readFileSync(file, "utf8")
			} catch {
				// Listed by git but deleted in the working tree.
				return ""
			}
		})()
		if (!source.includes("promise:")) continue
		const found = findPromises(file, source, context)
		// The lock reads the apps' and packages' tests: a tag anywhere else would pin nothing anyone checks.
		if (!SOURCES.test(file)) {
			if (found.promises.length > 0 || found.problems.length > 0)
				problems.push({
					file,
					message: "tags a promise outside apps/ and packages/, which the lock reads",
				})
			continue
		}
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
