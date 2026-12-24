import { expect, it } from "vitest"
import { titleFrom } from "./tab.ts"

it.each(["", " ", "\t\n", "\u00a0", "\u200b", "\u200e\u200f", "\u3164", "\u2800", "\ufe0f", "\u034f"])(
	"takes %j for no title: nobody sees anything of it",
	(title) => {
		expect(titleFrom(title)).toBe("")
	},
)

it.each([" Two ", "👩‍👩‍👧", "\u200fשלום", "।", "\u06dd", "ᄀ", "-"])("keeps %j as the page gave it", (title) => {
	expect(titleFrom(title)).toBe(title)
})
