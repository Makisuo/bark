import { describe, expect, it } from "vitest"
import { folderItems, repositoryOf, type SearchResults } from "./github.ts"

const result = (repo: string, number: number, draft = false): SearchResults["items"][number] => ({
	html_url: `https://github.com/${repo}/pull/${number}`,
	title: `PR ${number}`,
	number,
	repository_url: `https://api.github.com/repos/${repo}`,
	draft,
})

describe("repositoryOf", () => {
	it("gives owner/repo from the API's repository URL", () => {
		expect(repositoryOf("https://api.github.com/repos/effect-ts/effect")).toBe("effect-ts/effect")
	})
})

describe("folderItems", () => {
	it("lists the reviews asked of you before your own, each in GitHub's order", () => {
		const items = folderItems(
			{ items: [result("a/b", 3), result("a/b", 1)] },
			{ items: [result("c/d", 9, true), result("c/d", 4)] },
		)
		expect(items.map((each) => [each.repository, each.number, each.role, each.draft])).toEqual([
			["a/b", 3, "Reviewer", false],
			["a/b", 1, "Reviewer", false],
			["c/d", 9, "Author", true],
			["c/d", 4, "Author", false],
		])
	})

	it("lists a pull request that is both yours and asks your review once, as a review", () => {
		const items = folderItems(
			{ items: [result("a/b", 2)] },
			{ items: [result("a/b", 2), result("a/b", 5)] },
		)
		expect(items.map((each) => [each.number, each.role])).toEqual([
			[2, "Reviewer"],
			[5, "Author"],
		])
	})
})
