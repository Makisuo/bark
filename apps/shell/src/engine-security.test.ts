/**
 * The engine security check on Google's version history and the Chrome Releases feed as they stood on 24 Nov
 * 2026, and Chromium's real commit messages for the tags involved (`fixtures/engine-security`). That day an engine on Beta 159.0.8154.13 lacked stable's critical CVE-2026-134401 (158.0.8127.88
 * and .89, 23 Nov), which a version comparison took as old; the fix reached the 159 branch in 159.0.8154.45.
 */
import { spawnSync } from "node:child_process"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import {
	assess,
	BODY_LIMIT,
	blocksRelease,
	builtPatchedBugs,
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
	patchesSha256,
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

	// As Chromium merged CVE-2026-153111 into 160: the merge names the change's bugs, not the post's.
	it("has a fix cherry-picked into its branch under another bug, until the branch reverts it", () => {
		const quoting = (sha: string, subject: string, note: string) =>
			commit(
				sha.repeat(40),
				"2026-11-17T14:58:27-08:00",
				`${subject}\n\n${note}\n> Bug: 999\n> Cr-Commit-Position: refs/heads/main@{#1750000}\n\n` +
					`(cherry picked from commit ${"b".repeat(40)})\n\nBug: 999\n${BRANCHED}\n`,
			)
		const pick = quoting("c", "[M159] Fix it", "Original change's description:")
		const engine = (log: string) => statuses(landedAt(1750000, { "159.0.8154.13": log }), BETA)
		expect(engine(pick)).toEqual(["in the engine"])
		expect(engine(pick.replaceAll("1750000", "1750001"))).toEqual(["missing"])
		// A revert quotes the revision it takes out, and may itself be a cherry-pick.
		expect(engine(quoting("d", '[M159] Revert "Fix it"', "Original change's description:"))).toEqual([
			"missing",
		])
		const revert = commit(
			"d".repeat(40),
			"2026-11-18T14:58:27-08:00",
			`Revert "[M159] Fix it"\n\nThis reverts commit ${"c".repeat(40)}.\n\nBug: 999\n${BRANCHED}\n`,
		)
		expect(engine(revert + pick)).toEqual(["missing"])
		// Main's own revert, picked into the branch, names main's commit and not the branch's pick of it.
		const picked = quoting("e", '[M159] Revert "Fix it"', `This reverts commit ${"b".repeat(40)}.`)
		expect(engine(picked + pick)).toEqual(["missing"])
		// The subject may say where it goes first, and the revert may be quoted with the rest of its message.
		const merge = quoting(
			"e",
			'Merge to M159: Revert "Fix it"',
			`> This reverts commit ${"b".repeat(40)}.`,
		)
		expect(engine(merge + pick)).toEqual(["missing"])
	})

	it("lacks a merged fix the branch reverted under the post's bug, until it is relanded", () => {
		const on159 = (sha: string, body: string) =>
			commit(sha.repeat(40), "2026-11-18T14:58:27-08:00", `${body}\n\nBug: 111\n${BRANCHED}\n`)
		const position = "Cr-Original-Commit-Position: refs/heads/main@{#1750000}"
		const pick = on159("c", `[M159] Fix it\n\n${position}`)
		const quoted = `Original change's description:\n> Fix it\n> ${position}`
		const revert = on159(
			"d",
			`Revert "[M159] Fix it"\n\nThis reverts commit ${"c".repeat(40)}.\n\n${quoted}`,
		)
		const again = on159(
			"e",
			`Reland "[M159] Fix it"\n\nThis reverts commit ${"d".repeat(40)}.\n\n${quoted}`,
		)
		const engine = (log: string) => statuses(landedAt(1750000, { "159.0.8154.13": log }), BETA)
		expect(engine(pick)).toEqual(["in the engine"])
		expect(engine(revert + pick)).toEqual(["missing"])
		expect(engine(again + revert + pick)).toEqual(["in the engine"])
		// A third time over, however it is written, takes it out again.
		for (const subject of ['Revert "Revert "Revert "[M159] Fix it"""', 'Revert^3 "[M159] Fix it"']) {
			const third = on159("f", `${subject}\n\nThis reverts commit ${"e".repeat(40)}.\n\n${quoted}`)
			expect(engine(third + again + revert + pick)).toEqual(["missing"])
		}
		// A revert that does not say what it takes out is held to have taken the fix.
		expect(engine(on159("d", 'Revert "[M159] Fix it"') + pick)).toEqual(["missing"])
	})

	// As Chromium 160's branch took out main's #1750348, of bug 513824372.
	it("lacks a fix from before the branch that the branch itself reverted", () => {
		const revert = (position: number) =>
			commit(
				"d".repeat(40),
				"2026-11-18T14:58:27-08:00",
				`[M159] Revert "Fix it"\n\nOriginal change's description:\n> Revert "Fix it"\n>\n` +
					`> This reverts commit ${"b".repeat(40)}.\n>\n> > Fix it\n> > Cr-Commit-Position: refs/heads/main@{#${position}}\n` +
					`>\n> Cr-Commit-Position: refs/heads/main@{#1760000}\n\n` +
					`(cherry picked from commit ${"e".repeat(40)})\n\nBug: 111\n${BRANCHED}\n`,
			)
		const engine = (log: string) => statuses(landedAt(1739000, { "159.0.8154.13": log }), BETA)
		expect(engine(revert(1739001))).toEqual(["in the engine"])
		expect(engine(revert(1739000))).toEqual(["missing"])
		const picked = (body: string) =>
			commit(
				"d".repeat(40),
				"2026-11-18T14:58:27-08:00",
				`[M159] Revert "Fix it"\n\n${body}\n\n(cherry picked from commit ${"e".repeat(40)})\n\nBug: 111\n${BRANCHED}\n`,
			)
		// As e477470b does: the only revision it gives is that of what it takes out.
		const says = `This reverts commit ${"b".repeat(40)}.`
		const only = (position: number) =>
			picked(`${says}\n\n> Fix it\n> Cr-Commit-Position: refs/heads/main@{#${position}}`)
		expect(engine(only(1739000))).toEqual(["missing"])
		// As 893e6fbb does: it gives its own alone. It may have taken the fix out, unless it is the fix.
		const alone = picked(`> ${says}\n>\n> Cr-Commit-Position: refs/heads/main@{#1760000}`)
		expect(engine(alone)).toEqual(["missing"])
		expect(statuses(landedAt(1760000, { "159.0.8154.13": alone }), BETA)).toEqual(["in the engine"])
		// What it took out is in the log, which gives the revision the revert leaves out.
		const landing = (position: number) =>
			commit(
				"b".repeat(40),
				"2026-10-01T14:58:27-08:00",
				`Fix it\n\nBug: 999\nCr-Commit-Position: refs/heads/main@{#${position}}\n`,
			)
		expect(engine(alone + landing(1739000))).toEqual(["missing"])
		expect(engine(alone + landing(1739001))).toEqual(["in the engine"])
	})

	it("takes a reland for its own landing on main, not for the first one it quotes", () => {
		const relanded = landedAt(0, {
			"158.0.8127.89": commit(
				"a".repeat(40),
				"2026-11-21T19:00:00-08:00",
				'Reland "Fix it"\n\n> Fix it\n> Cr-Commit-Position: refs/heads/main@{#1739000}\n\nBug: 111\n' +
					"Cr-Original-Commit-Position: refs/heads/main@{#1750000}\n",
			),
		})
		expect(statuses(relanded, BETA)).toEqual(["missing"])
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

	it("only count patch Bug: headers when cef-build.json patchesSha256 matches the working tree", () => {
		const patch = { name: "fix-it.patch", text: fixed("Chromium's own fix.\nBug: 111") }
		const sha = patchesSha256([patch])
		expect(sha).toMatch(/^[0-9a-f]{64}$/)
		const matched = builtPatchedBugs([patch], sha, sha)
		expect(matched.stale).toBe(false)
		expect(statuses(missing111(), BETA, matched.bugs)).toEqual(["in the engine"])

		const stale = builtPatchedBugs([patch], "0".repeat(64), sha)
		expect(stale.stale).toBe(true)
		expect(statuses(missing111(), BETA, stale.bugs)).toEqual(["missing"])

		const missingSha = builtPatchedBugs([patch], undefined, sha)
		expect(missingSha.stale).toBe(true)
		expect(statuses(missing111(), BETA, missingSha.bugs)).toEqual(["missing"])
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

	it("credits verified backports from BARK_ENGINE_REF and rejects unbuilt or version-only overrides", () => {
		const repo = mkdtempSync(join(tmpdir(), "engine-security-ref-"))
		try {
			const git = (...args: ReadonlyArray<string>) => {
				const ran = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8" })
				if (ran.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${ran.stderr}`)
				return ran.stdout.trim()
			}
			git("init", "-q")
			git("config", "user.email", "test@bark.invalid")
			git("config", "user.name", "Test")

			const patchesDir = join(repo, "chromium/patches")
			const manifestPath = join(repo, "chromium/cef-build.json")
			const cefSeries = "cef.patch\n"
			const cefPatch =
				"Bark: cef\n\nUpstream-Status: Inappropriate (test)\nOwner: bark-chromium\n\ndiff --git a/a b/a\n"
			const series = "backport.patch\n"
			const backport =
				"Backport CVE-2026-134401.\nBug: 554051967\nUpstream-Status: Backport\nOwner: bark-chromium\n\ndiff --git a/b b/b\n"
			const sha = patchesSha256([
				{ name: "cef-series", text: cefSeries },
				{ name: "cef.patch", text: cefPatch },
				{ name: "series", text: series },
				{ name: "backport.patch", text: backport },
			])

			mkdirSync(patchesDir, { recursive: true })
			writeFileSync(join(patchesDir, "cef-series"), cefSeries)
			writeFileSync(join(patchesDir, "cef.patch"), cefPatch)
			writeFileSync(join(patchesDir, "series"), series)
			writeFileSync(join(patchesDir, "backport.patch"), backport)
			const artifactSha = "a".repeat(64)
			writeFileSync(
				manifestPath,
				JSON.stringify(
					{
						chromium: "159.0.8154.13",
						patchesSha256: sha,
						arm64: { sha256: artifactSha },
					},
					null,
					"\t",
				) + "\n",
			)
			git("add", ".")
			git("commit", "-q", "-m", "verified backport")
			const goodRef = git("rev-parse", "HEAD")

			// Commit with matching patchesSha256 but NO packaged arm64 artifact digest (fetch-cef.sh falls back to stock CEF).
			writeFileSync(
				manifestPath,
				JSON.stringify({ chromium: "159.0.8154.13", patchesSha256: sha }, null, "\t") + "\n",
			)
			git("add", ".")
			git("commit", "-q", "-m", "no packaged artifact")
			const noArtifactRef = git("rev-parse", "HEAD")

			// Commit with packaged artifact, but patch mutated without updating patchesSha256.
			writeFileSync(
				manifestPath,
				JSON.stringify(
					{
						chromium: "159.0.8154.13",
						patchesSha256: sha,
						arm64: { sha256: artifactSha },
					},
					null,
					"\t",
				) + "\n",
			)
			writeFileSync(join(patchesDir, "backport.patch"), backport + "\n")
			git("add", ".")
			git("commit", "-q", "-m", "stale patchesSha256")
			const staleRef = git("rev-parse", "HEAD")

			// Commit with duplicate patch entry across cef-series and series.
			writeFileSync(join(patchesDir, "backport.patch"), backport)
			writeFileSync(join(patchesDir, "series"), "cef.patch\nbackport.patch\n")
			git("add", ".")
			git("commit", "-q", "-m", "duplicate across series")
			const dupRef = git("rev-parse", "HEAD")

			const runWith = (extra: Record<string, string | undefined>) =>
				spawnSync("bun", [script, "--check"], {
					encoding: "utf8",
					env: {
						...process.env,
						BARK_ENGINE_SECURITY_DATA: FIXTURES,
						BARK_ENGINE_ROOT: repo,
						BARK_ENGINE_CHROMIUM: "",
						BARK_ENGINE_REF: "",
						BARK_CEF: "",
						...extra,
					},
				})

			// 1. Release preflight / tag retry against `goodRef` credits the compiled backport and passes!
			const good = runWith({ BARK_ENGINE_REF: goodRef })
			expect(good.status, good.stderr).toBe(0)
			expect(good.stdout).toContain("in the engine   Critical CVE-2026-134401")
			expect(good.stdout).toContain("Bark's patch backport.patch")

			// 2. BARK_CEF=stock must NEVER receive backport credit, even against a packaged `goodRef`.
			const stockEnv = runWith({ BARK_ENGINE_REF: goodRef, BARK_CEF: "stock" })
			expect(stockEnv.status).toBe(1)
			expect(stockEnv.stdout).toContain("missing         Critical CVE-2026-134401")
			expect(stockEnv.stderr).toContain("BARK_CEF=stock")

			// 3. Manifest without a packaged arm64 artifact digest must NEVER receive backport credit.
			const noArtifact = runWith({ BARK_ENGINE_REF: noArtifactRef })
			expect(noArtifact.status).toBe(1)
			expect(noArtifact.stdout).toContain("missing         Critical CVE-2026-134401")
			expect(noArtifact.stderr).toContain("no packaged arm64 CEF artifact")

			// 4. Against `staleRef`, unbuilt patch is NOT credited and drift note is logged.
			const stale = runWith({ BARK_ENGINE_REF: staleRef })
			expect(stale.status).toBe(1)
			expect(stale.stdout).toContain("missing         Critical CVE-2026-134401")
			expect(stale.stderr).toContain("unbuilt patch Bug: headers are not counted")

			// 5. Duplicate patch entry across cef-series and series is rejected as unreadable.
			const dup = runWith({ BARK_ENGINE_REF: dupRef })
			expect(dup.status).toBe(3)
			expect(dup.stderr).toContain("duplicate patch entry")

			// 6. Version-only BARK_ENGINE_CHROMIUM override stays conservative (no working-tree patch credit).
			git("checkout", "-q", goodRef)
			const versionOnly = runWith({ BARK_ENGINE_CHROMIUM: "159.0.8154.13" })
			expect(versionOnly.status).toBe(1)
			expect(versionOnly.stdout).toContain("missing         Critical CVE-2026-134401")
		} finally {
			rmSync(repo, { recursive: true, force: true })
		}
	})
})
