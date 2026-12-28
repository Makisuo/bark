import { Schema } from "effect"
import { expect, it } from "vitest"
import { Style, resolveStyle } from "./style.ts"

it("resolves typography and spacing into portable data while preserving theme roles", () => {
	const style = Style.make({ font: "display", foreground: "muted", gap: "xs", padding: "md", radius: "sm" })
	expect(JSON.parse(JSON.stringify(resolveStyle(style)))).toEqual({
		font: { size: 32, weight: 550, tracking: -1 },
		foreground: "muted",
		gap: 4,
		padding: 8,
		radius: 6,
	})
})

it("keeps a zero and a false through the scale", () => {
	const tile = Style.make({ width: 0, padding: 0, expand: false })
	expect(resolveStyle(tile)).toMatchObject({ width: 0, padding: 0, expand: false })
})

it("rejects CSS strings, unknown keys, non-finite sizes and out-of-range values", () => {
	const decode = Schema.decodeUnknownOption(Style, { onExcessProperty: "error" })
	for (const invalid of [
		{ font: "32px" },
		{ gap: "1rem" },
		{ color: "red" },
		{ foreground: "var(--text)" },
		{ width: Infinity },
		{ height: NaN },
		{ radius: -1 },
		{ layout: "grid" },
	]) {
		expect(decode(invalid)._tag).toBe("None")
	}
})
