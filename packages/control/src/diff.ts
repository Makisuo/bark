/**
 * Compact line-level diff for page snapshots. Agents can compare the snapshot after an action against
 * the snapshot before it, reading only what changed (with a small amount of surrounding context) instead
 * of re-reading the entire accessibility tree.
 */

export interface SnapshotDiffOptions {
	/** Unchanged lines shown around each change. Default 1. */
	readonly context?: number
}

export interface SnapshotDiff {
	/** Formatted diff text, or `"No changes."` when both snapshots match. */
	readonly text: string
	readonly added: number
	readonly removed: number
	readonly unchanged: number
	readonly changed: boolean
}

type DiffEntry =
	| { readonly kind: "same"; readonly line: string }
	| { readonly kind: "add"; readonly line: string }
	| { readonly kind: "remove"; readonly line: string }

/** Above this product, skip full LCS DP and compare sequentially after trimming common edges. */
const MAX_LCS_CELLS = 250_000

const splitLines = (text: string): ReadonlyArray<string> => {
	const normalized = text.replaceAll("\r\n", "\n").replace(/\n+$/, "")
	return normalized === "" ? [] : normalized.split("\n")
}

const lcsEntries = (
	before: ReadonlyArray<string>,
	after: ReadonlyArray<string>,
): ReadonlyArray<DiffEntry> => {
	const rows = before.length
	const cols = after.length
	if (rows * cols > MAX_LCS_CELLS) {
		return [
			...before.map((line): DiffEntry => ({ kind: "remove", line })),
			...after.map((line): DiffEntry => ({ kind: "add", line })),
		]
	}

	const width = cols + 1
	const table = new Int32Array((rows + 1) * width)
	for (let i = rows - 1; i >= 0; i--) {
		for (let j = cols - 1; j >= 0; j--) {
			table[i * width + j] =
				before[i] === after[j]
					? (table[(i + 1) * width + (j + 1)] ?? 0) + 1
					: Math.max(table[(i + 1) * width + j] ?? 0, table[i * width + (j + 1)] ?? 0)
		}
	}

	const entries: Array<DiffEntry> = []
	let i = 0
	let j = 0
	while (i < rows && j < cols) {
		const b = before[i]
		const a = after[j]
		if (b === a && b !== undefined) {
			entries.push({ kind: "same", line: b })
			i++
			j++
		} else if ((table[(i + 1) * width + j] ?? 0) >= (table[i * width + (j + 1)] ?? 0)) {
			if (b !== undefined) entries.push({ kind: "remove", line: b })
			i++
		} else {
			if (a !== undefined) entries.push({ kind: "add", line: a })
			j++
		}
	}
	while (i < rows) {
		const b = before[i]
		if (b !== undefined) entries.push({ kind: "remove", line: b })
		i++
	}
	while (j < cols) {
		const a = after[j]
		if (a !== undefined) entries.push({ kind: "add", line: a })
		j++
	}
	return entries
}

const computeEntries = (
	before: ReadonlyArray<string>,
	after: ReadonlyArray<string>,
): ReadonlyArray<DiffEntry> => {
	let prefix = 0
	while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) {
		prefix++
	}
	let suffix = 0
	while (
		suffix < before.length - prefix &&
		suffix < after.length - prefix &&
		before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
	) {
		suffix++
	}

	const middle = lcsEntries(
		before.slice(prefix, before.length - suffix),
		after.slice(prefix, after.length - suffix),
	)
	return [
		...before.slice(0, prefix).map((line): DiffEntry => ({ kind: "same", line })),
		...middle,
		...before.slice(before.length - suffix).map((line): DiffEntry => ({ kind: "same", line })),
	]
}

const formatEntries = (entries: ReadonlyArray<DiffEntry>, context: number): string => {
	const changedIndexes: Array<number> = []
	for (let i = 0; i < entries.length; i++) {
		if (entries[i]?.kind !== "same") changedIndexes.push(i)
	}
	if (changedIndexes.length === 0) return "No changes."

	const keep = new Uint8Array(entries.length)
	for (const index of changedIndexes) {
		const start = Math.max(0, index - context)
		const end = Math.min(entries.length - 1, index + context)
		for (let i = start; i <= end; i++) keep[i] = 1
	}

	const out: Array<string> = []
	let skipped = 0
	for (let i = 0; i < entries.length; i++) {
		const entry = entries[i]
		if (entry === undefined) continue
		if (keep[i] === 0) {
			skipped++
			continue
		}
		if (skipped > 0) {
			out.push(`... (${skipped} unchanged line${skipped === 1 ? "" : "s"})`)
			skipped = 0
		}
		const prefix = entry.kind === "add" ? "+" : entry.kind === "remove" ? "-" : " "
		out.push(`${prefix} ${entry.line}`)
	}
	if (skipped > 0) {
		out.push(`... (${skipped} unchanged line${skipped === 1 ? "" : "s"})`)
	}
	return out.join("\n")
}

/** Computes a compact diff between two snapshot strings, eliding distant unchanged lines. */
export const diffSnapshots = (
	before: string,
	after: string,
	options: SnapshotDiffOptions = {},
): SnapshotDiff => {
	const context = Math.max(0, Math.floor(options.context ?? 1))
	const entries = computeEntries(splitLines(before), splitLines(after))

	let added = 0
	let removed = 0
	let unchanged = 0
	for (const entry of entries) {
		if (entry.kind === "add") added++
		else if (entry.kind === "remove") removed++
		else unchanged++
	}

	const changed = added > 0 || removed > 0
	const text = formatEntries(entries, context)
	return { text, added, removed, unchanged, changed }
}
