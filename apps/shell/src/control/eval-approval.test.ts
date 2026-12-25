import { Effect } from "effect"
import { expect, it } from "vitest"
import { withAgent } from "./test-agent.ts"

/** What the person is asked before the agent's `expression` runs, which they refuse. */
const questionAbout = (
	expression: string,
	check: (detail: string) => void,
	url = "https://asked.example/",
) => {
	const details: Array<string> = []
	return withAgent(
		(agent, browser) =>
			Effect.gen(function* () {
				const tab = browser.openTab(url, true, "Today")
				yield* Effect.yieldNow
				expect(yield* Effect.flip(agent("eval", { tab, expression }))).toMatchObject({
					reason: "Denied",
				})
				expect(details).toHaveLength(1)
				check(details[0]!)
			}),
		{
			ask: (_window, { detail }) =>
				Effect.sync(() => {
					details.push(detail ?? "")
					return 0
				}),
		},
	)
}

it("says first that a long script was cut, and by how much", () =>
	questionAbout(`${"a".repeat(500)}${"b".repeat(1_234)}`, (detail) => {
		expect(detail).toMatch(
			/^Only the first 500 of the script's 1,734 characters are shown\. 1,234 are not\.\n/,
		)
		expect(detail).toContain(`On https://asked.example/:\n\n${"a".repeat(500)}…`)
		expect(detail).not.toContain("bb")
	}))

it("says it above the page's address too, however long that is", () => {
	const url = `https://asked.example/?${"q".repeat(5_000)}`
	return questionAbout(
		"a".repeat(501),
		(detail) => {
			expect(detail).toContain(url)
			expect(detail.indexOf("1 are not.")).toBeGreaterThan(-1)
			expect(detail.indexOf("1 are not.")).toBeLessThan(detail.indexOf(url))
		},
		url,
	)
})

it("shows a script that fits whole, with nothing said of a cut", () =>
	questionAbout("c".repeat(500), (detail) => {
		expect(detail).toContain(`On https://asked.example/:\n\n${"c".repeat(500)}\n\n`)
		expect(detail).not.toContain("are shown")
	}))
