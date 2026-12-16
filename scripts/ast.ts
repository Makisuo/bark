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

/** What a condition always is, where the code says so without running: a literal, `undefined`, or `!` of one. */
const constant = (node: unknown): boolean | undefined => {
	if (!isNode(node)) return undefined
	if (node.type === "Literal") return Boolean(node.value)
	if (node.type === "Identifier" && node.name === "undefined") return false
	if (node.type === "UnaryExpression" && node.operator === "!") {
		const inner = constant(node.argument)
		return inner === undefined ? undefined : !inner
	}
	return undefined
}

/** Whether a statement always leaves its block: a `return`, `throw`, `break` or `continue`, or a block or
 * branch that always does. */
const alwaysLeaves = (node: unknown): boolean => {
	if (!isNode(node)) return false
	if (["ReturnStatement", "ThrowStatement", "BreakStatement", "ContinueStatement"].includes(node.type))
		return true
	if (node.type === "BlockStatement" && Array.isArray(node.body)) return node.body.some(alwaysLeaves)
	if (node.type === "IfStatement") {
		const taken = constant(node.test)
		if (taken === true) return alwaysLeaves(node.consequent)
		if (taken === false) return alwaysLeaves(node.alternate)
		return alwaysLeaves(node.consequent) && alwaysLeaves(node.alternate)
	}
	return false
}

const FUNCTIONS = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"])

/** The name a function is called by: its own, or the variable it is given to. */
const functionName = (fn: Node, parent: Node | undefined) => {
	const id =
		fn.type === "FunctionDeclaration"
			? fn.id
			: parent?.type === "VariableDeclarator"
				? parent.id
				: undefined
	return isNode(id) && id.type === "Identifier" && typeof id.name === "string" ? id : undefined
}

/**
 * Why `node` never runs, as far as its file shows, or nothing: in a branch whose condition is always the
 * other way (`if (false)`, `false && …`), after a statement that always leaves its block (an early
 * `return`), or in a named function nothing in the file names.
 */
const unreachable = (node: Node, around: ReadonlyArray<Node>) => {
	const [program] = around
	const chain = [...around, node]
	for (let at = 1; at < chain.length; at++) {
		const parent = chain[at - 1]
		const child = chain[at]
		if (!parent || !child) continue
		if (parent.type === "IfStatement" || parent.type === "ConditionalExpression") {
			const taken = constant(parent.test)
			if (child === parent.consequent && taken === false)
				return "under a condition that is always false"
			if (child === parent.alternate && taken === true) return "in the other branch of one always taken"
		}
		if (parent.type === "LogicalExpression" && child === parent.right) {
			const left = constant(parent.left)
			if ((parent.operator === "&&" && left === false) || (parent.operator === "||" && left === true))
				return "past a condition that always decides first"
		}
		const body = parent.type === "SwitchCase" ? parent.consequent : parent.body
		if (
			Array.isArray(body) &&
			["BlockStatement", "Program", "StaticBlock", "SwitchCase"].includes(parent.type)
		) {
			const index = body.indexOf(child)
			if (body.slice(0, Math.max(index, 0)).some(alwaysLeaves))
				return "after a statement that always leaves"
		}
		if (FUNCTIONS.has(child.type)) {
			const id = functionName(child, parent)
			if (id) {
				let named = false
				walk(program, (each) => {
					if (each !== id && each.type === "Identifier" && each.name === id.name) named = true
				})
				if (!named) return `in ${String(id.name)}, which nothing calls`
			}
		}
	}
	return undefined
}

/** Whether `node` runs only when a condition on how Bark is shown holds: headless, hidden or visible. */
const underVisibility = (node: Node, around: ReadonlyArray<Node>, source: string) => {
	const chain = [...around, node]
	return chain.some((parent, at) => {
		const child = chain[at + 1]
		const test = isNode(parent.test)
			? parent.test
			: parent.type === "LogicalExpression"
				? parent.left
				: undefined
		if (!child || !isNode(test) || child === test) return false
		if (!["IfStatement", "ConditionalExpression", "LogicalExpression"].includes(parent.type)) return false
		return /headless|BARK_WINDOW|BARK_VISIBLE|visible|unseen/.test(source.slice(test.start, test.end))
	})
}

/** Where a file calls a function or holds a string: why it never runs, if it does not, and whether it runs
 * only when Bark is shown some way. */
export interface Site {
	readonly unreachable: string | undefined
	readonly shownOnly: boolean
}

/** Each function a file calls by name, with where. */
export const callSites = (file: string, source: string) => {
	const found = new Map<string, Array<Site>>()
	walk(parse(file, source).program, (node, around) => {
		if (node.type !== "CallExpression" || !isNode(node.callee)) return
		if (node.callee.type !== "Identifier" || typeof node.callee.name !== "string") return
		const sites = found.get(node.callee.name) ?? []
		sites.push({
			unreachable: unreachable(node, around),
			shownOnly: underVisibility(node, around, source),
		})
		found.set(node.callee.name, sites)
	})
	return found
}

/** Each string a file holds, a literal or a template's text, with where. */
export const stringSites = (file: string, source: string) => {
	const found: Array<Site & { readonly text: string }> = []
	walk(parse(file, source).program, (node, around) => {
		const text =
			node.type === "Literal" && typeof node.value === "string"
				? node.value
				: node.type === "TemplateElement"
					? cooked(node)
					: undefined
		if (text !== undefined)
			found.push({
				text,
				unreachable: unreachable(node, around),
				shownOnly: underVisibility(node, around, source),
			})
	})
	return found
}
