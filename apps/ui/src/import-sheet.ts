/**
 * What the import sheets wear alike: the Arc sheet (`ArcImport.ts`) and the Chromium one
 * (`ChromiumImport.ts`) are one sheet in two cuts, with the same layer, scrim and glow, heading, emblem,
 * buttons and keys. Onboarding's import steps (`Onboarding.ts`) show Arc's tabs as the same tiles, in
 * their own classes, and start the same imports.
 */
import { type ArcItem, type ArcSelection, type ChromiumSelection, ShellCommand } from "@bark/protocol"
import type { Renderer } from "@effect/ui"
import { type Html, HtmlSubscription } from "@effect/ui/html"
import { Icon, Mark } from "./Icon.ts"
import { send } from "./SendShellCommand.ts"

export const importFromArc = (selection: ArcSelection) =>
	send(ShellCommand.cases.ImportFromArc.make({ selection }))

export const importFromChromium = (selection: ChromiumSelection) =>
	send(ShellCommand.cases.ImportFromChromium.make({ selection }))

/** What reads on a card's coloured swatch, unless its colours are light enough to need dark. */
export const LIGHT_INK = "#ffffff"

/** What stands in for a missing favicon or emoji: the first letter or digit of the name. */
export const initialOf = (text: string) => /[\p{L}\p{N}]/u.exec(text)?.[0]?.toUpperCase()

const hostOf = (url: string) => /^[a-z][a-z0-9+.-]*:\/\/(?:www\.)?([^/:?#]+)/i.exec(url)?.[1] ?? ""

/** A tab as a little tile: its favicon, or its initial while Arc has no icon for it. */
const Tile = <M>(h: Html.H<M>, item: ArcItem, prefix: "arc" | "ob") =>
	h.span
		.key(item.id)
		.class(`${prefix}-tile`)
		.children(
			item.favicon === null
				? h.span
						.class(`${prefix}-tile-letter`)
						.children(initialOf(item.title) ?? initialOf(hostOf(item.url)) ?? "·")
				: h.img.attrs({ src: item.favicon, alt: "", draggable: "false" }),
		)

/**
 * The first `limit` tabs as tiles, and how many more there are, in the sheet's classes (`arc-`) or
 * onboarding's (`ob-`).
 */
export const Tiles = <M>(
	h: Html.H<M>,
	items: ReadonlyArray<ArcItem>,
	limit: number,
	prefix: "arc" | "ob",
) => {
	// The count takes a tile's place, so a row that would end in "+1" shows that tab instead.
	const shown = items.length > limit ? items.slice(0, limit - 1) : items
	return h.span
		.class(`${prefix}-tiles`)
		.attr("aria-hidden", "true")
		.children(
			shown.map((item) => Tile(h, item, prefix)),
			items.length > shown.length &&
				h.span.class(`${prefix}-more`).children(`+${items.length - shown.length}`),
		)
}

/** A card's tick: a dash while only some of what is in the card comes along. */
export const Tick = <M>(h: Html.H<M>, some = false) =>
	h.span.class("arc-tick").children(Icon(h, some ? "minus" : "check"))

/** Bark's mark on a tile of its own, as the tabs sit on theirs: it turns into a tick once the tabs are over. */
export const Emblem = <M>(h: Html.H<M>, done: boolean) =>
	h.span
		.class("arc-emblem", done && "done")
		.attr("aria-hidden", "true")
		.children(done ? Icon(h, "check") : Mark(h))

/** The cedar button, which Enter presses wherever the keyboard is but on a quiet one. */
export const Primary = <M>(h: Html.H<M>, label: string) =>
	h.button
		.class("arc-button primary")
		.attr("type", "button")
		.children(h.span.children(label), h.kbd.attr("aria-hidden", "true").children("↵"))

/** What did not come over, under the summary of a finished import. */
export const Problems = <M>(h: Html.H<M>, problems: ReadonlyArray<string>) =>
	h.div
		.class("arc-problems")
		.children(
			h.h2.children(problems.length === 1 ? "One thing didn’t make it" : "A few things didn’t make it"),
			h.ul.children(problems.map((problem, index) => h.li.key(String(index)).children(problem))),
		)

/**
 * Escape closes the sheet and Enter presses its cedar button, heard on the document while it is open. An
 * Enter a focused button cancelled was that button's, so it presses nothing else.
 */
export const sheetKeys = <Escape, Enter>(pressedEscape: Escape, pressedEnter: Enter) =>
	HtmlSubscription.onDocument(
		"keydown",
		({ key, defaultPrevented, repeat }) => {
			if (key === "Escape") return pressedEscape
			return key === "Enter" && !defaultPrevented && !repeat ? pressedEnter : undefined
		},
		{ preventDefault: true },
	)

/**
 * The parts of one sheet: its heading is `titleId`, which labels the dialog, and Enter on one of its quiet
 * buttons sends `pressedEnterOnQuiet`.
 */
export const sheetParts = <M>(titleId: string, pressedEnterOnQuiet: NoInfer<M>) => {
	const Title = (h: Html.H<M>, title: string) => h.h1.class("arc-title").attr("id", titleId).children(title)

	const Heading = (h: Html.H<M>, title: string, detail: string) => [
		Title(h, title),
		h.p.class("arc-detail").children(detail),
	]

	/**
	 * A button that closes the sheet without importing. Enter is the cedar button wherever the keyboard
	 * is, except on one of these: there it presses the button it is on.
	 */
	const Quiet = (h: Html.H<M>, label: string) =>
		h.button
			.class("arc-button")
			.attr("type", "button")
			.on("keydown", ({ key }) => (key === "Enter" ? pressedEnterOnQuiet : undefined), {
				preventDefault: true,
			})
			.children(label)

	/** While the shell looks: the heading, bones where the cards will be, and Not Now. */
	const Scanning = (h: Html.H<M>, title: string, detail: string, tallFirst: boolean, notNow: M) => [
		h.header.class("arc-header").children(Emblem(h, false), Heading(h, title, detail)),
		h.div
			.class("arc-list arc-skeleton")
			.attr("aria-hidden", "true")
			.children(
				h.span.class("arc-bone", tallFirst && "tall"),
				h.span.class("arc-bone"),
				h.span.class("arc-bone"),
			),
		h.footer
			.class("arc-footer")
			.children(h.span.class("arc-note"), Quiet(h, "Not Now").on("click", notNow)),
	]

	/**
	 * The sheet, as a dialog over a scrim on its layer: what the caller adds goes in the sheet, after its
	 * glow, whose four colours are `glow`. The class names the stage, so the sheet sizes to it, and
	 * `leaving` sinks it away. A press on the scrim sends `pressedOutside`.
	 */
	const Sheet = (
		h: Html.H<M>,
		sheet: {
			readonly ref: Renderer.Ref<HTMLDivElement>
			readonly stage: string
			readonly leaving: boolean
			readonly importing: boolean
			readonly glow: ReadonlyArray<string>
			readonly pressedOutside: M
		},
	) =>
		h.div
			.ref(sheet.ref)
			.class("arc-sheet", `arc-${sheet.stage.toLowerCase()}`, sheet.importing && "importing")
			.attrs({ role: "dialog", "aria-modal": "true", "aria-labelledby": titleId, tabindex: "-1" })
			.style({
				"--arc-glow-1": sheet.glow[0],
				"--arc-glow-2": sheet.glow[1],
				"--arc-glow-3": sheet.glow[2],
				"--arc-glow-4": sheet.glow[3],
			})
			.children(h.span.class("arc-glow").attr("aria-hidden", "true"))
			.forward((dialog) =>
				h.div
					.class("arc-layer", sheet.leaving && "leaving")
					.children(h.div.class("arc-scrim").on("pointerdown", sheet.pressedOutside), dialog),
			)

	return { Title, Heading, Quiet, Scanning, Sheet }
}

/** The layer with nothing on it, while the sheet is closed and done leaving. */
export const EmptyLayer = <M>(h: Html.H<M>) => h.div.class("arc-layer")
