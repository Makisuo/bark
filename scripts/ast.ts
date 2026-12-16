/**
 * What the repository's checks read of a TypeScript file through its syntax tree (oxc's, which is plain
 * ESTree JSON): its tests, which of them run, the functions it calls and the strings it holds. Comments are
 * not in the tree, so nothing commented out counts.
 */
import { parseSync } from "oxc-parser"

export interface Span {
	readonly start: number
	readonly end: number
}

export interface Node extends Span {
	readonly type: string
	readonly [key: string]: unknown
}

// BOUNDARY: oxc's AST is plain JSON; each node is told apart by `type` before its fields are read.
export const isNode = (value: unknown): value is Node =>
	typeof value === "object" && value !== null && "type" in value && typeof value.type === "string"

/** Visits every node under `root`, with the nodes around it, outermost first. */
export const walk = (root: unknown, visit: (node: Node, around: ReadonlyArray<Node>) => void) => {
	const go = (value: unknown, around: ReadonlyArray<Node>) => {
		if (Array.isArray(value)) return value.forEach((each) => go(each, around))
		if (!isNode(value)) return
		visit(value, around)
		const inner = [...around, value]
		for (const [key, child] of Object.entries(value)) if (key !== "type") go(child, inner)
	}
	go(root, [])
}

/**
 * The callee's names, root first: `it.effect(…)` is `["it", "effect"]`, and a call made by a call is its
 * maker's, so `it.skipIf(ci)(…)` is `["it", "skipIf"]`.
 */
const calleeNames = (callee: unknown): ReadonlyArray<string> | undefined => {
	if (!isNode(callee)) return undefined
	if (callee.type === "Identifier" && typeof callee.name === "string") return [callee.name]
	if (callee.type === "MemberExpression" && isNode(callee.property)) {
		const root = calleeNames(callee.object)
		const name = callee.property.name
		return root && typeof name === "string" ? [...root, name] : undefined
	}
	if (callee.type === "CallExpression") return calleeNames(callee.callee)
	return undefined
}

const TESTS = new Set(["it", "test", "describe"])
/** What makes a test not run, or run and not count. */
const NOT_RUN = new Set(["skip", "todo", "only", "skipIf", "runIf", "fails"])

/** The test call's names, when it is an `it`, `test` or `describe`. */
export const testNames = (node: Node) => {
	if (node.type !== "CallExpression") return undefined
	const names = calleeNames(node.callee)
	return names && TESTS.has(names[0] ?? "") ? names : undefined
}

/** Why a test call, or one around it, is skipped: `.skip`, `.todo` and the like; or nothing. */
const skippedBy = (node: Node, around: ReadonlyArray<Node>) => {
	for (const each of [...around, node]) {
		const names = testNames(each)
		const skipped = names?.find((name) => NOT_RUN.has(name))
		if (skipped) return each === node ? `.${skipped}` : `inside a \`.${skipped}\``
	}
	return undefined
}

/** Whether a `describe` holds an `it` or `test` that runs. */
const runsATest = (block: Node) => {
	let runs = false
	walk(block.arguments, (inner, around) => {
		const names = testNames(inner)
		if (names && names[0] !== "describe" && !skippedBy(inner, around)) runs = true
	})
	return runs
}

/**
 * Why a test call does not run, or proves nothing: it, or one around it, is `.skip`, `.todo` and the like,
 * or it is a `describe` whose every test is; or nothing.
 */
export const notRun = (node: Node, around: ReadonlyArray<Node>) =>
	skippedBy(node, around) ??
	(testNames(node)?.[0] === "describe" && !runsATest(node)
		? "a `describe` with no test that runs"
		: undefined)

/** A string a test is named with: a plain literal, or a template with nothing in it. */
export const literal = (node: unknown) => {
	if (!isNode(node)) return undefined
	if (node.type === "Literal" && typeof node.value === "string") return node.value
	if (node.type === "TemplateLiteral" && Array.isArray(node.expressions) && node.expressions.length === 0) {
		const [quasi] = Array.isArray(node.quasis) ? node.quasis : []
		return isNode(quasi) ? cooked(quasi) : undefined
	}
	return undefined
}

/** A template's piece of text, as it reads once its escapes are undone. */
const cooked = (element: Node) => {
	const value = element.value
	return typeof value === "object" &&
		value !== null &&
		"cooked" in value &&
		typeof value.cooked === "string"
		? value.cooked
		: undefined
}

export const parse = (file: string, source: string) => parseSync(file, source)

/** The names of the tests a file runs: each `it`, `test` or `describe` named, none skipped or around one. */
export const runningTests = (file: string, source: string) => {
	const found = new Set<string>()
	walk(parse(file, source).program, (node, around) => {
		if (!testNames(node) || notRun(node, around)) return
		const [first] = Array.isArray(node.arguments) ? node.arguments : []
		const name = literal(first)
		if (name !== undefined) found.add(name)
	})
	return found
}

/** The functions a file calls by name. */
export const calledNames = (file: string, source: string) => {
	const found = new Set<string>()
	walk(parse(file, source).program, (node) => {
		if (node.type !== "CallExpression" || !isNode(node.callee)) return
		if (node.callee.type === "Identifier" && typeof node.callee.name === "string")
			found.add(node.callee.name)
	})
	return found
}

/** The strings a file holds: each literal, and each piece of text of a template. */
export const strings = (file: string, source: string) => {
	const found: Array<string> = []
	walk(parse(file, source).program, (node) => {
		if (node.type === "Literal" && typeof node.value === "string") found.push(node.value)
		if (node.type === "TemplateElement") {
			const text = cooked(node)
			if (text !== undefined) found.push(text)
		}
	})
	return found
}
