/**
 * Boosts (`@bark/protocol`'s `Boost`) as the shell keeps and applies them: the profile's `boosts.json`,
 * the style sheet a boost makes of its settings, zaps and CSS, and the scripts that put it on a frame,
 * run its JavaScript there and pick elements to zap. Pure, so it is tested without Electron; `browser.ts`
 * runs the scripts in each frame of the site as its document is ready.
 *
 * The sheet goes on as a constructed style sheet (`document.adoptedStyleSheets`), which a site's
 * Content Security Policy does not refuse as it does a `<style>` element, and is replaced in place when
 * the boost changes. The JavaScript runs once per document, in the page's own world.
 */
import {
	boostFor,
	boostHostOf,
	type InstalledMod,
	Boost,
	type BoostColors,
	type BoostFont,
	type BoostId,
	type BoostTint,
} from "@bark/protocol"
import { boostJsOf } from "@bark/protocol/boost"
import { Match, Option, Schema } from "effect"
import { entryWise } from "./recovery.ts"

/** BOUNDARY: each entry is read on its own, so one this cannot read does not lose the others. */
const FileJson = Schema.fromJsonString(Schema.Struct({ boosts: Schema.Array(Schema.Unknown) }))
const decodeFile = Schema.decodeUnknownOption(FileJson)
const decodeBoost = Schema.decodeUnknownOption(Boost)
const encodeBoosts = Schema.encodeSync(Schema.fromJsonString(Schema.Struct({ boosts: Schema.Array(Boost) })))

/** A profile's boosts, in the order they were made. An entry that is not a boost is left out. */
export const savedBoosts = {
	name: "boosts.json",
	read: (text: string | undefined): ReadonlyArray<Boost> =>
		Option.match(decodeFile(text), {
			onNone: () => [],
			onSome: ({ boosts }) => boosts.flatMap((entry) => Option.toArray(decodeBoost(entry))),
		}),
	readable: entryWise(
		(text) => Option.map(decodeFile(text), ({ boosts }) => boosts),
		(entry) => Option.isSome(decodeBoost(entry)),
	),
	write: (boosts: ReadonlyArray<Boost>) => encodeBoosts({ boosts }),
}

/** The boosts with `boost` in place of the one with its id, or added at the end. */
export const withBoost = (boosts: ReadonlyArray<Boost>, boost: Boost): ReadonlyArray<Boost> =>
	boosts.some((each) => each.id === boost.id)
		? boosts.map((each) => (each.id === boost.id ? boost : each))
		: [...boosts, boost]

export const withoutBoost = (boosts: ReadonlyArray<Boost>, id: BoostId): ReadonlyArray<Boost> =>
	boosts.filter((each) => each.id !== id)

/** The boost with `selector` zapped too; zapping one twice keeps one. */
export const withZap = (boost: Boost, selector: string): Boost =>
	boost.zaps.includes(selector) ? boost : { ...boost, zaps: [...boost.zaps, selector] }

const fontFamily = (font: Exclude<BoostFont, "Original">) =>
	Match.value(font).pipe(
		Match.when("Sans", () => `-apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif`),
		Match.when("Serif", () => `"New York", "Iowan Old Style", Charter, Georgia, serif`),
		Match.when("Mono", () => `"SF Mono", ui-monospace, Menlo, monospace`),
		Match.when("Rounded", () => `ui-rounded, "SF Pro Rounded", "Nunito", system-ui, sans-serif`),
		Match.exhaustive,
	)

/** Icons drawn with a font keep it, as does code. */
const KEEPS_FONT = `code, pre, kbd, samp, i, svg, svg *, [class*="icon" i], [class*="symbol" i]`

const fontCss = (font: BoostFont) =>
	font === "Original"
		? ""
		: `:where(body, body *:not(${KEEPS_FONT})) { font-family: ${fontFamily(font)} !important; }`

/** Turns the page dark by inverting it, and turns pictures and video back so they look as they are. */
const INVERT = "invert(1) hue-rotate(180deg)"

const colorsCss = (colors: BoostColors) =>
	Match.value(colors).pipe(
		Match.when("Original", () => ""),
		Match.when(
			"Dark",
			() =>
				`html { filter: ${INVERT} contrast(0.92) !important; }\n` +
				`img, video, canvas, iframe, embed, object { filter: ${INVERT} !important; }`,
		),
		Match.when("Grayscale", () => "html { filter: grayscale(1) !important; }"),
		Match.when("Sepia", () => "html { filter: sepia(0.65) !important; }"),
		Match.exhaustive,
	)

/** Each tint is a light colour multiplied over the page, so white takes it and black stays black. */
export const tintColor = (tint: Exclude<BoostTint, "None">) =>
	Match.value(tint).pipe(
		Match.when("Rose", () => "#ffc2cf"),
		Match.when("Amber", () => "#ffd99a"),
		Match.when("Lime", () => "#d4f5a3"),
		Match.when("Sky", () => "#b8dcff"),
		Match.when("Violet", () => "#d8c8ff"),
		Match.exhaustive,
	)

/**
 * A layer over the whole page that lets the pointer through. On a page turned dark it is inverted too,
 * so that once the page's filter inverts it again the tint lightens the dark page instead of darkening it.
 */
const tintCss = (tint: BoostTint, colors: BoostColors) =>
	tint === "None"
		? ""
		: `html::after { content: ""; position: fixed; inset: 0; pointer-events: none; ` +
			`z-index: 2147483647; background: ${tintColor(tint)}; mix-blend-mode: multiply;` +
			`${colors === "Dark" ? ` filter: ${INVERT};` : ""} }`

/** One rule per zap, so a selector the page cannot read does not take the others with it. */
const zapsCss = (zaps: ReadonlyArray<string>) =>
	zaps.map((selector) => `${selector} { display: none !important; }`).join("\n")

/** Everything the boost does with CSS, or nothing when it is off. Its own CSS comes last, so it wins. */
export const boostCss = (boost: Boost | undefined): string =>
	boost === undefined || !boost.enabled
		? ""
		: [
				fontCss(boost.font),
				colorsCss(boost.colors),
				tintCss(boost.tint, boost.colors),
				zapsCss(boost.zaps),
				boost.css,
			]
				.filter((part) => part !== "")
				.join("\n")

/** Site boosts keep their closest-match rule. Every enabled mod for the site contributes independently. */
export const pageMods = (mods: ReadonlyArray<InstalledMod>, url: string) => {
	if (mods.length === 0) return []
	const host = boostHostOf(url)
	if (!host) return []
	return mods.flatMap(({ enabled, manifest: { id, content } }) =>
		enabled && content && (host === content.host || host.endsWith(`.${content.host}`))
			? [{ id, ...content }]
			: [],
	)
}

export const pageChanges = (boosts: ReadonlyArray<Boost>, mods: ReadonlyArray<InstalledMod>, url: string) => {
	const boost = boostFor(boosts, url)
	const matching = pageMods(mods, url)
	const scripts = [
		{ key: "bark.boost.ran", js: boostJsOf(boost) },
		...matching.map(({ id, js }) => ({ key: `bark.mod.${id}`, js: js ?? "" })),
	].filter(({ js }) => js.trim())
	return {
		css: [boostCss(boost), ...matching.map(({ css }) => css)].filter(Boolean).join("\n"),
		scripts,
	}
}

/**
 * Puts `css` on the frame's document, or replaces what an earlier run put there. The sheet is kept on the
 * window with the document it was made for: a frame's first `about:blank` document hands its window to
 * the page that replaces it, and a sheet cannot be adopted by another document.
 */
export const applyCssScript = (css: string) => `(() => {
	const key = Symbol.for("bark.boost.sheet")
	let kept = window[key]
	if (kept === undefined || kept.document !== document) {
		if (${JSON.stringify(css === "")}) return
		kept = window[key] = { document, sheet: new CSSStyleSheet() }
	}
	kept.sheet.replaceSync(${JSON.stringify(css)})
	if (!document.adoptedStyleSheets.includes(kept.sheet))
		document.adoptedStyleSheets = [...document.adoptedStyleSheets, kept.sheet]
})()`

/**
 * Runs the boost's JavaScript in the frame once for its document, however often its frame is told its
 * document is ready. It runs as an async function, so `await` works and its names stay its own; what it
 * throws goes to the page's console.
 */
export const runJsScript = (js: string, key = "bark.boost.ran") => `(() => {
	const key = Symbol.for(${JSON.stringify(key)})
	if (window[key] === document) return
	window[key] = document
	void (async () => {
${js}
	})().catch((error) => console.error("Bark boost:", error))
})()`

/**
 * Lets the user pick an element on the page, as Arc's Zap does: what is under the pointer is outlined in
 * red, a click hides it at once and gives its selector, and Escape gives `null`. Run in an isolated
 * world, so the page cannot see or change the picker's code; the cover it draws keeps the click from the
 * page. The selector climbs to the nearest ancestor with an id of its own, counting siblings of each tag
 * on the way, so it finds the element again on the next visit while the page is laid out the same.
 */
export const PICK_SCRIPT = `new Promise((resolve) => {
	const LAYER = 2147483647
	const ours = new Set()
	const make = (style) => {
		const element = document.createElement("div")
		element.style.cssText = style
		ours.add(element)
		document.documentElement.append(element)
		return element
	}
	const cover = make("position:fixed;inset:0;z-index:" + LAYER + ";cursor:crosshair;background:transparent")
	const outline = make(
		"position:fixed;z-index:" + LAYER + ";pointer-events:none;border:2px solid #ff3b30;" +
		"background:rgba(255,59,48,.15);border-radius:3px;transition:all 80ms ease-out;display:none",
	)
	const hint = make(
		"position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:" + LAYER + ";" +
		"pointer-events:none;padding:8px 14px;border-radius:999px;background:rgba(20,20,20,.86);color:#fff;" +
		"font:500 13px/1.2 -apple-system,system-ui,sans-serif;box-shadow:0 4px 16px rgba(0,0,0,.25)",
	)
	hint.textContent = "Click an element to zap it · Esc when done"
	const generated = /\\d{3,}|^\\d|[:.]/
	const selectorOf = (element) => {
		const parts = []
		for (let node = element; node !== null && node !== document.documentElement; node = node.parentElement) {
			if (node.id !== "" && !generated.test(node.id)) {
				const byId = "#" + CSS.escape(node.id)
				if (document.querySelectorAll(byId).length === 1) return [byId, ...parts].join(" > ")
			}
			const tag = CSS.escape(node.localName)
			const parent = node.parentElement
			const same = parent === null ? [] : [...parent.children].filter((each) => each.localName === tag)
			parts.unshift(same.length > 1 ? tag + ":nth-of-type(" + (same.indexOf(node) + 1) + ")" : tag)
		}
		return parts.join(" > ")
	}
	const target = (x, y) =>
		document.elementsFromPoint(x, y).find(
			(each) => !ours.has(each) && each !== document.body && each !== document.documentElement,
		)
	let current
	const finish = (selector) => {
		removeEventListener("keydown", onKey, true)
		for (const element of ours) element.remove()
		resolve(selector)
	}
	const onKey = (event) => {
		if (event.key !== "Escape" || !event.isTrusted) return
		event.preventDefault()
		event.stopImmediatePropagation()
		finish(null)
	}
	addEventListener("keydown", onKey, true)
	// The page shares the picker's document and could send it events of its own: only the user's count.
	cover.addEventListener("pointermove", ({ isTrusted, clientX, clientY }) => {
		if (!isTrusted) return
		current = target(clientX, clientY)
		if (current === undefined) return void (outline.style.display = "none")
		const box = current.getBoundingClientRect()
		Object.assign(outline.style, {
			display: "block",
			left: box.left - 2 + "px",
			top: box.top - 2 + "px",
			width: box.width + "px",
			height: box.height + "px",
		})
	})
	cover.addEventListener("pointerdown", (event) => {
		event.preventDefault()
		event.stopPropagation()
		if (!event.isTrusted) return
		// Where the pointer is now: the page may have scrolled under it since it last moved.
		const picked = target(event.clientX, event.clientY)
		if (picked === undefined) return
		const selector = selectorOf(picked)
		picked.style.setProperty("display", "none", "important")
		finish(selector)
	})
})`
