import { describe, expect, it } from "vitest"
import { adminLinkArgs, adminOutcome, CLI_LINK, linkPlan, unlinkableReason } from "./cli-install.ts"

const BUNDLED = "/Applications/Bark.app/Contents/Resources/bark"

describe("unlinkableReason", () => {
	it("lets an installed app's command be linked", () => {
		expect(unlinkableReason(BUNDLED)).toBeNull()
	})

	it("refuses a Bark run from its disk image or translocated", () => {
		expect(unlinkableReason("/Volumes/Bark/Bark.app/Contents/Resources/bark")).toContain("disk image")
		expect(
			unlinkableReason(
				"/private/var/folders/x/AppTranslocation/ABC/d/Bark.app/Contents/Resources/bark",
			),
		).toContain("Applications")
	})
})

describe("linkPlan", () => {
	it("links where nothing is", () => {
		expect(linkPlan({ kind: "Missing" }, BUNDLED)).toBe("Link")
	})

	it("leaves a link that already points at this app", () => {
		expect(linkPlan({ kind: "Linked", target: BUNDLED }, BUNDLED)).toBe("Done")
	})

	it("replaces a link to another place", () => {
		expect(
			linkPlan({ kind: "Linked", target: "/Users/ada/Old/Bark.app/Contents/Resources/bark" }, BUNDLED),
		).toBe("Link")
	})

	it("does not replace a link to some other tool called bark", () => {
		expect(linkPlan({ kind: "Linked", target: "/opt/homebrew/Cellar/bark/1.0/bin/bark" }, BUNDLED)).toBe(
			"Refuse",
		)
	})

	it("does not overwrite a file it did not make", () => {
		expect(linkPlan({ kind: "Other" }, BUNDLED)).toBe("Refuse")
	})
})

describe("adminLinkArgs", () => {
	it("passes the path as an argument for AppleScript to quote, not inside the script", () => {
		const path = `/Applications/Ba"rk'; rm -rf ~.app/Contents/Resources/bark`
		const args = adminLinkArgs(path)
		expect(args.at(-1)).toBe(path)
		expect(args.slice(0, -1).join(" ")).not.toContain("rm -rf")
		expect(args.join(" ")).toContain(`quoted form of (item 1 of argv)`)
		expect(args.join(" ")).toContain(CLI_LINK)
	})
})

describe("adminOutcome", () => {
	it("is linked only when the link points at the binary afterwards", () => {
		expect(adminOutcome("", { kind: "Linked", target: BUNDLED }, BUNDLED)).toBe("Linked")
		expect(adminOutcome("", { kind: "Missing" }, BUNDLED)).toEqual({
			failed: "macOS did not make the link.",
		})
	})

	it("reads a cancelled password prompt as cancelled, not installed", () => {
		expect(
			adminOutcome("0:44: execution error: User canceled. (-128)\n", { kind: "Missing" }, BUNDLED),
		).toBe("Cancelled")
	})

	it("passes on what failed", () => {
		expect(
			adminOutcome("ln: /usr/local/bin/bark: Read-only file system\n", { kind: "Missing" }, BUNDLED),
		).toEqual({
			failed: "ln: /usr/local/bin/bark: Read-only file system",
		})
	})
})
