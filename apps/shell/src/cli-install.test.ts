import { describe, expect, it } from "vitest"
import { adminLinkArgs, CLI_LINK, linkPlan, unlinkableReason } from "./cli-install.ts"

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
