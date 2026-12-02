/**
 * Turns a snapshot's tree into the text an agent reads. The page script builds the tree of each frame
 * (`page-script.ts`); `pages.ts` puts the trees of cross-origin frames in place under their iframe, and
 * only then is the whole printed here, so finding, the interactive list and depth work across frames.
 */
import { nothingFound } from "@bark/control"
import { Schema } from "effect"

export interface SnapshotNode {
	readonly line: string
	/** Whether the node says what it is: structure without a name is lifted out of compact snapshots. */
	readonly named: boolean
	readonly structural: boolean
	/** For an iframe the page could not reach into: its token, for the shell to find the frame by. */
	readonly frame: string | null
	readonly children: ReadonlyArray<SnapshotNode>
}

export const SnapshotNode = Schema.Struct({
	line: Schema.String,
	named: Schema.Boolean,
	structural: Schema.Boolean,
	frame: Schema.NullOr(Schema.String),
	children: Schema.Array(Schema.suspend((): Schema.Codec<SnapshotNode> => SnapshotNode)),
})

export interface RenderOptions {
	readonly interactive: boolean
	readonly compact: boolean
	readonly depth: number
	readonly find: string | null
	readonly maxChars: number
}

/** Lifts nameless structure out of the way: its children take its place. */
const compactNodes = (nodes: ReadonlyArray<SnapshotNode>): Array<SnapshotNode> =>
	nodes.flatMap((node) => {
		const children = compactNodes(node.children)
		if (node.structural && !node.named) return children
		return [{ ...node, children }]
	})

const pruneEmpty = (nodes: ReadonlyArray<SnapshotNode>): Array<SnapshotNode> =>
	nodes.flatMap((node) => {
		const children = pruneEmpty(node.children)
		if (node.structural && children.length === 0 && !node.line.startsWith("iframe")) return []
		return [{ ...node, children }]
	})

/**
 * A node's line as one line. The page script quotes everything a page wrote, but a line break that got
 * in anyway would let a page add lines of its own, such as a button with a ref that is not there.
 */
const oneLine = (line: string) => line.replace(/[\r\n\u2028\u2029]+/g, " ")

const print = (nodes: ReadonlyArray<SnapshotNode>, maxDepth: number) => {
	const lines: Array<string> = []
	const visit = (node: SnapshotNode, depth: number) => {
		lines.push(
			`${"  ".repeat(depth)}- ${oneLine(node.line)}${node.children.length > 0 && depth + 1 >= maxDepth ? " …" : ""}`,
		)
		if (depth + 1 < maxDepth) for (const child of node.children) visit(child, depth + 1)
	}
	for (const node of nodes) visit(node, 0)
	return lines
}

const flatInteractive = (nodes: ReadonlyArray<SnapshotNode>): Array<string> =>
	nodes.flatMap((node) => [
		...(node.line.includes("[ref=") ? [`- ${oneLine(node.line)}`] : []),
		...flatInteractive(node.children),
	])

/** `find` as a `/regex/flags`: the regex, `null` for plain text, or what is wrong with it. */
export const findPattern = (find: string): RegExp | null | { readonly problem: string } => {
	const pattern = /^\/(.+)\/([a-z]*)$/.exec(find)
	if (pattern === null) return null
	try {
		return new RegExp(pattern[1] ?? "", pattern[2])
	} catch (error) {
		return {
			problem: `${find} is not a valid regex: ${error instanceof Error ? error.message : String(error)}`,
		}
	}
}

/** Lines matching `find`: text to look for, or a `/regex/flags`; a regex that is not valid matches nothing. */
const found = (nodes: ReadonlyArray<SnapshotNode>, find: string) => {
	const pattern = findPattern(find)
	const matches =
		pattern === null
			? (line: string) => line.toLowerCase().includes(find.toLowerCase())
			: pattern instanceof RegExp
				? (line: string) => pattern.test(line)
				: () => false
	return print(nodes, Number.POSITIVE_INFINITY)
		.map((line) => line.trim())
		.filter(matches)
}

/** What an interactive snapshot says when there is nothing to act on, rather than nothing at all. */
export const NOTHING_INTERACTIVE = "(no interactive elements: try a full snapshot or text)"

const limit = (lines: ReadonlyArray<string>, maxChars: number) => {
	const kept: Array<string> = []
	let size = 0
	for (const line of lines) {
		if (size + line.length + 1 > maxChars) return { snapshot: kept.join("\n"), truncated: true }
		kept.push(line)
		size += line.length + 1
	}
	return { snapshot: kept.join("\n"), truncated: false }
}

export const renderSnapshot = (tree: ReadonlyArray<SnapshotNode>, options: RenderOptions) => {
	const pruned = pruneEmpty(tree)
	const nodes = options.compact ? compactNodes(pruned) : pruned
	const lines =
		options.find !== null
			? found(nodes, options.find)
			: options.interactive
				? flatInteractive(nodes)
				: print(nodes, options.depth)
	if (lines.length === 0 && options.find !== null)
		return { snapshot: nothingFound(options.find), truncated: false }
	if (lines.length === 0 && options.interactive) return { snapshot: NOTHING_INTERACTIVE, truncated: false }
	return limit(lines, options.maxChars)
}
