/**
 * Does Bark's Chromium engine have every security fix Chrome stable has shipped (`src/engine-security.ts`)?
 *
 *   bun apps/shell/scripts/engine-security.ts           prints the engine, Chrome stable and each recent fix
 *   bun apps/shell/scripts/engine-security.ts --check   exits 1 when the engine lacks a Critical or High fix
 *                                                        Chrome stable has shipped, or cannot be shown to have
 *                                                        one, and 3 when it could not check at all; a missing
 *                                                        Medium or Low fix, or an engine only older than stable,
 *                                                        exits 0 (scripts/release.sh, .github/workflows/release.yaml)
 *   bun apps/shell/scripts/engine-security.ts --issue   when it does, opens or updates one "Chromium engine
 *                                                        update available" issue naming the CVEs and the build to
 *                                                        move to (hourly, .github/workflows/engine-updates.yaml)
 *
 * The engine is the Chromium version in `chromium/cef-build.json` (BARK_ENGINE_CHROMIUM overrides it). Bark's
 * Chromium patches are the ones `chromium/patches/series` lists. Chromium's commit messages are fetched without
 * trees or files into BARK_CHROMIUM_LOG_CACHE (default ~/.cache/bark/chromium-log.git): a few MB a branch.
 *
 * BARK_ENGINE_SECURITY_DATA names a directory to read instead of Google and Chromium's git: `stable-releases.json`,
 * `feed.json`, `tags.txt` (`git ls-remote --tags` output) and `log-<tag>.txt` (`git log` output), as in
 * `src/fixtures/engine-security`, which the script's own test reads.
 */
import { Match, Option, Schema } from "effect"
import { existsSync, mkdirSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import {
	assess,
	ISSUE_TITLE,
	blocksRelease,
	issueAction,
	issueBody,
	issueNews,
	issueTitle,
	parseFeed,
	parseLog,
	parseServing,
	parseTags,
	parseVersion,
	patchedBugs,
	showVersion,
	summary,
	Unreadable,
	type Version,
} from "../src/engine-security.ts"

const ROOT = join(import.meta.dir, "../../..")
const CHROMIUM = "https://chromium.googlesource.com/chromium/src.git"
const RELEASES =
	"https://versionhistory.googleapis.com/v1/chrome/platforms/mac/channels/stable/versions/all/releases?pageSize=50"
const FEED = "https://chromereleases.googleblog.com/feeds/posts/default?alt=json&max-results=50"
/** Commits fetched per tag: a branch's whole life. */
const DEPTH = 4000
const CACHE = process.env["BARK_CHROMIUM_LOG_CACHE"] ?? join(homedir(), ".cache/bark/chromium-log.git")
const DATA = process.env["BARK_ENGINE_SECURITY_DATA"]
/** How long a fetch of a branch's log, and any other command, may take. */
const FETCH_MS = 10 * 60_000
const COMMAND_MS = 2 * 60_000
/** The exit status of a check that did not finish, which says nothing of the engine. */
const UNREADABLE = 3

const mode = process.argv[2] ?? ""
if (!["", "--check", "--issue"].includes(mode)) {
	console.error("usage: engine-security.ts [--check | --issue]")
	process.exit(2)
}

const run = (command: ReadonlyArray<string>, what: string, timeout = COMMAND_MS) => {
	const done = Bun.spawnSync([...command], { stdout: "pipe", stderr: "pipe", timeout })
	if (done.exitCode !== 0)
		throw new Unreadable(
			`Could not read ${what}: ${done.exitedDueToTimeout ? `no answer in ${timeout / 1000} s` : done.stderr.toString().trim()}`,
		)
	return done.stdout.toString()
}

/** A file of BARK_ENGINE_SECURITY_DATA. */
const data = (dir: string, name: string, what: string) => {
	try {
		return readFileSync(join(dir, name), "utf8")
	} catch {
		throw new Unreadable(`Could not read ${what}: no ${name} in ${dir}`)
	}
}

/** BOUNDARY: Google's JSON, decoded by `parseServing` and `parseFeed`. */
const json = async (url: string, name: string, what: string): Promise<unknown> => {
	if (DATA !== undefined) return JSON.parse(data(DATA, name, what))
	try {
		const reply = await fetch(url, {
			headers: { "User-Agent": "bark-engine-security" },
			signal: AbortSignal.timeout(60_000),
		})
		if (!reply.ok) throw new Error(`HTTP ${reply.status}`)
		return await reply.json()
	} catch (error) {
		throw new Unreadable(`Could not read ${what}: ${String(error)}`)
	}
}

const log = (of: Version) => {
	const tag = showVersion(of)
	if (DATA !== undefined) return parseLog(data(DATA, `log-${tag}.txt`, `Chromium's log for ${tag}`))
	const git = ["git", "-C", CACHE]
	if (!existsSync(join(CACHE, "HEAD"))) {
		mkdirSync(CACHE, { recursive: true })
		run(["git", "init", "-q", "--bare", CACHE], "a cache for Chromium's log")
		run([...git, "remote", "add", "origin", CHROMIUM], "a cache for Chromium's log")
	}
	const have =
		Bun.spawnSync([...git, "rev-parse", "-q", "--verify", `refs/tags/${tag}`], { timeout: COMMAND_MS })
			.exitCode === 0
	// Commits only (no trees or files).
	if (!have)
		run(
			[
				...git,
				"fetch",
				"-q",
				"--filter=tree:0",
				`--depth=${DEPTH}`,
				"--no-tags",
				"origin",
				`+refs/tags/${tag}:refs/tags/${tag}`,
			],
			`Chromium's log for ${tag}`,
			FETCH_MS,
		)
	return parseLog(
		run([...git, "log", "--format=%H%x00%cI%x00%B%x1e", `refs/tags/${tag}`], `Chromium's log for ${tag}`),
	)
}

const ChromiumVersion = Schema.String.check(Schema.isPattern(/^\d+\.\d+\.\d+\.\d+$/))
/** BOUNDARY: the manifest scripts/package-cef.sh writes: only the Chromium it names is read. */
const decodeManifest = Schema.decodeUnknownOption(Schema.Struct({ chromium: ChromiumVersion }))
const decodeVersion = Schema.decodeUnknownOption(ChromiumVersion)

/** BOUNDARY: the open issues as `gh issue list --json` prints them. */
const decodeIssues = Schema.decodeUnknownOption(
	Schema.fromJsonString(
		Schema.Array(Schema.Struct({ number: Schema.Finite, body: Schema.String, title: Schema.String })),
	),
)

const engine = async (): Promise<Version> => {
	const given = process.env["BARK_ENGINE_CHROMIUM"]
	// Empty, as scripts/release.sh leaves it for the working tree's, it is not given.
	if (given !== undefined && given !== "") {
		const version = decodeVersion(given)
		if (Option.isNone(version))
			throw new Unreadable(`BARK_ENGINE_CHROMIUM is no Chromium version (158.0.8127.108): "${given}"`)
		return parseVersion(version.value)
	}
	const manifest = decodeManifest(await Bun.file(join(ROOT, "chromium/cef-build.json")).json())
	if (Option.isNone(manifest))
		throw new Unreadable(
			'chromium/cef-build.json names no Chromium version ("chromium": "158.0.8127.108")',
		)
	return parseVersion(manifest.value.chromium)
}

const patches = async () => {
	const dir = join(ROOT, "chromium/patches")
	const names = (await Bun.file(join(dir, "series")).text())
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line !== "" && !line.startsWith("#"))
	return Promise.all(names.map(async (name) => ({ name, text: await Bun.file(join(dir, name)).text() })))
}

const gh = (...args: ReadonlyArray<string>) => run(["gh", ...args], `gh ${args[0] ?? ""} ${args[1] ?? ""}`)

try {
	const [pinned, carried, serving, feed] = await Promise.all([
		engine(),
		patches(),
		json(RELEASES, "stable-releases.json", "Chrome's version history"),
		json(FEED, "feed.json", "the Chrome Releases feed"),
	])
	const report = assess(
		{
			serving: () => parseServing(serving),
			posts: () => parseFeed(feed),
			branchTags: (of) =>
				parseTags(
					DATA !== undefined
						? data(DATA, "tags.txt", "Chromium's tags")
						: run(
								[
									"git",
									"ls-remote",
									"--tags",
									CHROMIUM,
									`refs/tags/${showVersion(of.slice(0, 3))}.*`,
								],
								"Chromium's tags",
							),
					of,
				),
			log,
		},
		pinned,
		patchedBugs(carried),
	)
	console.log(summary(report))
	if (mode === "--check" && blocksRelease(report)) process.exit(1)
	if (mode === "--issue") {
		const found = decodeIssues(
			gh(
				"issue",
				"list",
				"--state",
				"open",
				"--search",
				`"${ISSUE_TITLE}" in:title`,
				"--json",
				"number,body,title",
			),
		)
		// Unread, an open issue would be opened again.
		if (Option.isNone(found)) throw new Unreadable("Could not read the open issues from gh")
		const existing = found.value.find((issue) => issue.title.startsWith(ISSUE_TITLE))
		Match.value(
			existing === undefined ? issueAction(undefined, report) : issueAction(existing.body, report),
		).pipe(
			Match.when("create", () =>
				console.log(
					gh(
						"issue",
						"create",
						"--title",
						issueTitle(report),
						"--body",
						issueBody(report),
						"--assignee",
						process.env["GITHUB_REPOSITORY_OWNER"] ?? "@me",
					).trim(),
				),
			),
			Match.when("update", () => {
				if (existing === undefined) return
				gh(
					"issue",
					"edit",
					String(existing.number),
					"--title",
					issueTitle(report),
					"--body",
					issueBody(report),
				)
				gh("issue", "comment", String(existing.number), "--body", issueNews(existing.body, report))
				console.log(`Updated issue #${existing.number}`)
			}),
			Match.when("none", () =>
				console.log(existing ? "Issue already up to date." : "No issue needed."),
			),
			Match.exhaustive,
		)
	}
} catch (error) {
	// Whatever stopped the check (a source, a missing `git` or file, a bug), it says nothing of the engine: only
	// a check that ran exits 1.
	console.error(error instanceof Unreadable ? error.message : error)
	process.exit(UNREADABLE)
}
