import { describe, expect, it } from "vitest"
import { diffSnapshots } from "./diff.ts"

describe("diffSnapshots", () => {
	it("reports no changes for identical snapshots", () => {
		const snap = '- button "Sign in" [ref=e1]\n- textbox "Email" [ref=e2]\n'
		expect(diffSnapshots(snap, snap)).toEqual({
			text: "No changes.",
			added: 0,
			removed: 0,
			unchanged: 2,
			changed: false,
		})
	})

	it("shows added and removed lines and elides distant unchanged lines", () => {
		const before = [
			'- heading "Home" [ref=e1]',
			'- link "Docs" [ref=e2]',
			'- link "Pricing" [ref=e3]',
			'- button "Sign in" [ref=e4]',
			'- link "Blog" [ref=e5]',
			'- link "About" [ref=e6]',
		].join("\n")
		const after = [
			'- heading "Home" [ref=e1]',
			'- link "Docs" [ref=e2]',
			'- link "Pricing" [ref=e3]',
			'- button "Sign out" [ref=e4]',
			'- link "Blog" [ref=e5]',
			'- link "About" [ref=e6]',
		].join("\n")

		const diff = diffSnapshots(before, after, { context: 1 })
		expect(diff.changed).toBe(true)
		expect(diff.added).toBe(1)
		expect(diff.removed).toBe(1)
		expect(diff.unchanged).toBe(5)
		expect(diff.text).toBe(
			[
				"... (2 unchanged lines)",
				'  - link "Pricing" [ref=e3]',
				'- - button "Sign in" [ref=e4]',
				'+ - button "Sign out" [ref=e4]',
				'  - link "Blog" [ref=e5]',
				"... (1 unchanged line)",
			].join("\n"),
		)
	})

	it("handles empty snapshots cleanly", () => {
		const added = diffSnapshots("", '- button "Go" [ref=e1]')
		expect(added.changed).toBe(true)
		expect(added.added).toBe(1)
		expect(added.removed).toBe(0)
		expect(added.text).toBe('+ - button "Go" [ref=e1]')

		const cleared = diffSnapshots('- button "Go" [ref=e1]', "")
		expect(cleared.added).toBe(0)
		expect(cleared.removed).toBe(1)
		expect(cleared.text).toBe('- - button "Go" [ref=e1]')
	})

	it("normalizes CRLF and trailing blank lines", () => {
		const diff = diffSnapshots("a\r\nb\r\n", "a\nb\n\n")
		expect(diff.changed).toBe(false)
		expect(diff.text).toBe("No changes.")
	})
})
