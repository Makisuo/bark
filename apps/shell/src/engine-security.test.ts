/**
 * The engine security check on Google's version history and the Chrome Releases feed as they stood on 24 Nov
 * 2026, and Chromium's real commit messages for the tags involved (`fixtures/engine-security`, from Cra's
 * tests, MIT). That day an engine on Beta 159.0.8154.13 lacked stable's critical CVE-2026-134401 (158.0.8127.88
 * and .89, 23 Nov), which a version comparison took as old; the fix reached the 159 branch in 159.0.8154.45.
 */
import { spawnSync } from "node:child_process"
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import {
	assess,
	BODY_LIMIT,
	blocksRelease,
	isBehind,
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
	type Report,
	type Sources,
	summary,
	Unreadable,
	type Version,
} from "./engine-security.ts"

const FIXTURES = join(import.meta.dirname, "fixtures/engine-security")
const read = (name: string) => readFileSync(join(FIXTURES, name), "utf8")

/** The fixture sources, with the feed or a tag's log replaced. */
const fixture = (
	options: {
		readonly feed?: ReadonlyArray<object>
		readonly logs?: Record<string, string>
		readonly noLogs?: boolean
	} = {},
): Sources => ({
	serving: () => parseServing(JSON.parse(read("stable-releases.json"))),
	posts: () => parseFeed(options.feed ? { feed: { entry: options.feed } } : JSON.parse(read("feed.json"))),
	branchTags: (of) => parseTags(read("tags.txt"), of),
	log: (of) => {
		const tag = showVersion(of)
		const given = options.logs?.[tag]
		if (given !== undefined) return parseLog(given)
		if (options.noLogs) throw new Unreadable(`read the log of ${tag}`)
		try {
			return parseLog(read(`log-${tag}.txt`))
		} catch {
			throw new Unreadable(`no log of ${tag} in the fixtures`)
		}
	},
})

const post = (
	published: string,
	version: string,
	fixes: ReadonlyArray<readonly [number, string, string, string]>,
	wild: ReadonlyArray<string> = [],
) => ({
	title: { $t: "Stable Channel Update for Desktop" },
	published: { $t: published },
	link: [{ rel: "alternate", href: `https://example.invalid/${version}` }],
	content: {
		$t:
			`<p>The Stable channel has been updated to ${version} for Windows and Mac.</p><b>Security Fixes and Rewards</b>` +
			fixes
				.map(
					([bug, sev, cve, what]) =>
						`<div>[N/A][${bug}] ${sev} ${cve}: ${what}. <i>Reported by someone</i></div>`,
				)
				.join("") +
			wild
				.map((cve) => `<p>Google is aware that an exploit for ${cve} exists in the wild.</p>`)
				.join(""),
	},
})
const commit = (sha: string, date: string, body: string) => `${sha}\0${date}\0${body}\n\x1e`

const v = parseVersion
const BETA: Version = v("159.0.8154.13")
const statuses = (sources: Sources, engine: Version, patched?: ReadonlyMap<string, string>) =>
	assess(sources, engine, patched).fixes.map((fix) => fix.status)

describe("CVE-2026-134401: the day a version comparison said the engine was up to date", () => {
	it("traces the fix to the tag of the engine's branch that has it", () => {
		const report = assess(fixture(), BETA)
		expect(
			report.fixes.map((fix) => [fix.cve, fix.severity, fix.status, showVersion(fix.fixedIn)]),
		).toEqual([["CVE-2026-134401", "Critical", "missing", "159.0.8154.45"]])
		expect(showVersion(report.target)).toBe("159.0.8154.45")
		expect(isBehind(report)).toBe(true)
		expect(summary(report)).toContain("The engine is behind: build Chromium 159.0.8154.45.")
	})

	it("counts the build with the fix as up to date", () => {
		const report = assess(fixture(), v("159.0.8154.45"))
		expect(isBehind(report)).toBe(false)
		expect(summary(report)).toContain("CVE-2026-134401")
	})

	it("takes stable as what most Macs are served, not the newest version listed", () => {
		const report = assess(fixture(), BETA)
		expect(showVersion(report.stable)).toBe("158.0.8127.89")
		expect(report.early && showVersion(report.early[0])).toBe("159.0.8154.13")
		expect(summary(report)).toContain("159.0.8154.13 to 0.5 % of Macs")
	})
})

describe("an engine on stable's branch", () => {
	it("misses the fixes of a newer build's post", () => {
		const report = assess(fixture(), v("158.0.8127.37"))
		expect(report.fixes.map((fix) => [fix.status, showVersion(fix.fixedIn)])).toEqual([
			["missing", "158.0.8127.89"],
		])
		expect(isBehind(report)).toBe(true)
	})

	it("has the fixes of an older build's post without reading git", () => {
		expect(statuses(fixture({ noLogs: true }), v("158.0.8127.108"))).toEqual(["in the engine"])
		expect(isBehind(assess(fixture({ noLogs: true }), v("158.0.8127.108")))).toBe(false)
	})
})

describe("an engine on another branch", () => {
	const BRANCHED = "Cr-Branched-From: 5abc82b75a12aba2070f008c93349d463e81dc10-refs/heads/main@{#1739869}"
	/** Bug 111 fixed in a 158 post, landed on main at `position`; the engine branched at main #1739869. */
	const landedAt = (position: number, logs: Record<string, string> = {}) =>
		fixture({
			feed: [
				post("2026-11-23T12:00:00-08:00", "158.0.8127.89", [
					[111, "High", "CVE-2026-1", "Use after free in Blink"],
				]),
			],
			logs: {
				"158.0.8127.89": commit(
					"a".repeat(40),
					"2026-11-21T19:00:00-08:00",
					`Fix it\n\n(cherry picked from commit ${"b".repeat(40)})\n\nBug: 111\n` +
						`Cr-Original-Commit-Position: refs/heads/main@{#${position}}\n` +
						"Cr-Commit-Position: refs/branch-heads/8127_36@{#20}\n",
				),
				...logs,
			},
		})

	it("has a fix that landed on main before the branch", () => {
		expect(statuses(landedAt(1739000), BETA)).toEqual(["in the engine"])
	})

	it("lacks a fix that landed on main after the branch, with no tag of its own branch to move to", () => {
		const report = assess(landedAt(1750000), BETA)
		expect(report.fixes.map((fix) => [fix.status, fix.fixedIn])).toEqual([["missing", undefined]])
		expect(isBehind(report)).toBe(true)
		expect(summary(report)).toContain("no build of its branch has the fix yet")
	})

	it("has a fix merged into its branch", () => {
		const sources = landedAt(1750000, {
			"159.0.8154.13": commit(
				"c".repeat(40),
				"2026-11-17T14:58:27-08:00",
				`[M159] Fix it\n\n> Bug: 111\n\nBug: 999,111\n${BRANCHED}\n`,
			),
		})
		expect(statuses(sources, BETA)).toEqual(["in the engine"])
	})

	/** Bug 111 fixed in a 158 post by a commit for each of `positions`; the engine's log merges `merged`. */
	const landedTwice = (positions: ReadonlyArray<number>, merged: ReadonlyArray<number>) =>
		landedAt(0, {
			"158.0.8127.89": positions
				.map((position, i) =>
					commit(
						String(i + 1).repeat(40),
						"2026-11-21T19:00:00-08:00",
						`Fix it, part ${i + 1}\n\nBug: 111\nCr-Original-Commit-Position: refs/heads/main@{#${position}}\n`,
					),
				)
				.join(""),
			"159.0.8154.13":
				merged
					.map((position, i) =>
						commit(
							String.fromCharCode(99 + i).repeat(40),
							"2026-11-17T14:58:27-08:00",
							`[M159] Fix it\n\nBug: 111\nCr-Original-Commit-Position: refs/heads/main@{#${position}}\n`,
						),
					)
					.join("") +
				commit("f".repeat(40), "2026-11-01T00:00:00-08:00", `Branch\n\n${BRANCHED}\n`),
		})

	it("lacks a fix of two commits when only the one before the branch is in it", () => {
		expect(statuses(landedTwice([1739000, 1750000], []), BETA)).toEqual(["missing"])
		expect(statuses(landedTwice([1739000, 1750000], [1750000]), BETA)).toEqual(["in the engine"])
	})

	it("lacks a relanded fix when only the reverted landing was merged", () => {
		expect(statuses(landedTwice([1745000, 1750000], [1745000]), BETA)).toEqual(["missing"])
		const both = assess(landedTwice([1745000, 1750000], [1745000, 1750000]), BETA)
		expect(both.fixes.map((fix) => [fix.status, fix.why])).toEqual([
			["in the engine", "merged into 159.0.8154.13's branch"],
		])
	})

	it("counts a fix outside chromium/src when the engine was tagged after the post", () => {
		const sources = fixture({
			feed: [
				post("2026-11-10T12:00:00-08:00", "158.0.8127.37", [
					[222, "High", "CVE-2026-2", "Type Confusion in V8"],
				]),
			],
			logs: {
				"158.0.8127.37": commit(
					"d".repeat(40),
					"2026-11-09T10:00:00-08:00",
					"Incrementing VERSION to 158.0.8127.37\n",
				),
			},
		})
		expect(statuses(sources, BETA)).toEqual(["in the engine"])
	})

	it("cannot verify a fix outside chromium/src after the engine, and moves to a tag made after the post", () => {
		const sources = fixture({
			feed: [
				post(
					"2026-11-23T12:00:00-08:00",
					"158.0.8127.89",
					[[222, "Critical", "CVE-2026-2", "Type Confusion in V8"]],
					["CVE-2026-2"],
				),
			],
		})
		const report = assess(sources, BETA)
		expect(report.fixes.map((fix) => [fix.status, fix.inTheWild])).toEqual([["not verifiable", true]])
		expect(showVersion(report.target)).toBe("159.0.8154.45")
		expect(summary(report)).toContain("exploited in the wild")
		expect(issueTitle(report)).toBe(
			"Chromium engine update available: CVE-2026-2 (Critical, exploited in the wild)",
		)
	})

	/** A fix whose only commit is a branch-only dependency roll, with no main revision. */
	const branchOnly = (published: string) =>
		fixture({
			feed: [post(published, "157.0.8103.79", [[444, "High", "CVE-2026-4", "Use after free in V8"]])],
			logs: {
				"157.0.8103.79": commit(
					"e".repeat(40),
					"2026-11-05T00:08:03-08:00",
					"[M157] Roll src/third_party/icu/ 2a51536df..c670d12 (2 commits)\n\nBug: 574025697, 444\n" +
						"Cr-Commit-Position: refs/branch-heads/8103@{#1213}\n" +
						"Cr-Branched-From: e7baefea94b4a90087e3043e4a8effec33c2025f-refs/heads/main@{#1717349}\n",
				),
			},
		})

	it("counts a branch-only fix when the engine was tagged after the post", () => {
		expect(statuses(branchOnly("2026-11-11T12:00:00-08:00"), BETA)).toEqual(["in the engine"])
	})

	it("does not call a branch-only fix after the engine missing", () => {
		const report = assess(branchOnly("2026-11-23T12:00:00-08:00"), BETA)
		expect(report.fixes.map((fix) => fix.status)).toEqual(["not verifiable"])
		expect(showVersion(report.target)).toBe("159.0.8154.45")
	})

	it("does not read posts from well before the engine", () => {
		const sources = fixture({
			feed: [post("2026-10-01T12:00:00-07:00", "157.0.8103.20", [[333, "High", "CVE-2026-3", "Old"]])],
		})
		const report = assess(sources, BETA)
		expect(report.fixes).toEqual([])
		expect(isBehind(report)).toBe(false)
	})
})

describe("Bark's Chromium patches", () => {
	const fixed = (header: string, body = "") =>
		`${header}\ndiff --git a/x.cc b/x.cc\n--- a/x.cc\n+++ b/x.cc\n@@ -1 +1 @@\n-a\n+b\n${body}`
	const missing111 = () =>
		fixture({
			feed: [
				post("2026-11-23T12:00:00-08:00", "158.0.8127.89", [
					[111, "High", "CVE-2026-1", "Use after free in Blink"],
				]),
			],
			logs: {
				"158.0.8127.89": commit(
					"a".repeat(40),
					"2026-11-21T19:00:00-08:00",
					"Fix it\n\nBug: 111\nCr-Original-Commit-Position: refs/heads/main@{#1750000}\n",
				),
			},
		})

	it("count a fix a patch carries, by the Bug: line in its header", () => {
		const report = assess(
			missing111(),
			BETA,
			patchedBugs([{ name: "fix-it.patch", text: fixed("Chromium's own fix.\nBug: 999,111") }]),
		)
		expect(report.fixes.map((fix) => [fix.status, fix.why])).toEqual([
			["in the engine", "Bark's patch fix-it.patch"],
		])
		expect(isBehind(report)).toBe(false)
	})

	it("do not count a Bug: line inside the diff", () => {
		const patched = patchedBugs([
			{ name: "other.patch", text: fixed("Bark: something else.", "+// Bug: 111\n Bug: 111\n") },
		])
		expect(statuses(missing111(), BETA, patched)).toEqual(["missing"])
	})
})

describe("a newer stable", () => {
	it("is the target even without a post", () => {
		const report = assess(fixture({ feed: [] }), v("157.0.8103.79"))
		expect(isBehind(report)).toBe(true)
		expect(showVersion(report.target)).toBe("158.0.8127.89")
	})
})

describe("a release", () => {
	const missing = (severity: string, cve = "CVE-2026-1") =>
		fixture({
			feed: [
				post("2026-11-25T00:00:00Z", "159.0.8154.20", [
					[7, severity, cve, "Use after free in Blink"],
				]),
			],
		})

	it("stops for a Critical or High fix the engine lacks", () => {
		expect(blocksRelease(assess(missing("High"), BETA))).toBe(true)
		expect(blocksRelease(assess(fixture(), BETA))).toBe(true)
	})

	it("goes on when only a Medium or Low fix is missing, though the issue opens", () => {
		for (const severity of ["Medium", "Low"]) {
			const report = assess(missing(severity), BETA)
			expect([isBehind(report), blocksRelease(report)]).toEqual([true, false])
			expect(summary(report)).toContain("Releases go on: the engine lacks no Critical or High fix.")
		}
	})

	it("goes on when stable is only newer, or a newer build is rolling out early", () => {
		const report = assess(fixture({ feed: [] }), v("157.0.8103.79"))
		expect([isBehind(report), blocksRelease(report)]).toEqual([true, false])
		expect(blocksRelease(assess(fixture(), v("159.0.8154.45")))).toBe(false)
	})

	it("stops for a High fix that cannot be verified", () => {
		const sources = fixture({
			feed: [
				post("2026-11-25T00:00:00Z", "158.0.8127.108", [
					[42, "High", "CVE-2026-42", "Heap overflow in V8"],
				]),
			],
			logs: { "158.0.8127.108": "" },
		})
		const report = assess(sources, BETA)
		expect(report.fixes.map((fix) => fix.status)).toEqual(["not verifiable"])
		expect(blocksRelease(report)).toBe(true)
	})
})

describe("parsing", () => {
	it("reads a post's versions and fixes, and skips ChromeOS, Extended Stable and Dev posts", () => {
		const posts = parseFeed(JSON.parse(read("feed.json")))
		expect(posts.map((p) => p.versions.map(showVersion))).toEqual([["158.0.8127.88", "158.0.8127.89"]])
		expect(posts[0]?.fixes.map((fix) => [fix.bug, fix.severity, fix.cve, fix.what])).toEqual([
			["554051967", "Critical", "CVE-2026-134401", "Improper input validation in Variations"],
		])
	})

	it("reads commit trailers: the quoted original main revision, the branch point and every bug", () => {
		const fix = parseLog(read("log-159.0.8154.45.txt")).find((c) => c.bugs.has("554051967"))
		expect(fix?.mainPosition).toBe(1750792)
		expect(fix?.branchedFrom).toBe(1739869)
		expect(fix?.bugs.has("588460249")).toBe(true)
	})

	it("fails loudly on a feed or history of another shape", () => {
		expect(() => parseFeed({ entries: [] })).toThrow(Unreadable)
		expect(() => parseServing({ releases: [] })).toThrow(/no build is serving/)
	})

	it("keeps a character reference that names no character as written", () => {
		const [found] = parseFeed({
			feed: {
				entry: [
					post("2026-11-23T00:00:00Z", "158.0.8127.89", [
						[
							1,
							"High",
							"CVE-2026-1",
							"Use after free in &#99999999; and &#xFFFFFFFF; &mdash; Blink",
						],
					]),
				],
			},
		})
		expect(found?.fixes[0]?.what).toBe("Use after free in &#99999999; and &#xFFFFFFFF; — Blink")
	})

	it("does not read the newest build's log when every fix it would weigh is on the engine's branch", () => {
		const read: string[] = []
		const sources = fixture({
			feed: [
				post("2026-11-25T00:00:00Z", "159.0.8154.20", [
					[7, "High", "CVE-2026-7", "Use after free in Blink"],
				]),
			],
		})
		const report = assess(
			{ ...sources, log: (of) => (read.push(showVersion(of)), sources.log(of)) },
			BETA,
		)
		expect(report.target).toEqual(report.newestOnBranch)
		expect(report.fixes[0]?.fixedIn).toEqual(v("159.0.8154.20"))
		expect(read).toEqual([])
	})
})

describe("the issue", () => {
	it("changes only when its news does", () => {
		const report = assess(fixture(), BETA)
		const body = issueBody(report)
		expect(issueAction(undefined, report)).toBe("create")
		expect(issueAction(body, report)).toBe("none")
		// The issue as an older check wrote it: another fix open, so another key.
		const stale = body
			.replaceAll("CVE-2026-134401", "CVE-2026-1")
			.replace(/<!-- engine-security: \w+ -->/, "<!-- engine-security: 0123456789abcdef -->")
		expect(issueAction(stale, report)).toBe("update")
		expect(issueNews(stale, report)).toBe(
			"New security fix: Critical CVE-2026-134401. Build Chromium `159.0.8154.45`. The steps above are updated.",
		)
		expect(issueAction(undefined, assess(fixture(), v("159.0.8154.45")))).toBe("none")
	})

	it("fits GitHub's limit however many fixes the engine lacks, and names only the serious ones", () => {
		const base = assess(fixture(), BETA)
		const [first] = base.fixes
		if (first === undefined) throw new Error("the fixture has a fix")
		const severities = ["Critical", "High", "Medium", "Low"] as const
		const report: Report = {
			...base,
			fixes: Array.from({ length: 3000 }, (_, i) => ({
				...first,
				bug: String(i),
				cve: `CVE-2026-${100000 + i}`,
				severity: severities[i % 4] ?? "Low",
				what: "Use after free in a part of Chromium with a long name ".repeat(3),
			})),
		}
		const body = issueBody(report)
		expect(body.length).toBeLessThanOrEqual(BODY_LIMIT)
		expect(body).toContain("(750 Critical, 750 High, 750 Medium, 750 Low)")
		expect(body).not.toContain("| Medium |")
		expect(body).toMatch(/\d+ more fixes are not listed here/)
		expect(body).toContain("<!-- engine-security-cves: CVE-2026-100000 ")
		const news = issueNews(issueBody(base), report)
		expect(news.length).toBeLessThan(1000)
		expect(news).toContain(", and 2980 more.")
	})

	it("says how to move Bark's CEF to the build", () => {
		const body = issueBody(assess(fixture(), BETA))
		expect(body).toContain("| Critical | CVE-2026-134401 | Improper input validation in Variations |")
		expect(body).toContain(
			"Move to Chromium **`159.0.8154.45`**: a newer build of the same Chrome version",
		)
		expect(body).toContain("scripts/build-cef.sh")
	})
})

describe("the script", () => {
	const script = join(import.meta.dirname, "../scripts/engine-security.ts")
	const check = (engine: string, ...args: ReadonlyArray<string>) =>
		spawnSync("bun", [script, ...args], {
			encoding: "utf8",
			env: { ...process.env, BARK_ENGINE_SECURITY_DATA: FIXTURES, BARK_ENGINE_CHROMIUM: engine },
		})

	it("stops a release on an engine that lacks a stable fix", () => {
		const ran = check("159.0.8154.13", "--check")
		expect(ran.stdout).toContain("missing         Critical CVE-2026-134401")
		expect(ran.status).toBe(1)
	})

	it("lets a release through on an engine that has every fix", () => {
		const ran = check("159.0.8154.45", "--check")
		expect(ran.stdout).toContain("in the engine   Critical CVE-2026-134401")
		expect(ran.status).toBe(0)
	})

	it("says it could not check, apart from a stale engine, when a source cannot be read", () => {
		expect(check("nope", "--check").status).toBe(3)
		const ran = spawnSync("bun", [script, "--check"], {
			encoding: "utf8",
			env: {
				...process.env,
				BARK_ENGINE_SECURITY_DATA: "/nonexistent",
				BARK_ENGINE_CHROMIUM: "159.0.8154.13",
			},
		})
		expect(ran.stderr).toContain("no stable-releases.json in /nonexistent")
		expect(ran.status).toBe(3)
	})

	it("says it could not check, not that the engine is behind, when something else stops it", () => {
		const broken = mkdtempSync(join(tmpdir(), "engine-security-"))
		cpSync(FIXTURES, broken, { recursive: true })
		try {
			writeFileSync(join(broken, "feed.json"), "{ not json")
			const ran = spawnSync("bun", [script, "--check"], {
				encoding: "utf8",
				env: {
					...process.env,
					BARK_ENGINE_SECURITY_DATA: broken,
					BARK_ENGINE_CHROMIUM: "159.0.8154.13",
				},
			})
			expect(ran.status).toBe(3)
		} finally {
			rmSync(broken, { recursive: true, force: true })
		}
	})

	it("refuses a mode it does not know", () => {
		expect(check("159.0.8154.13", "--chek").status).toBe(2)
	})
})
