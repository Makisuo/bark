import { PageProblem } from "@bark/protocol"
import { describe, expect, it } from "vitest"
import { problemText } from "./page-problem.ts"

const failed = (code: number, description: string) =>
	problemText(PageProblem.cases.LoadFailed.make({ code, description }))

describe("problemText", () => {
	it("names the errors people meet most in their own words, with Chromium's name for them", () => {
		expect(failed(-105, "ERR_NAME_NOT_RESOLVED")).toEqual({
			title: "This site can’t be found",
			detail: "Check the address for a typo, then try again.",
			action: "Try Again",
			code: "ERR_NAME_NOT_RESOLVED",
		})
		expect(failed(-106, "ERR_INTERNET_DISCONNECTED").title).toBe("You’re offline")
	})

	it("says a certificate error is about the connection not being private", () => {
		expect(failed(-202, "ERR_CERT_AUTHORITY_INVALID").title).toBe("This site’s connection isn’t private")
		expect(failed(-201, "ERR_CERT_DATE_INVALID").title).toBe("This site’s connection isn’t private")
	})

	it("falls back to the error's code when Chromium gives no name, and to plain words for the rest", () => {
		expect(failed(-999, "")).toMatchObject({ title: "This page couldn’t load", code: "-999" })
	})

	it("offers Reload, and no code, for a page that crashed", () => {
		expect(problemText(PageProblem.cases.Crashed.make({}))).toMatchObject({
			title: "This page crashed",
			action: "Reload",
			code: null,
		})
	})
})
