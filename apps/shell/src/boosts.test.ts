import { type Boost, BoostId, emptyBoost } from "@bark/protocol"
import { runInNewContext } from "node:vm"
import { describe, expect, it } from "vitest"
import {
	applyCssScript,
	pageChanges,
	boostCss,
	runJsScript,
	savedBoosts,
	tintColor,
	withBoost,
	withoutBoost,
	withZap,
} from "./boosts.ts"

const boost = (change: Partial<Boost> = {}): Boost => ({
	...emptyBoost(BoostId.make("b1"), "example.com"),
	...change,
})

/** The boost as the file has it. */
const savedFields = (each: Boost) => ({ ...each, zaps: [...each.zaps] })

describe("savedBoosts", () => {
	it("reads back what was saved", () => {
		const saved = [boost({ css: "body { color: red }", zaps: [".ad"], font: "Serif", tint: "Sky" })]
		expect(savedBoosts.read(savedBoosts.write(saved))).toEqual(saved)
	})

	it.each([
		["a missing file", undefined],
		["text that is not JSON", "{"],
	])("reads %s as no boosts", (_, text) => {
		expect(savedBoosts.read(text)).toEqual([])
	})

	it("keeps the boosts it can read when one entry is not a boost", () => {
		const good = boost({ css: "p {}" })
		const text = JSON.stringify({ boosts: [{ ...boost(), id: "b0", font: "Comic" }, savedFields(good)] })
		expect(savedBoosts.read(text)).toEqual([good])
	})
})

describe("withBoost and withoutBoost", () => {
	const other = boost({ id: BoostId.make("b2"), host: "other.org" })

	it("replaces the boost with the same id in its place", () => {
		const changed = boost({ enabled: false })
		expect(withBoost([boost(), other], changed)).toEqual([changed, other])
	})

	it("adds a new boost at the end", () => {
		expect(withBoost([boost()], other)).toEqual([boost(), other])
	})

	it("deletes by id", () => {
		expect(withoutBoost([boost(), other], BoostId.make("b1"))).toEqual([other])
	})
})

describe("withZap", () => {
	it("keeps one of a selector zapped twice", () => {
		expect(withZap(withZap(boost(), "#ad"), "#ad").zaps).toEqual(["#ad"])
	})
})

describe("boostCss", () => {
	it("is nothing for a boost that is off, whatever it holds", () => {
		expect(boostCss(boost({ enabled: false, css: "body { color: red }", zaps: ["#ad"] }))).toBe("")
	})

	it("is nothing without a boost", () => {
		expect(boostCss(undefined)).toBe("")
	})

	it("hides each zap with a rule of its own, so one bad selector spares the rest", () => {
		const lines = boostCss(boost({ zaps: ["#ad", "div:bad("] })).split("\n")
		expect(lines).toContain("#ad { display: none !important; }")
		expect(lines).toContain("div:bad( { display: none !important; }")
	})

	it("puts the user's own CSS last, so it wins over the settings", () => {
		const css = boostCss(boost({ font: "Mono", colors: "Sepia", css: "p { color: red }" }))
		expect(css.endsWith("p { color: red }")).toBe(true)
		expect(css).toContain("SF Mono")
		expect(css).toContain("sepia(")
	})

	it("inverts the tint on a page turned dark, so the page's own inversion turns it back", () => {
		const light = boostCss(boost({ tint: "Rose" }))
		const dark = boostCss(boost({ tint: "Rose", colors: "Dark" }))
		const overlay = (css: string) => css.split("\n").find((line) => line.startsWith("html::after")) ?? ""
		expect(overlay(light)).toContain(tintColor("Rose"))
		expect(overlay(light)).not.toContain("invert")
		expect(overlay(dark)).toContain("invert")
	})
})

/** A frame as the scripts see it: a window that is its own global, and its document. */
const frame = () => {
	class CSSStyleSheet {
		text = ""
		replaceSync(text: string) {
			this.text = text
		}
	}
	const document = { adoptedStyleSheets: new Array<CSSStyleSheet>() }
	const log = new Array<string>()
	/** The frame's globals, which a script reads and writes through `window` too. */
	interface Globals {
		document: { adoptedStyleSheets: Array<CSSStyleSheet> }
		CSSStyleSheet: typeof CSSStyleSheet
		console: { error: (...parts: Array<string>) => number }
		ran: number
		window?: Globals
	}
	const context: Globals = {
		document,
		CSSStyleSheet,
		console: { error: (...parts) => log.push(parts.map(String).join(" ")) },
		ran: 0,
	}
	context.window = context
	return { context, document, log, run: (code: string) => runInNewContext(code, context) }
}

describe("applyCssScript", () => {
	it("adds one sheet and replaces its text on the next run", () => {
		const page = frame()
		page.run(applyCssScript("a { color: red }"))
		page.run(applyCssScript("a { color: blue }"))
		expect(page.document.adoptedStyleSheets.map((sheet) => sheet.text)).toEqual(["a { color: blue }"])
	})

	it("adds nothing to a page it never styled when there is nothing to put on", () => {
		const page = frame()
		page.run(applyCssScript(""))
		expect(page.document.adoptedStyleSheets).toEqual([])
	})

	it("makes a new sheet for a new document in the same window", () => {
		const page = frame()
		page.run(applyCssScript("a {}"))
		const next = { adoptedStyleSheets: [] }
		page.context.document = next
		page.run(applyCssScript("b {}"))
		expect(next.adoptedStyleSheets).toHaveLength(1)
	})
})

describe("runJsScript", () => {
	it("runs once per document, however often the document is said to be ready", async () => {
		const page = frame()
		page.run(runJsScript("ran += 1"))
		page.run(runJsScript("ran += 1"))
		await Promise.resolve()
		expect(page.context.ran).toBe(1)
	})

	it("sends what the boost throws to the page's console", async () => {
		const page = frame()
		page.run(runJsScript("throw new Error('nope')"))
		await new Promise((resolve) => setTimeout(resolve, 0))
		expect(page.log.join("\n")).toContain("nope")
	})

	it("ends a trailing line comment in the boost before its wrapper", async () => {
		const page = frame()
		page.run(runJsScript("ran = 5 // set it"))
		await Promise.resolve()
		expect(page.context.ran).toBe(5)
	})
})

describe("pageChanges", () => {
	it("composes independent mods with the closest site boost exactly once per document", () => {
		const page = frame()
		const installed = (id: string, enabled: boolean) => ({
			enabled,
			manifest: {
				manifestVersion: 1 as const,
				id,
				name: id,
				content: {
					host: "example.com",
					css: `.${id} {}`,
					js: "ran += 1",
				},
			},
		})
		const mods = [installed("first", true), installed("off", false), installed("second", true)]
		const changes = pageChanges(
			[boost({ css: "body {}", js: "ran += 10" })],
			mods,
			"https://docs.example.com/",
		)
		expect(changes.css).toBe("body {}\n.first {}\n.second {}")
		for (const { key, js } of changes.scripts) {
			page.run(runJsScript(js, key))
			page.run(runJsScript(js, key))
		}
		expect(page.context.ran).toBe(12)
		expect(pageChanges([], mods, "https://notexample.com/")).toEqual({ css: "", scripts: [] })
		expect(pageChanges([], mods, "file:///example.com")).toEqual({ css: "", scripts: [] })
	})
})
