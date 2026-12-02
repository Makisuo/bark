import { describe, expect, it } from "vitest"
import { isItemTab, liveFolderName } from "./live-folders.ts"

describe("isItemTab", () => {
	const pr = "https://github.com/a/b/pull/12"

	it("matches the pull request's page, whatever its fragment, query or trailing slash", () => {
		expect(isItemTab(pr, pr)).toBe(true)
		expect(isItemTab(pr, `${pr}/`)).toBe(true)
		expect(isItemTab(pr, `${pr}#issuecomment-1`)).toBe(true)
		expect(isItemTab(pr, `${pr}?w=1`)).toBe(true)
	})

	it("matches the pages under it, such as its files", () => {
		expect(isItemTab(pr, `${pr}/files`)).toBe(true)
	})

	it("does not match another pull request whose number starts the same", () => {
		expect(isItemTab(pr, "https://github.com/a/b/pull/123")).toBe(false)
		expect(isItemTab(pr, "https://github.com/a/b")).toBe(false)
	})
})

describe("liveFolderName", () => {
	it("calls a GitHub folder Pull Requests, as Arc does", () => {
		expect(liveFolderName("GitHubPullRequests")).toBe("Pull Requests")
	})
})
