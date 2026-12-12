import { Schema } from "effect"
import { expect, it } from "vitest"
import { htmlStyle } from "./html-style.ts"
import { Style, resolveStyle } from "./style.ts"
import { styles } from "./styles.ts"

it("resolves typography and spacing into portable data while preserving theme roles", () => {
	const style = Style.make({ font: "display", foreground: "muted", gap: "xs", padding: "md", radius: "sm" })
	expect(JSON.parse(JSON.stringify(resolveStyle(style)))).toEqual({
		font: { size: 32, weight: 550, tracking: -1 },
		foreground: "muted",
		gap: 4,
		padding: 8,
		radius: 6,
	})
	expect(htmlStyle(style)).toMatchObject({
		fontSize: "32px",
		fontWeight: "550",
		letterSpacing: "-1px",
		color: "var(--text-muted)",
		gap: "4px",
		padding: "8px",
		borderRadius: "6px",
	})
})

it("applies compact and expanded styles without swallowing zero or false", () => {
	const tile = Style.make({ background: "key", foreground: "muted", height: 44, expand: true })
	expect(htmlStyle(tile)).toMatchObject({
		backgroundColor: "var(--key)",
		color: "var(--text-muted)",
		height: "44px",
		flex: "1",
	})
	expect(
		htmlStyle({
			...tile,
			background: "text",
			foreground: "palette",
			width: 0,
			padding: 0,
			expand: false,
		}),
	).toMatchObject({
		backgroundColor: "var(--text)",
		color: "var(--palette)",
		width: "0px",
		padding: "0px",
		flex: "none",
	})
})

it("shares row, stack, and text defaults with the frame stylesheet", () => {
	expect(styles).toContain(".bk-row { display:flex;flex-direction:row;align-items:center;gap:7px }")
	expect(styles).toContain(".bk-stack { display:flex;flex-direction:column;gap:7px }")
	expect(styles).toContain(
		".bk-caption { font-size:12px;font-weight:400;letter-spacing:0px;color:var(--text-muted) }",
	)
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
