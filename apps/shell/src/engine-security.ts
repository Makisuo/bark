/**
 * Does Bark's Chromium engine have every security fix Chrome stable has shipped? Chromium fixes security bugs
 * only in its newest builds, so a release ships an engine that has them all (`scripts/release.sh`), and an
 * hourly workflow opens an issue when it does not (`.github/workflows/engine-updates.yaml`). The checker that
 * reads the sources is `scripts/engine-security.ts`; this is what it decides, from what it read.
 *
 * Three public sources:
 *  - Google's version history: the builds Mac stable is serving now (releases without an end time). Stable is
 *    the newest build served to at least `WIDE` of Macs; below that are early rollouts and holdbacks.
 *  - The Chrome Releases feed: each "Stable Channel Update for Desktop" post lists its security fixes as
 *    "[reward][bug] Severity CVE-…: what".
 *  - Chromium's commit messages: their Bug: lines, the main revision a fix landed at (Cr-Commit-Position, or
 *    Cr-Original-Commit-Position on a merge) and where a branch left main (Cr-Branched-From).
 *
 * A post's fix is in the engine when the post's build is on the engine's branch and not newer than it, when a
 * commit in the engine's tag names the bug, when the fix landed on main before the engine's branch left main,
 * or when one of Bark's Chromium patches (`chromium/patches`) carries it: the patch's header, above its diff,
 * keeps Chromium's Bug: line. It compares fixes, not version numbers, which let a fix through: an engine on a
 * newer Beta takes stable's critical fix (CVE-2026-134401) as old.
 */
import { createHash } from "node:crypto"
import { Option, Schema } from "effect"

/** A Chromium version, `158.0.8127.108`, as its four numbers. */
export type Version = ReadonlyArray<number>

export const parseVersion = (text: string): Version => text.split(".").map(Number)
export const showVersion = (version: Version | undefined) => (version ? version.join(".") : "-")
const compare = (a: Version, b: Version) => {
	for (let i = 0; i < Math.max(a.length, b.length); i++) {
		const d = (a[i] ?? 0) - (b[i] ?? 0)
		if (d !== 0) return d
	}
	return 0
}
const newest = (versions: ReadonlyArray<Version>) =>
	versions.reduce<Version | undefined>((a, b) => (a === undefined || compare(b, a) > 0 ? b : a), undefined)
/** A version's branch: its first three numbers (`158.0.8127`). */
const branchOf = (version: Version) => version.slice(0, 3)
const sameBranch = (a: Version, b: Version) => compare(branchOf(a), branchOf(b)) === 0

/** Posts older than this before the engine's own tag are not read: their fixes were on main long before it. */
const WINDOW_MS = 21 * 24 * 3600 * 1000
/** Stable is the newest build served to at least this share of Macs. */
const WIDE = 0.1
export const ISSUE_TITLE = "Chromium engine update available"
const SEVERITIES = ["Critical", "High", "Medium", "Low"] as const
type Severity = (typeof SEVERITIES)[number]

type FixStatus = "in the engine" | "missing" | "not verifiable"

export interface Post {
	readonly title: string
	readonly published: Date
	readonly url: string
	readonly versions: ReadonlyArray<Version>
	readonly fixes: ReadonlyArray<Fix>
}

export interface Fix {
	readonly bug: string
	readonly severity: Severity
	readonly cve: string
	readonly what: string
	readonly inTheWild: boolean
	readonly post: Pick<Post, "title" | "published" | "url" | "versions">
}

interface AssessedFix extends Fix {
	readonly status: FixStatus
	/** The build of the engine's branch that has a missing fix, when one does. */
	readonly fixedIn: Version | undefined
	readonly why: string
}

export interface Commit {
	readonly sha: string
	readonly date: Date
	readonly bugs: ReadonlySet<string>
	readonly mainPosition: number | undefined
	readonly branchedFrom: number | undefined
	/** The commit on main it is a cherry-pick of. */
	readonly pickedFrom: string | undefined
	/** The commits its message says it reverts. */
	readonly reverts: ReadonlyArray<string>
	/** It takes a change out, and is no reland, which may be the revert of a revert. */
	readonly isRevert: boolean
	/** The main revisions of what a revert takes out, as its message quotes them. */
	readonly undoes: ReadonlyArray<number>
}

const postVersion = (post: Pick<Post, "versions">) => newest(post.versions) ?? []

// BOUNDARY: the feed and version history as Google serves them; only what the check reads is decoded.
const Text = Schema.Struct({ $t: Schema.String })
const FeedJson = Schema.Struct({
	feed: Schema.Struct({
		entry: Schema.optional(
			Schema.Array(
				Schema.Struct({
					title: Text,
					published: Text,
					content: Schema.optional(Text),
					link: Schema.optional(
						Schema.Array(
							Schema.Struct({
								rel: Schema.optional(Schema.String),
								href: Schema.optional(Schema.String),
							}),
						),
					),
				}),
			),
		),
	}),
})
const ReleasesJson = Schema.Struct({
	releases: Schema.optional(
		Schema.Array(
			Schema.Struct({
				version: Schema.String,
				fraction: Schema.optional(Schema.Finite),
				serving: Schema.optional(Schema.Struct({ endTime: Schema.optional(Schema.String) })),
			}),
		),
	),
})
const decodeFeed = Schema.decodeUnknownOption(FeedJson)
const decodeReleases = Schema.decodeUnknownOption(ReleasesJson)

const entities = new Map([
	["amp", "&"],
	["lt", "<"],
	["gt", ">"],
	["quot", '"'],
	["apos", "'"],
	["nbsp", " "],
	["ndash", "–"],
	["mdash", "—"],
	["hellip", "…"],
	["lsquo", "‘"],
	["rsquo", "’"],
	["ldquo", "“"],
	["rdquo", "”"],
])
/** The character a numeric reference names, or the reference as written when it names none. */
const codePoint = (whole: string, code: number) =>
	Number.isInteger(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole
/** A post's HTML as lines of text. */
const textOf = (markup: string) =>
	markup
		.replace(/<br\s*\/?>|<\/(p|div|li|tr)>/gi, "\n")
		.replace(/<[^>]+>/g, "")
		.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (whole, name: string) =>
			name.startsWith("#x") || name.startsWith("#X")
				? codePoint(whole, parseInt(name.slice(2), 16))
				: name.startsWith("#")
					? codePoint(whole, Number(name.slice(1)))
					: (entities.get(name.toLowerCase()) ?? whole),
		)
		.replaceAll(" ", " ")
		.split("\n")
		.map((line) => line.replace(/[ \t]+/g, " ").trim())
		.join("\n")

/** Desktop stable posts with their versions and security fixes (not Extended Stable, ChromeOS, Beta or Dev). */
export const parseFeed = (json: unknown): ReadonlyArray<Post> => {
	const feed = decodeFeed(json)
	if (Option.isNone(feed)) throw new Unreadable("Could not read the Chrome Releases feed: unexpected shape")
	const posts: Post[] = []
	for (const entry of feed.value.feed.entry ?? []) {
		const title = entry.title.$t
		if (!/\bStable\b.*\bDesktop\b/.test(title) || title.includes("Extended")) continue
		const text = textOf(entry.content?.$t ?? "")
		const head = text.split("Security Fixes")[0] ?? ""
		const versions: Version[] = []
		for (const [, full = "", more = ""] of head.matchAll(/\b(\d{2,4}\.\d+\.\d+\.\d+)((?:\/\.\d+)*)/g)) {
			versions.push(parseVersion(full))
			for (const [patch] of more.matchAll(/\d+/g))
				versions.push([...branchOf(parseVersion(full)), Number(patch)])
		}
		if (versions.length === 0) continue
		const post = {
			title,
			published: new Date(entry.published.$t),
			url: entry.link?.find((link) => link.rel === "alternate")?.href ?? "",
			versions: [...new Map(versions.map((each) => [showVersion(each), each])).values()],
		}
		const wild = new Set(
			[...text.matchAll(/exploit for (CVE-\d{4}-\d+)[^\n.]*in the wild/g)].map((m) => m[1]),
		)
		const fixes: Fix[] = []
		for (const [, bug = "", severity = "", cve = "", what = ""] of text.matchAll(
			/\[[^\]\n]*\]\s*\[(\d+)\]\s*(Critical|High|Medium|Low)\s+(CVE-\d{4}-\d+)\s*:\s*(.+)/g,
		)) {
			fixes.push({
				bug,
				// SAFETY: the pattern's alternation is exactly SEVERITIES.
				severity: severity as Severity,
				cve,
				what: (what.split(/\s+Reported by\b/)[0] ?? "").trim().replace(/\.$/, ""),
				inTheWild: wild.has(cve),
				post,
			})
		}
		posts.push({ ...post, fixes })
	}
	return posts
}

/** (version, share of Macs) for each build Mac stable serves now. */
export const parseServing = (json: unknown): ReadonlyArray<readonly [Version, number]> => {
	const releases = decodeReleases(json)
	if (Option.isNone(releases))
		throw new Unreadable("Could not read Chrome's version history: unexpected shape")
	const serving = (releases.value.releases ?? [])
		.filter((release) => release.serving?.endTime === undefined)
		.map((release) => [parseVersion(release.version), release.fraction ?? 0] as const)
	if (serving.length === 0)
		throw new Unreadable("Could not read Chrome's version history: no build is serving Mac stable")
	return serving
}

/** The tags of `of`'s branch in `git ls-remote --tags` output. */
export const parseTags = (text: string, of: Version): ReadonlyArray<Version> =>
	[...new Set([...text.matchAll(/refs\/tags\/(\d+\.\d+\.\d+\.\d+)$/gm)].map((m) => m[1] ?? ""))]
		.map(parseVersion)
		.filter((tag) => sameBranch(tag, of))
		.toSorted(compare)

/** What `pattern` captures on the lines of `body`, and how deep (`>`) each is quoted. */
const quotedLines = (body: string, pattern: string) =>
	[...body.matchAll(new RegExp(`^([> \\t]*)${pattern}`, "gm"))].map(([, quotes = "", value = ""]) => ({
		depth: quotes.replace(/[^>]/g, "").length,
		value,
	}))

/**
 * Those quoted least: a message quotes the message of the change it picks, relands or reverts below or above
 * its own words, and its own say what it is.
 */
const leastQuoted = (lines: ReturnType<typeof quotedLines>) => {
	const least = Math.min(...lines.map((each) => each.depth))
	return lines.filter((each) => each.depth === least).map((each) => each.value)
}

/** `[M159] Merge to M159: ` before a subject. */
const TAG = /^(?:\[[^\]]*\]|Merge[^:\n]*:)\s*/i
const untagged = (subject: string): string => {
	const rest = subject.replace(TAG, "")
	return rest === subject ? subject : untagged(rest)
}
/** How many times over a subject reverts: `Revert "Revert "Fix it""` and `Revert^2 "Fix it"` do so twice. */
const revertsOver = (subject: string): number => {
	const [all, times = "1"] = /^Revert(?:\^(\d+))?\s+"/i.exec(untagged(subject)) ?? []
	return all === undefined ? 0 : Number(times) + revertsOver(untagged(subject).slice(all.length))
}

/** `git log --format=%H%x00%cI%x00%B%x1e` records, newest first. */
export const parseLog = (text: string): ReadonlyArray<Commit> =>
	text
		.split("\x1e")
		.map((record) => record.replace(/^\n+|\n+$/g, ""))
		.filter((record) => record !== "")
		.map((record) => {
			const [sha = "", date = "", ...rest] = record.split("\0")
			const body = rest.join("\0")
			const bugs = new Set<string>()
			for (const [, line = ""] of body.matchAll(/^[>\s]*(?:Bug|Fixed):\s*(.*)$/gim))
				for (const token of line.split(/[,\s]+/)) {
					const bug = /^(?:.*[/:])?(\d+)$/.exec(token)?.[1]
					if (bug !== undefined) bugs.add(bug)
				}
			const positions = quotedLines(
				body,
				String.raw`Cr-(?:Original-)?Commit-Position: refs/heads/main@\{#(\d+)\}`,
			)
			const says = quotedLines(body, "This reverts commit ([0-9a-f]{40})")
			const reverts = leastQuoted(says)
			const pickedFrom = /^\(cherry picked from commit ([0-9a-f]{40})\)$/m.exec(body)?.[1]
			const subject = body.trimStart()
			const times = revertsOver(subject)
			const isRevert =
				times > 0 ? times % 2 === 1 : reverts.length > 0 && !/^Reland\b/i.test(untagged(subject))
			// A revert's own revision is quoted no deeper than its words that it reverts, or, without them, than the
			// least in a pick from main. What is quoted deeper is that of what it takes out.
			const own =
				says.length > 0
					? Math.min(...says.map((each) => each.depth))
					: pickedFrom === undefined
						? 0
						: Math.min(...positions.map((each) => each.depth))
			const main = leastQuoted(isRevert ? positions.filter((each) => each.depth <= own) : positions)[0]
			const branched = [...body.matchAll(/Cr-Branched-From: \w+-refs\/heads\/main@\{#(\d+)\}/g)].at(
				-1,
			)?.[1]
			return {
				sha,
				date: new Date(date),
				bugs,
				pickedFrom,
				reverts,
				isRevert,
				undoes: isRevert ? leastQuoted(positions.filter((each) => each.depth > own)).map(Number) : [],
				mainPosition: main === undefined ? undefined : Number(main),
				branchedFrom: branched === undefined ? undefined : Number(branched),
			}
		})

/**
 * Canonical SHA-256 over the patch series files and every listed patch, in order. Matches
 * `scripts/package-cef.sh` and `scripts/check-cef-versions.sh`.
 */
export const patchesSha256 = (
	files: ReadonlyArray<{ readonly name: string; readonly text: string }>,
): string => {
	const hash = createHash("sha256")
	for (const { name, text } of files) hash.update(`--- ${name}\n${text}\n`)
	return hash.digest("hex")
}

/**
 * Bug number -> the patch whose header (the lines above its diff) names it on a Bug: line. A patch carrying
 * Chromium's own fix keeps the commit's Bug: line there, and counts as the fix in the engine.
 */
export const patchedBugs = (patches: ReadonlyArray<{ readonly name: string; readonly text: string }>) => {
	const carried = new Map<string, string>()
	for (const { name, text } of patches)
		for (const line of text.split("\n")) {
			if (/^(diff --git |--- |\+\+\+ |@@ )/.test(line)) break
			const bugs = /^Bug:\s*(.+)$/.exec(line)?.[1]
			if (bugs !== undefined)
				for (const [bug] of bugs.matchAll(/\d+/g)) if (!carried.has(bug)) carried.set(bug, name)
		}
	return carried
}

/**
 * The bugs carried by patches actually compiled into the pinned CEF build: working-tree patches count only
 * when `manifestSha` (from `chromium/cef-build.json`) matches `treeSha` (from `patchesSha256`).
 */
export const builtPatchedBugs = (
	patches: ReadonlyArray<{ readonly name: string; readonly text: string }>,
	manifestSha: string | undefined,
	treeSha: string,
): { readonly bugs: ReadonlyMap<string, string>; readonly stale: boolean } => {
	if (manifestSha === undefined || manifestSha !== treeSha) return { bugs: new Map(), stale: true }
	return { bugs: patchedBugs(patches), stale: false }
}

/** A source could not be read. */
export class Unreadable extends Error {}

/** What the check reads, already parsed. `log` may fetch, so it is asked only for the tags it needs. */
export interface Sources {
	readonly serving: () => ReadonlyArray<readonly [Version, number]>
	readonly posts: () => ReadonlyArray<Post>
	readonly branchTags: (of: Version) => ReadonlyArray<Version>
	readonly log: (of: Version) => ReadonlyArray<Commit>
}

export interface Report {
	readonly engine: Version
	readonly stable: Version
	readonly fixes: ReadonlyArray<AssessedFix>
	/** The build to move to, when one has every fix. */
	readonly target: Version | undefined
	readonly newestOnBranch: Version | undefined
	/** A newer build on an early rollout to a few Macs, and its share. */
	readonly early: readonly [Version, number] | undefined
}

const openFixes = (report: Report) => report.fixes.filter((fix) => fix.status !== "in the engine")
/** Whether the engine lacks a fix or is older than stable: what the Engine updates issue is opened for. */
export const isBehind = (report: Report) =>
	compare(report.stable, report.engine) > 0 || openFixes(report).length > 0

const SERIOUS: ReadonlySet<Severity> = new Set(["Critical", "High"])
/**
 * The fixes that stop a release: a Critical or High fix the engine lacks, or that cannot be verified. An
 * engine older than stable that lacks none, a newer milestone still rolling out, or a Medium or Low fix
 * open the issue but let a release go, so that shipping on an old engine (`allow_old_engine`) stays rare.
 */
const blockingFixes = (report: Report) => openFixes(report).filter((fix) => SERIOUS.has(fix.severity))
export const blocksRelease = (report: Report) => blockingFixes(report).length > 0

/**
 * The main revisions of `revisions` (a fix's, from a stable build's log) that a build of the engine's branch
 * lacks: each must have landed before the branch left main (`branchPoint`) or been merged into it
 * (`commits`, that build's log, by the main revision its message quotes). A merge names the bugs of the change
 * on main, not always the security bug the post lists, so a clean cherry-pick of the revision counts whatever
 * bug it names. None of them counts once the branch reverted it, nor does the revert, which names the bug too.
 * A merge naming the bug whose message quotes no main revision stands for one revision it cannot be matched to.
 */
const lacking = (
	revisions: ReadonlyArray<number>,
	commits: ReadonlyArray<Commit>,
	branchPoint: number | undefined,
	bug: string,
) => {
	const { merged, picks, undone, untold } = standingFor(commits, bug, revisions)
	const quoted = new Set(
		[...merged, ...picks].flatMap((commit) =>
			commit.mainPosition === undefined ? [] : [commit.mainPosition],
		),
	)
	const unquoted = merged.filter((commit) => commit.mainPosition === undefined).length
	const before = (revision: number) =>
		branchPoint !== undefined && revision <= branchPoint && !undone.has(revision) && !untold
	return revisions.filter((revision) => !before(revision) && !quoted.has(revision)).slice(unquoted)
}

/**
 * What of a build's log (`commits`) no later commit took out: the merges naming `bug`, the picks of any bug,
 * the main revisions the branch's own reverts took out, and whether one naming the bug does not tell which it
 * took out (`untold`): a revert whose own revision is among the fix's (`revisions`) is the fix.
 */
const standingFor = (commits: ReadonlyArray<Commit>, bug: string, revisions: ReadonlyArray<number>) => {
	// A revert made on the branch names the pick; one picked from main names the commit the pick was made of.
	const among = (shas: ReadonlySet<string>, { sha, pickedFrom }: Commit) =>
		shas.has(sha) || (pickedFrom !== undefined && shas.has(pickedFrom))
	// Newest first, so a revert that was itself reverted is known before it is read.
	const reverted = new Set<string>()
	for (const commit of commits)
		if (!among(reverted, commit)) for (const sha of commit.reverts) reverted.add(sha)
	const standing = commits.filter((commit) => !among(reverted, commit))
	// A revert may be a fix itself, so one naming the bug counts, but not when it took a merge of the fix out. One
	// that does not say what it took out is held to have taken out every merge of the bug.
	const landings = new Set(
		commits
			.filter((commit) => !commit.isRevert && commit.bugs.has(bug))
			.flatMap(({ sha, pickedFrom }) => (pickedFrom === undefined ? [sha] : [sha, pickedFrom])),
	)
	const unsaid = standing.some(
		(commit) => commit.isRevert && commit.reverts.length === 0 && commit.bugs.has(bug),
	)
	// Main's own reverts from before the branch are in the log too, and their relands with them.
	// A revert that leaves out the revision of what it took out still names the commit, whose revision the log
	// gives when it reaches back that far.
	const logged = new Map(commits.map((commit) => [commit.sha, commit]))
	const revisionOf = (sha: string) => {
		const commit = logged.get(sha)
		return commit?.branchedFrom !== undefined || commit?.mainPosition === undefined
			? []
			: [commit.mainPosition]
	}
	const undone = new Set(
		standing.flatMap((commit) =>
			commit.branchedFrom === undefined
				? []
				: [...commit.undoes, ...(commit.isRevert ? commit.reverts.flatMap(revisionOf) : [])],
		),
	)
	const untold = standing.some(
		(commit) =>
			commit.isRevert &&
			commit.branchedFrom !== undefined &&
			commit.bugs.has(bug) &&
			commit.undoes.length === 0 &&
			!commit.reverts.some((sha) => logged.has(sha) || landings.has(sha)) &&
			!(commit.mainPosition !== undefined && revisions.includes(commit.mainPosition)),
	)
	return {
		merged: standing.filter(
			(commit) =>
				commit.bugs.has(bug) &&
				!unsaid &&
				!(commit.isRevert && commit.mainPosition === undefined) &&
				!(commit.isRevert && commit.reverts.some((sha) => landings.has(sha))),
		),
		picks: standing.filter(
			(commit) =>
				commit.pickedFrom !== undefined && !commit.isRevert && !(unsaid && commit.bugs.has(bug)),
		),
		undone,
		untold,
	}
}

const landedWhy = (revisions: ReadonlyArray<number>, branchPoint: number | undefined, engine: string) => {
	const before = revisions.filter((revision) => branchPoint !== undefined && revision <= branchPoint)
	const shown = revisions.map((revision) => `#${revision}`).join(", ")
	if (before.length === revisions.length)
		return `landed on main at ${shown}, before the branch (#${branchPoint ?? ""})`
	return before.length === 0
		? `merged into ${engine}'s branch`
		: `main commits ${shown} landed before the branch (#${branchPoint ?? ""}) or were merged into it`
}

export const assess = (
	sources: Sources,
	engine: Version,
	patched: ReadonlyMap<string, string> = new Map(),
): Report => {
	const serving = sources.serving()
	const stable =
		newest(serving.filter(([, share]) => share >= WIDE).map(([v]) => v)) ??
		newest(serving.map(([v]) => v)) ??
		[]
	const early = serving
		.filter(([v]) => compare(v, stable) > 0)
		.reduce<readonly [Version, number] | undefined>(
			(a, b) => (a === undefined || compare(b[0], a[0]) > 0 ? b : a),
			undefined,
		)
	const newestOnBranch = newest(sources.branchTags(engine).filter((tag) => compare(tag, engine) > 0))
	const memo = new Map<string, ReadonlyArray<Commit>>()
	const log = (of: Version) => {
		const key = showVersion(of)
		const known = memo.get(key)
		if (known) return known
		const read = sources.log(of)
		memo.set(key, read)
		return read
	}
	const fixes: AssessedFix[] = []
	for (const post of sources.posts()) {
		const version = postVersion(post)
		if (sameBranch(version, engine)) {
			// The engine's own branch: a build has every fix of the builds before it.
			for (const fix of post.fixes)
				fixes.push(
					compare(engine, version) >= 0
						? {
								...fix,
								status: "in the engine",
								fixedIn: undefined,
								why: `${showVersion(engine)} is on ${showVersion(version)}'s branch`,
							}
						: { ...fix, status: "missing", fixedIn: version, why: "" },
				)
			continue
		}
		const engineCommits = log(engine)
		const engineDate = engineCommits[0]?.date ?? new Date(0)
		const branchPoint = engineCommits.find((commit) => commit.branchedFrom !== undefined)?.branchedFrom
		if (post.published.getTime() < engineDate.getTime() - WINDOW_MS) continue
		for (const fix of post.fixes) {
			const named = log(version).filter((commit) => commit.bugs.has(fix.bug))
			// The commits that landed on main: their main revisions say whether the engine's branch had left by
			// then. A fix can take several, or be reverted and landed again, and needs every one. Branch-only
			// commits (a dependency roll merged into old branches) and fixes in other repositories (V8, Skia,
			// ANGLE: no chromium/src commit names them) say nothing.
			const revisions = [
				...new Set(
					named.flatMap((commit) =>
						commit.mainPosition === undefined ? [] : [commit.mainPosition],
					),
				),
			].toSorted((a, b) => a - b)
			if (revisions.length > 0) {
				const lacks = lacking(revisions, engineCommits, branchPoint, fix.bug)
				if (lacks.length === 0)
					fixes.push({
						...fix,
						status: "in the engine",
						fixedIn: undefined,
						why: landedWhy(revisions, branchPoint, showVersion(engine)),
					})
				else
					fixes.push({
						...fix,
						status: "missing",
						why: "",
						fixedIn:
							newestOnBranch &&
							lacking(revisions, log(newestOnBranch), branchPoint, fix.bug).length === 0
								? newestOnBranch
								: undefined,
					})
			} else if (standingFor(engineCommits, fix.bug, []).merged.some((commit) => !commit.isRevert)) {
				fixes.push({
					...fix,
					status: "in the engine",
					fixedIn: undefined,
					why: `merged into ${showVersion(engine)}'s branch`,
				})
			} else {
				const where = `${named.length > 0 ? "only in a branch-only commit of Chrome " : "no chromium/src commit of Chrome "}${showVersion(version)}'s branch names it`
				fixes.push(
					engineDate > post.published
						? // Chromium merges such fixes into every branch it ships, and the engine was tagged after the post.
							{
								...fix,
								status: "in the engine",
								fixedIn: undefined,
								why: `${where}; ${showVersion(engine)} was tagged after the post`,
							}
						: {
								...fix,
								status: "not verifiable",
								fixedIn: undefined,
								why: `${where} (V8, Skia, ANGLE, ICU… or before that branch)`,
							},
				)
			}
		}
	}
	const assessed = fixes.map((fix): AssessedFix => {
		const patch = patched.get(fix.bug)
		if (fix.status === "in the engine" || patch === undefined) return fix
		return { ...fix, status: "in the engine", fixedIn: undefined, why: `Bark's patch ${patch}` }
	})
	let target: Version | undefined
	if (compare(stable, engine) > 0) target = stable
	else if (newestOnBranch && assessed.some((fix) => fix.status !== "in the engine")) {
		const unverified = assessed
			.filter((fix) => fix.status === "not verifiable")
			.map((fix) => fix.post.published)
		const lastUnverified = unverified.reduce((a, b) => Math.max(a, b.getTime()), 0)
		// The newest build's log is read only when a fix the engine may lack cannot be checked against it.
		if (
			assessed.every((fix) => fix.status !== "missing" || fix.fixedIn !== undefined) &&
			(unverified.length === 0 || (log(newestOnBranch)[0]?.date.getTime() ?? 0) > lastUnverified)
		)
			target = newestOnBranch
	}
	return {
		engine,
		stable,
		fixes: assessed,
		target,
		newestOnBranch,
		early,
	}
}

const servingText = (report: Report) =>
	showVersion(report.stable) +
	(report.early
		? ` (${showVersion(report.early[0])} to ${Number((report.early[1] * 100).toPrecision(6))} % of Macs, an early rollout)`
		: "")

const worst = (fixes: ReadonlyArray<Fix>) =>
	SEVERITIES.find((severity) => fixes.some((fix) => fix.severity === severity)) ?? ""

export const summary = (report: Report) => {
	const lines = [
		`Engine: Chromium ${showVersion(report.engine)}`,
		`Chrome stable for Mac (serving): ${servingText(report)}`,
	]
	if (report.fixes.length > 0) lines.push("Security fixes in Chrome stable posts:")
	for (const fix of report.fixes)
		lines.push(
			`  ${fix.status.padEnd(15)} ${fix.severity.padEnd(8)} ${fix.cve} ${fix.what}` +
				`${fix.inTheWild ? ", exploited in the wild" : ""}; Chrome ${showVersion(postVersion(fix.post))}` +
				`${fix.fixedIn ? ` (in ${showVersion(fix.fixedIn)})` : ""}${fix.why ? `; ${fix.why}` : ""}`,
		)
	if (isBehind(report) && !blocksRelease(report))
		lines.push("Releases go on: the engine lacks no Critical or High fix.")
	if (!isBehind(report)) lines.push("The engine is up to date.")
	else if (report.target) lines.push(`The engine is behind: build Chromium ${showVersion(report.target)}.`)
	else
		lines.push(
			`The engine is behind, and no build of its branch has the fix yet: watch for a newer ` +
				`${showVersion(branchOf(report.engine))} tag, or move to Chrome stable ${showVersion(report.stable)}.`,
		)
	return lines.join("\n")
}

/** What the issue says, as a short hash: it changes when the build to move to, stable or an open fix does. */
const issueKey = (report: Report) =>
	createHash("sha256")
		.update(
			`${showVersion(report.target)}|${showVersion(report.stable)}|${openFixes(report)
				.map((fix) => `${fix.cve}=${fix.status}`)
				.toSorted()
				.join(",")}`,
		)
		.digest("hex")
		.slice(0, 16)

/** GitHub refuses an issue or comment body longer than this. */
export const BODY_LIMIT = 65_536
/** The rows the table shows at most: Critical and High fixes, the worst first. */
const ROWS = 100
const RELEASES = "https://chromereleases.googleblog.com/search/label/Stable%20updates"
/** The open fixes' CVEs, kept in the issue so an update says which are new however short the table. */
const CVES = /<!-- engine-security-cves: ([^>]*) -->/

export const issueTitle = (report: Report) => {
	const fixes = openFixes(report)
	if (fixes.length === 0) return ISSUE_TITLE
	const cves =
		fixes
			.slice(0, 3)
			.map((fix) => fix.cve)
			.join(", ") + (fixes.length > 3 ? ` +${fixes.length - 3}` : "")
	return `${ISSUE_TITLE}: ${cves} (${worst(fixes)}${fixes.some((fix) => fix.inTheWild) ? ", exploited in the wild" : ""})`
}

const day = (date: Date) =>
	date.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" })

/** The issue's body, its table showing at most `rows` Critical and High fixes. */
const issueBodyRows = (report: Report, rows: number): string => {
	const fixes = openFixes(report)
	const serious = fixes
		.filter((fix) => SERIOUS.has(fix.severity))
		.toSorted((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity))
	const row = (fix: AssessedFix) =>
		`| ${fix.severity} | ${fix.cve}${fix.inTheWild ? " **(exploited in the wild)**" : ""} | ${fix.what} | ` +
		`[${showVersion(postVersion(fix.post))}, ${day(fix.post.published)}](${fix.post.url}) | ` +
		`${fix.fixedIn ? `\`${showVersion(fix.fixedIn)}\`` : fix.why || "no build of the branch yet"} |`
	const write = () => {
		const out = [
			`Bark's CEF is built on Chromium \`${showVersion(report.engine)}\` (\`chromium/cef-build.json\`). ` +
				`Chrome stable for macOS is serving ${servingText(report)}.`,
		]
		if (fixes.length > 0) {
			const counts = SEVERITIES.map(
				(severity) => [severity, fixes.filter((fix) => fix.severity === severity).length] as const,
			)
				.filter(([, count]) => count > 0)
				.map(([severity, count]) => `${count} ${severity}`)
				.join(", ")
			out.push(
				"",
				`**The engine lacks ${fixes.length} security fix${fixes.length > 1 ? "es" : ""} Chrome stable has shipped** (${counts})` +
					(blocksRelease(report)
						? ". A release stops on it until it has the Critical and High ones, unless it is made with the old-engine override, which is on until Bark's CEF is rebuilt."
						: ". None is Critical or High, so releases go on."),
			)
			if (serious.length > 0)
				out.push(
					"",
					"| Severity | CVE | What | Chrome post | In |",
					"|---|---|---|---|---|",
					...serious.slice(0, rows).map(row),
				)
			const unlisted = fixes.length - Math.min(rows, serious.length)
			if (unlisted > 0)
				out.push(
					"",
					`${unlisted} more ${serious.length > rows ? "" : "Medium and Low "}fix${unlisted > 1 ? "es are" : " is"} not listed here: ` +
						`\`bun apps/shell/scripts/engine-security.ts\` lists every one, and [Chrome Releases](${RELEASES}) has their posts.`,
				)
		}
		return out
	}
	const out = write()
	if (report.target) {
		const same = sameBranch(report.target, report.engine)
		out.push(
			"",
			`Move to Chromium **\`${showVersion(report.target)}\`**: ${
				same
					? "a newer build of the same Chrome version, so the checkout is reused and Bark's patches should still apply"
					: "a different Chrome version, so Bark's patches may need rebasing and the build compiles everything"
			}. On the Mac that builds CEF (docs/chromium-embedder.md, "Building CEF"):`,
			"",
			"1. Find the CEF commit on Chromium " +
				`\`${showVersion(report.target)}\` (CEF's branch \`${report.target[2] ?? ""}\`, or the Spotify CEF index), ` +
				"and the `cef` crate release for that CEF version.",
			"2. Set `cefBranch` and `cefCommit` in `chromium/cef-build.json`, the crate in " +
				"`apps/shell/native/chromium/Cargo.toml`, then run `scripts/build-cef.sh`.",
			"3. `scripts/package-cef.sh --upload` under a new `cef-<cef>-bark.<n>` tag, which records " +
				`\`"chromium": "${showVersion(report.target)}"\` in \`chromium/cef-build.json\`.`,
			"4. Run the Chromium smoke run and the Rune flows on the packed app, commit, and release.",
			"",
			"A single fix can instead ride on the current build: carry Chromium's commit as a patch in " +
				"`chromium/patches`, its header keeping the commit's `Bug:` line, and this check counts it.",
		)
	} else
		out.push(
			"",
			`No build of the engine's branch (\`${showVersion(branchOf(report.engine))}\`) has every fix yet. ` +
				`Watch for a newer tag, carry the fix as a patch, or move to Chrome stable \`${showVersion(report.stable)}\`.`,
		)
	out.push(
		"",
		"_Checked hourly by the Engine updates workflow (`bun apps/shell/scripts/engine-security.ts --issue`). This " +
			"issue is updated, with a comment, when a new fix or build appears. Close it once a release ships the new " +
			"engine._",
		"",
		`<!-- engine-security: ${issueKey(report)} -->`,
		`<!-- engine-security-cves: ${fixes.map((fix) => fix.cve).join(" ")} -->`,
	)
	const body = out.join("\n")
	// A table too long for GitHub gives up rows until it fits.
	if (body.length <= BODY_LIMIT || rows === 0) return body
	return issueBodyRows(report, Math.floor(rows / 2))
}

export const issueBody = (report: Report) => issueBodyRows(report, ROWS)

/** What to do with the open issue (`undefined` when there is none): create it, update it (edit and comment), or nothing. */
export const issueAction = (
	existingBody: string | undefined,
	report: Report,
): "create" | "update" | "none" => {
	if (!isBehind(report)) return "none"
	if (existingBody === undefined) return "create"
	return existingBody.includes(`<!-- engine-security: ${issueKey(report)} -->`) ? "none" : "update"
}

/** The comment an update adds: the CVEs the issue did not name yet, and the build to move to. */
export const issueNews = (existingBody: string, report: Report) => {
	const listed = CVES.exec(existingBody)?.[1]?.split(" ")
	const fresh = openFixes(report)
		.filter((fix) => !(listed ? listed.includes(fix.cve) : existingBody.includes(fix.cve)))
		.toSorted((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity))
	const named = fresh.slice(0, 20).map((fix) => `${fix.severity} ${fix.cve}`)
	const more = fresh.length - named.length
	return (
		(fresh.length > 0
			? `New security fix${fresh.length > 1 ? "es" : ""}: ${named.join(", ")}${more > 0 ? `, and ${more} more` : ""}. `
			: "") +
		(report.target
			? `Build Chromium \`${showVersion(report.target)}\`.`
			: "No build of the branch has every fix yet.") +
		" The steps above are updated."
	)
}
