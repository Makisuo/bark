import { iconNames } from "@mapletechlabs/tessera"
import { svg } from "@mapletechlabs/tessera/web/icons"
import { expect, it } from "vitest"
import { widgetCss } from "../scripts/theme.ts"
import { keys } from "./tessera.ts"
import { styles } from "./styles.ts"

it("ships the styles for the widget builders without the rest of the catalog", () => {
	expect(new Set(keys).size).toBe(keys.length)
	for (const key of keys) expect(widgetCss).toContain(`[data-hz="${key}"]`)
	expect(widgetCss).not.toContain('[data-hz="message"]')
	expect(widgetCss).not.toContain('[data-hz="dialog"]')
})

it("takes the widget ink, dividers and primary action from the live Bark theme", () => {
	expect(styles).toContain("--hz-color-fg: var(--text)")
	expect(styles).toContain("--hz-color-border: var(--line)")
	expect(styles).toContain("--hz-color-primary: var(--accent)")
})

it("provides artwork for every icon in the widget vocabulary", () => {
	for (const name of iconNames) expect(svg(name), name).toMatch(/<(path|rect|circle) /)
})
