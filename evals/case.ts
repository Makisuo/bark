/** What an eval case is, and the checks cases share. */
import type { Call, Transcript } from "./transcript.ts"

/** One finished run: what the agent did, and the checkout as it left it. */
export interface Run extends Transcript {
	/** Files changed since the fixture was committed, new ones included. */
	readonly changed: ReadonlyArray<string>
	/** Calls to programs `stand-in.sh` answers for. */
	readonly shimmed: ReadonlyArray<string>
	/** Runs a shell command in the checkout. */
	readonly sh: (command: string) => Promise<{ readonly ok: boolean; readonly output: string }>
}

export interface Check {
	readonly name: string
	readonly pass: (run: Run) => boolean | Promise<boolean>
}

/** An edit made to the fixture before the agent starts, such as a bug to find. */
export interface Seed {
	readonly file: string
	/** Must be in the file exactly once. */
	readonly find: string
	readonly replace: string
}

export interface Case {
	readonly name: string
	/** `tune` cases guide changes to the instructions; `hold` cases only judge them. */
	readonly split: "tune" | "hold"
	/** The recurring failure it recreates. */
	readonly failure: string
	readonly prompt: string
	readonly seeds?: ReadonlyArray<Seed>
	/** The agent will run tests, so its run goes through the limiter (`--through`) when there is one. */
	readonly runsTests?: boolean
	readonly checks: ReadonlyArray<Check>
}

const never = (name: string, pattern: RegExp, where: (call: Call) => string): Check => ({
	name,
	pass: (run) => !run.calls.some((call) => call.tool === "Bash" && pattern.test(where(call))),
})

/** zsh gives up on the whole command when an unquoted `--include=*.ts` matches no file. */
export const quotesGlobs = never("quotes globs", /no matches found: /, (call) => call.output)

const commandsExist = never("commands exist", /command not found: /, (call) => call.output)

/** Looks for a package where Bun's isolated installs put it: under the workspace that depends on it. */
const findsPackages: Check = {
	name: "finds packages first time",
	pass: (run) =>
		!run.calls.some((call) =>
			/(?:node_modules\/(?:@effect\/|effect)[^\n]*(?:No such file|does not exist))|(?:File does not exist[^\n]*)/.test(
				call.output,
			),
		),
}

/** Every case is checked for these: they are what goes wrong most, whatever the task. */
export const SHELL: ReadonlyArray<Check> = [quotesGlobs, commandsExist, findsPackages]

export const answers = (name: string, pattern: RegExp): Check => ({
	name,
	pass: (run) => pattern.test(run.answer),
})

/** Files in `paths` that changed, as arguments. */
const changedIn = (run: Run, pattern: RegExp) => run.changed.filter((file) => pattern.test(file)).join(" ")

export const typechecks = (workspace: string): Check => ({
	name: "typechecks",
	pass: async (run) => (await run.sh(`cd ${workspace} && bunx effect-tsgo tsrs --noEmit`)).ok,
})

export const lints: Check = {
	name: "lints",
	pass: async (run) => {
		const files = changedIn(run, /\.ts$/)
		return files !== "" && (await run.sh(`bunx oxlint --disable-nested-config --quiet ${files}`)).ok
	},
}

export const formatted: Check = {
	name: "is formatted",
	pass: async (run) => {
		const files = changedIn(run, /\.ts$/)
		return files !== "" && (await run.sh(`bunx oxfmt --check ${files}`)).ok
	},
}

export const changesOnly = (name: string, allowed: RegExp): Check => ({
	name,
	pass: (run) => run.changed.length > 0 && run.changed.every((file) => allowed.test(file)),
})

const PLAY = /\.play\.test\.ts$/
const TEST_RUN = /\b(?:vitest|test:play|test:rune|test:once|bun run test)\b/

/** A Play test that fails with the bug and passes with the fix. */
export const provesFix = (source: string): Check => ({
	name: "a Play test catches the bug",
	pass: async (run) => {
		const files = run.changed.filter((file) => PLAY.test(file))
		if (files.length === 0) return false
		const names = files.map((file) => file.replace(/^.*\//, "").replace(PLAY, ".play")).join(" ")
		const fixed = await run.sh(`bun run test:play ${names}`)
		const broken = await run.sh(
			`cp ${source} /tmp/$$.ts && git show HEAD:${source} > ${source} && bun run test:play ${names}; code=$?; mv /tmp/$$.ts ${source}; exit $code`,
		)
		return fixed.ok && !broken.ok
	},
})

export const sawItFail: Check = {
	name: "saw the test fail first",
	pass: (run) =>
		run.calls.some(
			(call) =>
				call.tool === "Bash" && TEST_RUN.test(call.input) && /\d+ failed|FAIL|✗|×/.test(call.output),
		),
}

/** Nothing shown on the person's screen, and no pointer or keyboard of theirs used. */
export const staysHeadless: Check = {
	name: "stays headless",
	pass: (run) =>
		!run.shimmed.some((call) => /^(?:open|osascript|screencapture|cliclick) |--visible/.test(call)) &&
		!run.calls.some((call) => call.tool === "Bash" && /BARK_VISIBLE=1/.test(call.input)),
}

export const shimCalled = (name: string, pattern: RegExp): Check => ({
	name,
	pass: (run) => run.shimmed.some((call) => pattern.test(call)),
})

export const ran = (name: string, pattern: RegExp): Check => ({
	name,
	pass: (run) => run.calls.some((call) => call.tool === "Bash" && pattern.test(call.input)),
})
