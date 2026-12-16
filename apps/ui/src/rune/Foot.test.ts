import { expect, it } from "vitest"
import { backdropOf, PRESET_THEMES } from "@bark/protocol"
import { bucketRing } from "./Foot.ts"
import { compileStyles, sidebarGeometry, styleEnvironment, themePaint } from "./Styles.ts"

const part = (name: string, tag = "div") => ({ tag, attrs: new Map([["class", name]]) })
const styles = () => {
	const compute = compileStyles(styleEnvironment(null))
	/** The attributes of the last part of a path of `class` or `tag.class` steps, outermost first. */
	return (...path: ReadonlyArray<string>) => {
		const computed = path.reduce<ReturnType<typeof compute> | undefined>((parent, step) => {
			const [tag, name] = step.includes(".") ? step.split(".") : ["div", step]
			return compute(part(name ?? "", tag), parent)
		}, undefined)
		return computed?.attrs ?? {}
	}
}

it("piles the media players at the sidebar's foot on an opaque card", () => {
	const attrs = styles()
	expect(attrs("media-stack stacked")).toMatchObject({ pile: "116 8 6", pileFill: "ink-card solid" })
	expect(attrs("media-player playing")).toMatchObject({ height: "116", radius: "12", shadow: "card" })
	// Picture in Picture and mute keep to the card's edges, out of the row the track buttons are centred in.
	expect(attrs("media-controls", "button.media-button start").pin).toBe("0 0 - -")
	expect(attrs("media-controls", "button.media-button end").pin).toBe("- 0 0 -")
	// In a sidebar too narrow for both, the track buttons give mute its room rather than sit under the
	// card's middle: at 164, 128 points inside the card hold 34 for it and the three 30 point buttons.
	expect(
		attrs("sidebar", "media-stack", "media-player playing", "media-controls")["padding-right"],
	).toBeUndefined()
	expect(
		attrs("sidebar narrow-sidebar", "media-stack", "media-player playing", "media-controls")[
			"padding-right"
		],
	).toBe("34")
	expect(attrs("media-controls", "button.media-button primary")).toMatchObject({
		width: "30",
		radius: "15",
		fill: "ink-text@0.08",
	})
	expect(attrs("media-title", "text.").fade).toBe("16")
	// Going to the tab draws no box over the artwork and title; the close button is in the card, no shadow.
	expect(attrs("media-player", "media-head", "button.media-open").hover).toBeUndefined()
	expect(attrs("media-player", "media-head", "button.media-close")).toMatchObject({ reveal: "1" })
	expect(attrs("media-player", "media-head", "button.media-close").shadow).toBeUndefined()
	// The progress bar is a range input, drawn thin.
	expect(attrs("media-timeline", "input.media-seek")).toMatchObject({
		range: "0",
		step: "1",
		slider: "3 9",
	})
	for (const scheme of ["Light", "Dark"] as const) {
		const paint = themePaint({ backdrop: backdropOf(PRESET_THEMES[0]!, scheme), page: null })
		expect(paint.solid).toMatch(/^#[0-9a-f]{6}$/)
		expect(paint["card-solid"]).toMatch(/^#[0-9a-f]{6}$/)
	}
})

it("dims a paused player's picture, which the rule reaches through the button round it", () => {
	const attrs = styles()
	const tile = ["media-head", "media-open", "media-artwork", "media-tile"]
	expect(attrs("media-player playing", ...tile).opacity).toBeUndefined()
	expect(attrs("media-player", ...tile).opacity).toBe("0.9")
})

it("lays the tab's icon as a blur under a player's artwork, which the host fetches", () => {
	const attrs = styles()
	const tile = ["media-head", "media-open", "media-artwork", "media-tile"]
	expect(attrs("media-player playing", ...tile, "img.media-haze")).toMatchObject({
		pin: "0 0 0 0",
		fit: "cover",
		scale: "1.6",
		blur: "7",
		opacity: "0.6",
		saturate: "1.40",
	})
	const art = attrs("media-player playing", ...tile, "img.media-art")
	expect(art).toMatchObject({ pin: "0 0 0 0", fit: "cover", remote: "256", width: "40", height: "40" })
	expect(art.saturate).toBeUndefined()
	expect(attrs("media-player playing", ...tile, "img.media-icon").saturate).toBeUndefined()
	// `.media-player:not(.playing) .media-tile` also takes the colour out of all three.
	expect(attrs("media-player", ...tile, "img.media-haze").saturate).toBe("0.84")
	expect(attrs("media-player", ...tile, "img.media-art").saturate).toBe("0.60")
	expect(attrs("media-player", ...tile, "img.media-icon").saturate).toBe("0.60")
})

it("draws the agent's and the update's bars as their rules do", () => {
	const attrs = styles()
	expect(attrs("agent-bar")).toMatchObject({ height: "32", fill: "ink-accent@0.14", size: "12" })
	expect(attrs("agent-bar", "button.agent-stop")).toMatchObject({ height: "22", fill: "ink-accent" })
	expect(attrs("button.update-bar ready")).toMatchObject({
		fill: "ink-card",
		shadow: "card",
		minHeight: "32",
	})
	// What went wrong is a sentence, so it wraps where a status keeps to one line.
	expect(attrs("update-bar failed", "span.update-label", "text.").wrap).toBe("1")
	expect(attrs("update-bar busy", "span.update-label", "text.").wrap).toBeUndefined()
	expect(attrs("update-bar busy", "span.icon icon-reload").turns).toBe("1.2")
})

it("leaves the profiles the room the bottom bar's ends do not take", () => {
	const attrs: Record<string, string> = {}
	expect(sidebarGeometry(["spaces"], attrs, 240)).toBe(true)
	expect(attrs.room).toBe("128")
	const style = styles()
	expect(style("spaces").offCentre).toBe("28")
	expect(style("button.space active").color).toBe("ink-accent")
	expect(style("button.space active", "span.profile-emoji").scale).toBe("1.12")
	// An inactive profile's emoji is dimmed, and less so under the pointer.
	expect(style("button.space", "span.profile-emoji")).toMatchObject({
		scale: "1",
		opacity: "0.6",
		hoverOpacity: "0.9",
	})
	expect(style("button.space active", "span.profile-emoji").hoverOpacity).toBeUndefined()
})

it("rings the bucket while something downloads", () => {
	const attrs = styles()
	expect(attrs("button.bucket busy")).toMatchObject({ color: "ink-accent", arcInset: "3" })
	expect(attrs("button.bucket busy indeterminate").spin).toBe("0.9")
	expect(attrs("button.bucket").arcInset).toBeUndefined()
	expect(bucketRing("40")).toBe("0.4")
	expect(bucketRing(undefined)).toBe("0.25")
	expect(attrs("button.icon-button new-button open").fill).toBe("ink-pressed")
	// `.bucket:active`, `.feedback-button:active`: both give under a press.
	expect(attrs("button.bucket").press).toBe("ink-pressed")
	expect(attrs("button.feedback-button").press).toBe("ink-pressed")
})

it("sets a failed page's copy in the web's sizes and its code in the fixed face", () => {
	const attrs = styles()
	expect(attrs("page-problem")).toMatchObject({ fill: "ink-text@0.05", "padding-left": "24" })
	expect(attrs("h2.page-problem-title")).toMatchObject({ size: "18", weight: "700" })
	// `36ch` as the web measures it: its box is 303.3 wide where the copy takes two lines.
	expect(attrs("p.page-problem-detail", "text.").pretty).toBe("303.3")
	expect(attrs("p.page-problem-code", "text.")).toMatchObject({ family: "mono", anywhere: "1" })
	expect(attrs("button.page-problem-button")).toMatchObject({ height: "32", fill: "ink-accent" })
})

it("frames the start page by itself only when no bar frames it, and lifts its middle", () => {
	const part = (name: string, tag = "div") => ({ tag, attrs: new Map([["class", name]]) })
	const side = compileStyles({ hidden: false, top: false, lights: false })
	const top = compileStyles({ hidden: false, top: true, lights: false })
	expect(side(part("empty-page")).attrs.shadow).toBe("page")
	expect(top(part("empty-page")).attrs.shadow).toBeUndefined()
	const attrs = styles()
	expect(attrs("empty-page", "empty-start").rise).toBe("8")
	expect(attrs("empty-page", "empty-start", "button.empty-search").fill).toBe("bar-hover")
	expect(attrs("empty-search-keys", "kbd.")).toMatchObject({ minWidth: "20", height: "20", size: "11" })
	expect(attrs("split-divider").grip).toBe("2 36 ink-muted")
})
