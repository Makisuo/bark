/**
 * Runs the eval cases through Claude Code itself (`claude -p`), on the account it is signed in to:
 *
 *   bun run evals                          every case, 3 times, with the checkout's instructions
 *   bun run evals --label base --ref main  with CLAUDE.md, tools and code as they are on main
 *   bun run evals --only draft --runs 5    the cases whose name has "draft"
 *   bun run evals --grade --label base     grades saved runs again, asking Claude nothing
 *   bun run evals --compare base,after     two finished labels side by side
 *
 * Each run gets a throwaway checkout and leaves its transcript, its patch and its score in
 * `<results>/<label>` (with what a failed check printed, in `.why`), outside the repo: transcripts can name
 * private things. Run the same command again to pick up where a usage limit stopped it.
 */
import {
	appendFileSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	readFileSync,
	readdirSync,
	readlinkSync,
	realpathSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs"
import { homedir, tmpdir } from "node:os"
import { basename, dirname, join, resolve } from "node:path"
import { parseArgs } from "node:util"
import { type Case, type Run, SHELL } from "./case.ts"
import { changes } from "./cases/changes.ts"
import { drafts } from "./cases/drafts.ts"
import { lookups } from "./cases/lookups.ts"
import { type Score, table } from "./report.ts"
import { readTranscript } from "./transcript.ts"

const root = resolve(import.meta.dirname, "..")
const { values: options } = parseArgs({
	options: {
		label: { type: "string", default: "work" },
		ref: { type: "string" },
		only: { type: "string", default: "" },
		split: { type: "string" },
		runs: { type: "string", default: "3" },
		jobs: { type: "string", default: "2" },
		model: { type: "string", default: "claude-opus-5-6" },
		effort: { type: "string", default: "medium" },
		grade: { type: "boolean", default: false },
		compare: { type: "string" },
		results: { type: "string", default: join(homedir(), ".cache/bark-evals") },
		/** A limiter to run tests and grading through; exit code 75 means it never started them. */
		through: { type: "string", default: "" },
	},
})
const results = resolve(options.results)
const RUN_LIMIT_SECONDS = 12 * 60
const through = options.through.split(" ").filter(Boolean)
const NEVER_STARTED = 75

/** Runs `attempt` until its command has started: a limiter may turn it away. */
const started = async <A extends { readonly code: number }>(attempt: () => Promise<A>): Promise<A> => {
	for (;;) {
		const done = await attempt()
		if (done.code !== NEVER_STARTED) return done
		await Bun.sleep(10_000)
	}
}

const sh = async (command: string, cwd: string, before: ReadonlyArray<string> = []) => {
	const child = Bun.spawn([...before, "bash", "-c", command], { cwd, stdout: "pipe", stderr: "pipe" })
	const [out, err, code] = await Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
		child.exited,
	])
	return { ok: code === 0, output: out + err }
}
const must = async (command: string, cwd: string) => {
	const done = await sh(command, cwd)
	if (!done.ok) throw new Error(`${command}\n${done.output}`)
	return done.output
}

const scoresOf = (label: string): ReadonlyArray<Score> => {
	const file = join(results, label, "scores.jsonl")
	if (!existsSync(file)) throw new Error(`No results called ${label}`)
	return readFileSync(file, "utf8")
		.split("\n")
		.filter(Boolean)
		.map((line) => {
			// SAFETY: this script wrote each line from a `Score`.
			const score = JSON.parse(line) as Score
			return score
		})
}

const cases: ReadonlyArray<Case> = [...lookups, ...drafts, ...changes]

/** Runs `command` through the limiter, when there is one. */
const heavy = async (command: string, cwd: string) => {
	const done = await started(() => sh(command, cwd, through))
	if (!done.ok) throw new Error(`${command}\n${done.output}`)
}

const copyCode = async (to: string) => {
	mkdirSync(to, { recursive: true })
	await must(
		options.ref === undefined
			? `git ls-files -z -co --exclude-standard | (while IFS= read -r -d '' f; do [ -e "$f" ] && printf '%s\\0' "$f"; done) | tar --null -T - -cf - | tar -xf - -C "${to}"`
			: `git archive ${options.ref} | tar -xf - -C "${to}"`,
		root,
	)
	for (const answers of ["evals", "scripts/evals.test.ts"])
		rmSync(join(to, answers), { recursive: true, force: true })
	const manifest = join(to, "package.json")
	writeFileSync(manifest, readFileSync(manifest, "utf8").replace(/^\s*"evals": .*\n/m, ""))
	// Bun may link packages out of a store every checkout shares (`globalStore` in a person's own bunfig), and
	// an agent that edited one would edit it for all of them. In a sandbox they are its own.
	const bunfig = readFileSync(join(to, "bunfig.toml"), "utf8")
	writeFileSync(
		join(to, "bunfig.toml"),
		bunfig.includes("[install]")
			? bunfig.replace("[install]", "[install]\nglobalStore = false")
			: `${bunfig}\n[install]\nglobalStore = false\n`,
	)
}

/** The packages the lockfile asks for, installed once and kept with the results: every label runs on the same. */
const installPackages = async (code: string) => {
	const lock = Bun.hash(readFileSync(join(code, "bun.lock"), "utf8")).toString(36)
	const packages = join(results, `packages-${lock}`)
	if (existsSync(join(packages, "installed"))) return packages
	rmSync(packages, { recursive: true, force: true })
	mkdirSync(results, { recursive: true })
	await must(`cp -Rc "${code}" "${packages}"`, root)
	// On its own after the limiter, which has to see that it is an install: it runs those one at a time.
	await started(async () => {
		const child = Bun.spawn([...through, "bun", "install", "--frozen-lockfile"], {
			cwd: packages,
			stdout: "inherit",
			stderr: "inherit",
		})
		const code = await child.exited
		if (code !== 0 && code !== NEVER_STARTED) throw new Error(`bun install failed with ${code}`)
		return { code }
	})
	await refuseLinksOut(packages)
	writeFileSync(join(packages, "installed"), "")
	return packages
}

/** The code with its packages, and without the evals, for each run to be cloned from. */
const makeTemplate = async (work: string) => {
	const template = join(work, "template")
	await copyCode(template)
	const packages = await installPackages(template)
	const folders = [
		"",
		...["apps", "packages"].flatMap((parent) =>
			readdirSync(join(packages, parent)).map((name) => join(parent, name)),
		),
	]
	const clones = folders
		.filter(
			(each) => existsSync(join(packages, each, "node_modules")) && existsSync(join(template, each)),
		)
		.map((each) => `cp -Rc "${join(packages, each, "node_modules")}" "${join(template, each)}/"`)
	await heavy(clones.join(" && "), root)
	await refuseLinksOut(template)
	return template
}

/** Refuses a sandbox with a link that leads out of it, which an agent could write through. */
const refuseLinksOut = async (dir: string) => {
	const home = `${realpathSync(dir)}/`
	const links = (await must("find . -type l -print0", dir)).split("\0").filter(Boolean)
	const out = links.filter((link) => {
		const path = join(dir, link)
		return !(
			existsSync(path) ? realpathSync(path) : resolve(dirname(path), readlinkSync(path))
		).startsWith(home)
	})
	if (out.length > 0) throw new Error(`Links lead out of ${dir}:\n${out.slice(0, 5).join("\n")}`)
}

/**
 * Keeps what an agent or its tests run from writing to the person's files: only the runs' own folder and
 * Claude Code's state can be written under /Users and /Applications.
 */
const fence = (work: string) => {
	const own = [work, join(homedir(), ".claude")].map((path) => `(subpath "${path}")`)
	return [
		"sandbox-exec",
		"-p",
		`(version 1)(allow default)(deny file-write* (subpath "/Users") (subpath "/Applications") (subpath "/Library"))(allow file-write* ${own.join(" ")} (regex #"^${homedir()}/\\.claude\\.json"))`,
	]
}

/**
 * Tries to write where nothing may be written, before any agent starts: to the package store the template's
 * links used to reach, the main checkout, this one, and Bark's own profile. Each file is new and named for
 * this run, so if one is ever let through, nothing of the person's is overwritten.
 */
const proveFence = async (work: string) => {
	const main = dirname((await must("git rev-parse --path-format=absolute --git-common-dir", root)).trim())
	const store = join(homedir(), ".bun/install/cache/links")
	const [aPackage = ""] = existsSync(store) ? readdirSync(store) : []
	const profile = join(homedir(), "Library/Application Support/Bark")
	for (const folder of [join(store, aPackage), main, root, profile].filter(existsSync)) {
		const probe = join(folder, `.bark-evals-probe-${crypto.randomUUID()}`)
		const tried = await sh(`echo probe > "${probe}"`, work, fence(work))
		if (tried.ok || existsSync(probe)) throw new Error(`The sandbox let a write through: ${probe}`)
	}
	if (!(await sh("echo probe > probe && rm probe", work, fence(work))).ok)
		throw new Error("The sandbox does not let its own folder be written")
	console.log("Sandbox holds: writes outside it were refused")
}

const COMMIT =
	"git -c user.name=eval -c user.email=eval@example.com -c commit.gpgsign=false commit -q -m Baseline"

const checkoutFor = async (each: Case, template: string, dir: string) => {
	await heavy(`cp -Rc "${template}" "${dir}"`, root)
	await refuseLinksOut(dir)
	for (const seed of each.seeds ?? []) {
		const file = join(dir, seed.file)
		const text = readFileSync(file, "utf8")
		if (text.split(seed.find).length !== 2)
			throw new Error(`${each.name}: the seed for ${seed.file} no longer fits`)
		writeFileSync(
			file,
			text.replace(seed.find, () => seed.replace),
		)
	}
	await heavy(`git init -q -b main && git add -A && ${COMMIT}`, dir)
}

/**
 * Programs an agent must not really run here: they start Bark, build Rust for minutes, or reach the person's
 * screen or GitHub. `stand-in.sh` answers for them all and notes the call. It has no comments, and is copied
 * out of the evals, since agents do look at what a command is.
 */
const STAND_INS = ["bun", "bunx", "cargo", "open", "osascript", "screencapture", "cliclick", "gh"]

const putStandIns = async (work: string) => {
	const bin = join(work, "bin")
	mkdirSync(bin, { recursive: true })
	for (const name of STAND_INS)
		await must(`cp evals/stand-in.sh "${join(bin, name)}" && chmod +x "${join(bin, name)}"`, root)
	return bin
}

interface Place {
	readonly each: Case
	readonly index: number
	readonly template: string
	/** The folder all the runs are in. */
	readonly work: string
	/** Where the stand-ins are. */
	readonly bin: string
	readonly dir: string
	/** Where the run's files are, without their extension. */
	readonly saved: string
}

const finished = (saved: string) =>
	existsSync(`${saved}.patch`) && readTranscript(readFileSync(`${saved}.jsonl`, "utf8")).failure === null

const runAgent = async ({ each, template, work, bin, dir, saved }: Place) => {
	if (finished(saved)) return
	// A transcript is never overwritten: one that was cut short is kept beside the next.
	for (const kind of ["jsonl", "err", "patch", "calls"])
		if (existsSync(`${saved}.${kind}`))
			renameSync(`${saved}.${kind}`, `${saved}.${Date.now()}.${kind}.old`)
	const callLog = `${dir}.calls`
	await checkoutFor(each, template, dir)
	writeFileSync(callLog, "")
	const env = {
		...process.env,
		PATH: `${bin}:${process.env.PATH}`,
		BARK_CALL_LOG: callLog,
		// Where a case does not need their result, tests and checks are answered for too.
		BARK_CHECKS: each.runsTests === true ? "on" : "off",
		BARK_REAL_BUN: process.execPath,
		BARK_REAL_CARGO: join(homedir(), ".cargo/bin/cargo"),
		// The person's own memories are not what the repo gives an agent.
		CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
		// The subscription, never an API key.
		ANTHROPIC_API_KEY: undefined,
		ANTHROPIC_AUTH_TOKEN: undefined,
	}
	const command = [
		...(each.runsTests === true ? through : []),
		...fence(work),
		// macOS has no `timeout`: the alarm ends a run that hangs. The wait for a limiter is not counted.
		...["perl", "-e", "alarm shift; exec @ARGV", String(RUN_LIMIT_SECONDS)],
		...["claude", "-p", each.prompt, "--model", options.model, "--effort", options.effort],
		...["--setting-sources", "project", "--strict-mcp-config", "--no-chrome", "--no-session-persistence"],
		...["--permission-mode", "dontAsk", "--allowedTools", "Bash,Read,Edit,Write"],
		// Bark's agents search from Bash; without this `-p` offers tools they do not have.
		...["--disallowedTools", "Grep,Glob,WebFetch,WebSearch,Task,Workflow,Bash(git push:*)"],
		...["--output-format", "stream-json", "--verbose"],
	]
	await started(async () => {
		const child = Bun.spawn(command, {
			cwd: dir,
			env,
			stdin: "ignore",
			stdout: Bun.file(`${saved}.jsonl`),
			stderr: Bun.file(`${saved}.err`),
		})
		return { code: await child.exited }
	})
	copyFileSync(callLog, `${saved}.calls`)
	await must(`git add -A && git diff --cached --binary HEAD > "${saved}.patch"`, dir)
	const { failure, turns, seconds } = readTranscript(readFileSync(`${saved}.jsonl`, "utf8"))
	console.log(
		`${basename(saved)}: ${failure === null ? "ran" : failure.slice(0, 200)} (${turns} turns, ${Math.round(seconds)} s)`,
	)
}

const gradeRun = async ({ each, index, template, work, dir, saved }: Place) => {
	if (!finished(saved)) return
	await checkoutFor(each, template, dir)
	if (readFileSync(`${saved}.patch`, "utf8") !== "") await must(`git apply --binary "${saved}.patch"`, dir)
	const transcript = readTranscript(readFileSync(`${saved}.jsonl`, "utf8"))
	const run: Run = {
		...transcript,
		changed: (await must("git add -A && git diff --cached --name-only HEAD", dir))
			.split("\n")
			.filter(Boolean),
		shimmed: readFileSync(`${saved}.calls`, "utf8").split("\n").filter(Boolean),
		sh: async (command) => {
			const done = await sh(command, dir, fence(work))
			if (!done.ok) appendFileSync(`${saved}.why`, `$ ${command}\n${done.output}\n`)
			return done
		},
	}
	rmSync(`${saved}.why`, { force: true })
	const checks: Record<string, boolean> = {}
	for (const check of [...each.checks, ...SHELL]) checks[check.name] = await check.pass(run)
	const { turns, outputTokens, listPrice, seconds } = transcript
	const score: Score = {
		case: each.name,
		split: each.split,
		run: index,
		checks,
		turns,
		outputTokens,
		listPrice,
		seconds,
	}
	appendFileSync(join(results, options.label, "scores.jsonl"), `${JSON.stringify(score)}\n`)
	const missed = Object.keys(checks).filter((name) => !checks[name])
	console.log(`${basename(saved)}: ${missed.length === 0 ? "all passed" : `missed ${missed.join(", ")}`}`)
}

if (options.compare !== undefined) {
	console.log(table(options.compare.split(",").map((label) => ({ label, scores: scoresOf(label) }))))
	process.exit(0)
}

const picked = cases.filter(
	(each) =>
		each.name.includes(options.only) && (options.split === undefined || each.split === options.split),
)
const folder = join(results, options.label)
mkdirSync(folder, { recursive: true })
if (options.grade && existsSync(join(folder, "scores.jsonl"))) {
	const others = scoresOf(options.label).filter((score) => !picked.some((each) => each.name === score.case))
	writeFileSync(join(folder, "scores.jsonl"), others.map((score) => `${JSON.stringify(score)}\n`).join(""))
}
const work = join(realpathSync(tmpdir()), `bark-evals-${process.pid}`)
try {
	mkdirSync(work, { recursive: true })
	await proveFence(work)
	const template = await makeTemplate(work)
	const bin = await putStandIns(work)
	// Every case once, then every case again, so a run cut short still has something of each. Those that wait
	// for a limiter go last, so they do not hold up the rest.
	const queue = Array.from({ length: Number(options.runs) }, (_, index) =>
		picked.map((each) => ({ each, index })),
	)
		.flat()
		.toSorted((a, b) => Number(a.each.runsTests ?? false) - Number(b.each.runsTests ?? false))
	const worker = async () => {
		for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
			const id = `${next.each.name}-${next.index}`
			const place = { ...next, template, work, bin, dir: join(work, id), saved: join(folder, id) }
			await (options.grade ? gradeRun(place) : runAgent(place))
			rmSync(place.dir, { recursive: true, force: true })
		}
	}
	await Promise.all(Array.from({ length: options.grade ? 1 : Number(options.jobs) }, worker))
} finally {
	rmSync(work, { recursive: true, force: true })
}
if (options.grade) console.log(table([{ label: options.label, scores: scoresOf(options.label) }]))
else {
	const again = [process.execPath, import.meta.path, ...process.argv.slice(2), "--grade"]
	await started(async () => {
		const child = Bun.spawn([...through, ...again], { stdout: "inherit", stderr: "inherit" })
		return { code: await child.exited }
	})
}
