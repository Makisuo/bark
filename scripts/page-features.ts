/**
 * Every way a page reaches its browser, and what tests it (`tests/page-features.tsv`, `docs/testing.md`).
 *
 * Each CEF handler callback Bark's Chromium engine implements (`apps/shell/native/chromium/src/*.rs`) and
 * each WebKit delegate method its WebKit engine implements (`apps/shell/native/webkit/*.swift`) has a row,
 * which names the test that covers it or says why none does:
 *
 *     trial checkPages                       a check of the trial run (`apps/shell/src/engine/trial`)
 *     smoke "what it logs"                   a step of the smoke run in `apps/shell/src/rune/Rune.ts`
 *     play apps/ui/src/Downloads.play.test.ts::name   an Effect UI Play test
 *     rune apps/ui/src/rune/x.test.ts::name  a Rune flow
 *     unit apps/shell/src/x.test.ts::name    a unit test
 *     gap: why                               known to need a test, which another change adds
 *     n/a: why                               nothing a page does reaches it, or nothing Bark shows
 *
 * Several tests are separated by `;`. A row may also name a callback Bark could implement but does not yet,
 * as `gap: not implemented; why` or `n/a: not implemented; why`.
 * Its `runs` column says how the callback is checked:
 *
 *     hidden    by the trial, in Bark as it runs, in a window no one sees (a headless smoke run, as CI and
 *               agents run it, or `BARK_WINDOW=hidden`)
 *     visible   by the trial, only in a window on screen
 *     unit      only by unit, Play or Rune tests, which stand in for the engine: not checked in Bark
 *     -         not at all: a gap, or nothing to check
 *
 * `bun run check:page-features` fails when an implemented callback has no row, a row names a callback its
 * engine does not implement without saying so, a row names a test that is not there or never runs
 * (skipped, under `if (false)`, after an early return, in a function nothing calls), or its `runs` says
 * otherwise than its tests.
 */
import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { callSites, runningTests, type Site, stringSites } from "./ast.ts"

export interface Row {
	readonly engine: string
	readonly callback: string
	readonly covered: string
	readonly runs: string
	readonly what: string
	readonly line: number
}

/**
 * Rust's or Swift's code without its comments, strings and characters, each blanked to spaces so the rest
 * keeps its place: block and line comments, Swift's multiline strings (`"""…"""`), raw strings (Rust's
 * `r#"…"#`, Swift's `#"…"#`), strings and characters.
 */
const codeOnly = (source: string) =>
	source.replace(
		/\/\*[\s\S]*?\*\/|\/\/[^\n]*|(#*)"""[\s\S]*?"""\1|\br(#*)"[\s\S]*?"\2|(#+)"[\s\S]*?"\3|'(?:\\.|[^'\\])'|"(?:\\.|[^"\\])*"/g,
		(each) => each.replace(/[^\n]/g, " "),
	)

/** The callbacks of each CEF handler a Rust file implements, as `LoadHandler.on_load_start`. */
export const cefCallbacks = (source: string): ReadonlyArray<string> => {
	const code = codeOnly(source)
	const found: Array<string> = []
	for (const impl of code.matchAll(/\bimpl\s+(\w+Handler)\s*\{/g)) {
		// The methods of the impl itself, at its own depth, not what their bodies hold.
		let depth = 0
		for (let at = (impl.index ?? 0) + impl[0].length - 1; at < code.length; at++) {
			if (code[at] === "{") depth++
			else if (code[at] === "}" && --depth === 0) break
			else if (depth === 1) {
				const fn = /^fn\s+(\w+)\s*\(/.exec(code.slice(at, at + 80))
				if (fn && /\W/.test(code[at - 1] ?? " ")) found.push(`${impl[1]}.${fn[1]}`)
			}
		}
	}
	return found
}

/**
 * The delegate methods a Swift file implements, by their Objective-C selector where it names one
 * (`_webView:contextMenuDidCreateDownload:`), else by the method, its second label and that label's type
 * (`webView:decidePolicyFor:WKNavigationAction`).
 */
export const webKitCallbacks = (text: string): ReadonlyArray<string> => {
	// The selectors are in the code, not in a string: what is commented out is not implemented.
	const source = codeOnly(text)
	const found: Array<string> = []
	for (const method of source.matchAll(
		/(?:@objc\(([^)]+)\)\s*)?func\s+(webView|download|userContentController)\s*\(\s*_\s+\w+\s*:\s*[\w!?]+\s*,\s*(\w+)(?:\s+\w+)?\s*:\s*([\w!?]+)/g,
	)) {
		const [, selector, name, label, type] = method
		// The script message handler that answers its page (`WKScriptMessageHandlerWithReply`) has the same
		// first labels as the one that does not: its last label tells them apart.
		const parameters = source.slice(method.index, source.indexOf("{", method.index))
		if (name === "userContentController" && /\breplyHandler\s*:/.test(parameters))
			found.push("userContentController:didReceive:replyHandler")
		else found.push(selector ?? `${name}:${label}:${(type ?? "").replace(/[!?]$/, "")}`)
	}
	// A delegate method with no arguments but its object: `webViewDidClose(_:)`, `downloadDidFinish(_:)`.
	for (const named of source.matchAll(/func\s+((?:webView|download)[A-Z]\w*)\s*\(/g))
		if (named[1]) found.push(named[1])
	// A private selector named on a method of another name.
	for (const named of source.matchAll(/@objc\((_webView:[^)]+)\)\s*func\s+(?!webView\b)\w+/g))
		if (named[1]) found.push(named[1])
	return found
}

export const readTable = (text: string): ReadonlyArray<Row> =>
	text.split("\n").flatMap((line, index) => {
		if (line.trim() === "" || line.startsWith("#")) return []
		const [engine = "", callback = "", covered = "", runs = "", what = ""] = line.split("\t")
		return [{ engine, callback, covered, runs, what, line: index + 1 }]
	})

/** A row's tests: each `kind reference` it names, or none for `n/a:` and `gap:`. */
export const testsOf = (covered: string) =>
	/^(n\/a|gap):/.test(covered)
		? []
		: covered
				.split(";")
				.map((each) => each.trim())
				.filter(Boolean)

export interface Sources {
	/** The callbacks each engine implements. */
	readonly implemented: ReadonlyMap<string, ReadonlyArray<string>>
	/** Whether a file of the repository exists, and its text. */
	readonly read: (file: string) => string | undefined
}

/** Whether a row says its callback is not implemented yet. */
const NOT_IMPLEMENTED = /^(gap|n\/a): not implemented\b/

/** What a row's `runs` must say, by its tests: checked by the trial, by unit tests only, or not at all. */
export const runsFor = (covered: string) => {
	const tests = testsOf(covered)
	if (tests.some((test) => /^(trial|smoke)\s/.test(test))) return ["hidden", "visible"]
	return tests.length > 0 ? ["unit"] : ["-"]
}

/**
 * What is wrong with the table: an implemented callback without a row, a row for one not implemented that
 * does not say so, a row whose test is not there or never runs, or whose `runs` says otherwise.
 */
export const problems = (rows: ReadonlyArray<Row>, sources: Sources) => {
	const found: Array<string> = []
	const seen = new Set<string>()
	for (const row of rows) {
		const key = `${row.engine} ${row.callback}`
		if (seen.has(key)) found.push(`line ${row.line}: ${key} has two rows`)
		seen.add(key)
		const implemented = sources.implemented.get(row.engine)
		if (!implemented) found.push(`line ${row.line}: no engine ${row.engine} (chromium or webkit)`)
		else if (!implemented.includes(row.callback) && !NOT_IMPLEMENTED.test(row.covered))
			found.push(
				`line ${row.line}: ${key} is not implemented: rename the row, or say \`gap: not implemented; why\``,
			)
		else if (implemented.includes(row.callback) && NOT_IMPLEMENTED.test(row.covered))
			found.push(`line ${row.line}: ${key} is implemented, though its row says not`)
		if (!/^(n\/a|gap): \S/.test(row.covered) && testsOf(row.covered).length === 0)
			found.push(`line ${row.line}: ${key} names no test, and no \`n/a: why\` or \`gap: why\``)
		if (row.what.trim() === "") found.push(`line ${row.line}: ${key} says nothing of what a page does`)
		const runs = runsFor(row.covered)
		if (!runs.includes(row.runs))
			found.push(
				`line ${row.line}: ${key} runs \`${row.runs}\`: say ${runs.map((each) => `\`${each}\``).join(" or ")}` +
					(runs[0] === "unit" ? ", for tests that stand in for the engine" : ""),
			)
		const shown: Array<boolean> = []
		for (const test of testsOf(row.covered)) {
			const checked = checkOf(test, sources.read)
			if (typeof checked === "string") found.push(`line ${row.line}: ${key}: ${checked}`)
			else if (checked) shown.push(checked.shownOnly)
		}
		// Checked in a window no one sees: by a check that runs however Bark is shown.
		if (row.runs === "hidden" && shown.length > 0 && shown.every(Boolean))
			found.push(
				`line ${row.line}: ${key} runs \`hidden\`, but its checks run only as Bark is shown some way`,
			)
	}
	for (const [engine, callbacks] of sources.implemented)
		for (const callback of new Set(callbacks))
			if (!seen.has(`${engine} ${callback}`))
				found.push(`${engine} ${callback} is implemented but has no row in tests/page-features.tsv`)
	return found
}

const TRIAL = "apps/shell/src/engine/trial"
const RUNE = "apps/shell/src/rune/Rune.ts"
const TRIAL_FILES = ["agent.ts", "downloads.ts", "pages.ts", "features.ts"]

/** Where Rune.ts reaches a check: a site that runs, however Bark is shown if one does; else why none runs. */
const reached = (sites: ReadonlyArray<Site>, what: string) => {
	if (sites.length === 0) return `${RUNE} never reaches ${what}`
	const runs = sites.filter((site) => site.unreachable === undefined)
	return runs.length === 0
		? `${RUNE} reaches ${what} only ${sites[0]?.unreachable ?? ""}`
		: (runs.find((site) => !site.shownOnly) ?? runs[0])
}

/**
 * Why a test a row names is not there or never runs; else, for a check of the trial's, where it runs, or
 * nothing for a test file's.
 */
const checkOf = (test: string, read: Sources["read"]): string | Site | undefined => {
	const [kind = "", reference = ""] = test.split(/\s+(.*)/s)
	if (kind === "trial") {
		const defined = TRIAL_FILES.some((file) =>
			new RegExp(`export const ${reference.replace(/\W/g, "\\$&")}\\b`).test(
				read(`${TRIAL}/${file}`) ?? "",
			),
		)
		if (!defined) return `no trial check ${reference} in ${TRIAL}`
		// A check nothing runs proves nothing.
		return reached(callSites(RUNE, read(RUNE) ?? "").get(reference) ?? [], `the trial check ${reference}`)
	}
	if (kind === "smoke") {
		const said = /^"(.+)"$/.exec(reference)?.[1]
		if (!said) return `smoke ${reference} names no step: quote what it logs`
		return reached(
			stringSites(RUNE, read(RUNE) ?? "").filter((each) => each.text.includes(said)),
			`a step that logs "${said}"`,
		)
	}
	if (kind === "play" || kind === "rune" || kind === "unit") {
		const [file = "", name = ""] = reference.split("::")
		const source = read(file)
		if (source === undefined) return `no file ${file}`
		if (kind === "play" && !file.endsWith(".play.test.ts")) return `${file} is no Play test`
		if (!/\.test\.ts$/.test(file)) return `${file} is no test file`
		// A test skipped, or in a `describe` skipped, proves nothing.
		if (!name || !runningTests(file, source).has(name))
			return `no test that runs named "${name}" in ${file}`
		return undefined
	}
	return `\`${test}\` is not \`trial\`, \`smoke\`, \`play\`, \`rune\` or \`unit\` with a test`
}

const TABLE = "tests/page-features.tsv"

if (import.meta.main) {
	process.chdir(fileURLToPath(new URL("../", import.meta.url)))
	const filesIn = (dir: string, suffix: string) =>
		readdirSync(dir)
			.filter((file) => file.endsWith(suffix))
			.map((file) => readFileSync(join(dir, file), "utf8"))
	const implemented = new Map([
		["chromium", filesIn("apps/shell/native/chromium/src", ".rs").flatMap(cefCallbacks)],
		["webkit", filesIn("apps/shell/native/webkit", ".swift").flatMap(webKitCallbacks)],
	])
	if (process.argv.includes("--list")) {
		for (const [engine, callbacks] of implemented)
			for (const callback of [...new Set(callbacks)].sort()) console.log(`${engine}\t${callback}`)
		process.exit(0)
	}
	const read = (file: string) => {
		try {
			return readFileSync(file, "utf8")
		} catch {
			return undefined
		}
	}
	const rows = readTable(read(TABLE) ?? "")
	const found = problems(rows, { implemented, read })
	if (found.length > 0) {
		console.error(`page-features: ${TABLE} is out of step with the engines:`)
		for (const problem of found) console.error(`  ${problem}`)
		process.exit(1)
	}
	const count = (runs: ReadonlyArray<string>) => rows.filter((row) => runs.includes(row.runs)).length
	const gaps = rows.filter((row) => row.covered.startsWith("gap:")).length
	console.log(
		`page-features: ${rows.length} callbacks, ${count(["hidden", "visible"])} checked in Bark as it runs, ` +
			`${count(["unit"])} by unit tests only, ${gaps} known gaps`,
	)
}
