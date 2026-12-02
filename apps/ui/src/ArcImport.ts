/**
 * The sheet that brings Arc over: its Favorites, the pinned tabs of the spaces the user picks, its
 * sign-ins (cookies) and its extensions. It is drawn in the overlay's view, over the page (`apps/shell/src/browser.ts`), while
 * `BrowserState.overlay` is `ArcImport`, and `BrowserState.arcImport` says how far the import is. The
 * shell reads Arc and does the importing, so the sheet only keeps what was left unticked.
 *
 * The glow behind its heading is made of the colours of the spaces that are coming along, so unticking a
 * space takes its colour out of the sheet.
 *
 * Closed, it sinks away before it goes, as the other overlays do (`SiteControls.ts`): it keeps drawing
 * what it last showed, with `leaving` on its layer, and then tells the shell the overlay's view can go.
 */
import {
	ArcImport as ArcImportStage,
	type ArcExtension,
	type ArcImportStep,
	type ArcItem,
	type ArcLibrary,
	type ArcSelection,
	type ArcSpace,
	BrowserState,
	ShellCommand,
} from "@bark/protocol"
import { Command, Component, Subscription, UiSchema } from "@effect/ui"
import { Html, HtmlCommand, HtmlSubscription } from "@effect/ui/html"
import { Effect, Layer, Schema, Stream } from "effect"
import { Icon, Mark } from "./Icon.ts"
import { send, SendShellCommand } from "./SendShellCommand.ts"
import { ShellBridge } from "./ShellBridge.ts"

const ArcImportMessage = UiSchema.TaggedEnum({
	ChangedBrowserState: { state: BrowserState },
	ClickedFavorites: {},
	ClickedSpace: { id: Schema.String },
	ClickedSignIns: {},
	ClickedExtensions: {},
	ClickedExtension: { id: Schema.String },
	ClickedHide: {},
	ClickedImport: {},
	ClickedNotNow: {},
	ClickedTryAgain: {},
	ClickedClose: {},
	ClickedDone: {},
	PressedEnterOnQuietButton: {},
	PressedEnter: {},
	PressedEscape: {},
	PressedOutside: {},
	CompletedWaitForExit: {},
})

const ArcImportModel = Schema.Struct({
	browser: Schema.NullOr(BrowserState),
	/** What the sheet showed when it closed, which it keeps showing while it animates away. */
	leaving: Schema.NullOr(BrowserState),
	/** Everything comes along unless it is unticked, so the sheet keeps what was: whether the Favorites were, */
	leftFavorites: Schema.Boolean,
	/** and the ids of the spaces that were. */
	leftSpaces: Schema.Array(Schema.String),
	/** whether the sign-ins were, and the ids of the extensions that were. */
	leftCookies: Schema.Boolean,
	leftExtensions: Schema.Array(Schema.String),
	/** Import was pressed and the shell has not said it started yet. */
	importing: Schema.Boolean,
})
type ArcImportModel = typeof ArcImportModel.Type

const ArcImportDef = Html.component({
	name: "ArcImport",
	model: ArcImportModel,
	message: ArcImportMessage,
})

type H = Component.Helper<typeof ArcImportDef>

/**
 * The sheet has the keyboard whenever it shows something new, as a dialog does, rather than one of its
 * buttons: Enter and Escape are heard on the document, and Tab goes on to the first thing in it.
 */
const Sheet = Html.ref("ArcImport.sheet", "div")
const silent = () => Component.noop
const focusSheet = HtmlCommand.focus(Sheet, silent)

/** How long the exit takes: `.arc-layer.leaving` in `styles.css` is done a frame before this is. */
class WaitForExit extends Command.Service<WaitForExit>()("arc/WaitForExit", {
	args: {},
	success: ArcImportMessage,
	// Closed, opened and closed again within one exit, only the last close's wait ends it.
	mode: "switch",
}) {
	static readonly layer = this.toLayer(
		Effect.succeed(() =>
			Effect.sleep("170 millis").pipe(Effect.as(ArcImportMessage.CompletedWaitForExit())),
		),
	)
}

const close = send(ShellCommand.cases.CloseOverlay.make({}))
const finishExit = send(ShellCommand.cases.FinishedOverlayExit.make({}))

const isOpen = (browser: BrowserState | null): browser is BrowserState =>
	browser?.overlay?._tag === "ArcImport"

/** How far the import is. The shell opens the sheet as it starts reading Arc, so no word yet is that. */
const stageOf = (browser: BrowserState): ArcImportStage =>
	browser.arcImport ?? ArcImportStage.cases.Scanning.make({})

const libraryOf = (browser: BrowserState | null): ArcLibrary | null =>
	browser?.arcImport?._tag === "Ready" ? browser.arcImport.library : null

/** The extensions Bark does not have yet, which are the ones there is a choice about. */
const installableOf = (library: ArcLibrary) => library.extensions.filter((extension) => !extension.installed)

/** Arc's sign-ins, when it has any Bark could read. */
const signInsOf = (library: ArcLibrary) =>
	library.cookies !== null && library.cookies.count > 0 ? library.cookies : null

/**
 * What Import sends: a space with nothing pinned has nothing to bring, ticked or not, nor do cookies Arc
 * does not have or an extension Bark has already.
 */
const selectionOf = (model: ArcImportModel, library: ArcLibrary): ArcSelection => ({
	favorites: !model.leftFavorites && library.favorites.length > 0,
	spaceIds: library.spaces
		.filter((space) => space.pinned.length > 0 && !model.leftSpaces.includes(space.id))
		.map((space) => space.id),
	cookies: !model.leftCookies && signInsOf(library) !== null,
	extensionIds: installableOf(library)
		.filter((extension) => !model.leftExtensions.includes(extension.id))
		.map((extension) => extension.id),
})

/** Arc is there, with nothing in it that Bark could bring over. */
const isEmpty = (library: ArcLibrary) =>
	library.favorites.length === 0 &&
	library.spaces.every((space) => space.pinned.length === 0) &&
	signInsOf(library) === null &&
	installableOf(library).length === 0

const tabCountOf = (selection: ArcSelection, library: ArcLibrary) =>
	(selection.favorites ? library.favorites.length : 0) +
	library.spaces
		.filter((space) => selection.spaceIds.includes(space.id))
		.reduce((count, space) => count + space.pinned.length, 0)

const isNothing = (selection: ArcSelection, library: ArcLibrary) =>
	tabCountOf(selection, library) === 0 && !selection.cookies && selection.extensionIds.length === 0

const numeral = (count: number) => count.toLocaleString("en-US")

const plural = (count: number, one: string, many: string) => `${numeral(count)} ${count === 1 ? one : many}`

/** "a", "a & b", "a, b & c": what the cedar button and the summary list. */
const listOf = (parts: ReadonlyArray<string>, last: string) =>
	parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")}${last}${parts.at(-1) ?? ""}`

/** What the cedar button says it will do: "Import 54 Tabs, 4 Extensions & Sign-ins". */
const importLabelOf = (selection: ArcSelection, library: ArcLibrary) => {
	const tabs = tabCountOf(selection, library)
	const extensions = selection.extensionIds.length
	const parts = [
		tabs > 0 ? plural(tabs, "Tab", "Tabs") : "",
		extensions > 0 ? plural(extensions, "Extension", "Extensions") : "",
		selection.cookies ? "Sign-ins" : "",
	].filter((part) => part !== "")
	return parts.length === 0 ? "Nothing Picked" : `Import ${listOf(parts, " & ")}`
}

/** The folders a space's pinned tabs sit in, nested ones included. */
const folderCountOf = (space: ArcSpace) => {
	const paths = new Set<string>()
	for (const item of space.pinned) {
		item.folders.forEach((_, depth) => paths.add(item.folders.slice(0, depth + 1).join("\n")))
	}
	return paths.size
}

const HEX_COLOR = /^#[0-9a-f]{6}$/i
/** Bark's own cedar and amber, which fill in wherever Arc gives no colour. */
const BARK_COLORS = ["#c2542d", "#f2a541", "#e9895f", "#f6c98a"]
const DARK_INK = "#2c1a11"
const LIGHT_INK = "#ffffff"

/** How light a `#rrggbb` reads, from 0 to 1. */
const lightnessOf = (hex: string) => {
	const channel = (at: number) => Number.parseInt(hex.slice(at, at + 2), 16) / 255
	return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5)
}

const hashOf = (text: string) =>
	Array.from(text).reduce((hash, char) => (hash * 31 + (char.codePointAt(0) ?? 0)) % 360, 7)

interface SpaceColors {
	/** The gradient's two ends. */
	readonly from: string
	readonly to: string
	/** What reads on that gradient: the monogram and the tick. */
	readonly ink: string
}

/**
 * The space's own theme, as Arc's space switcher shows it. A space Arc gives no colour for gets one
 * made from its name, so two unthemed spaces are still told apart.
 */
const colorsOf = (space: ArcSpace): SpaceColors => {
	const colors = space.colors.filter((color) => HEX_COLOR.test(color))
	const from = colors[0]
	if (from === undefined) {
		const hue = hashOf(space.title)
		return { from: `hsl(${hue} 58% 56%)`, to: `hsl(${(hue + 42) % 360} 68% 66%)`, ink: LIGHT_INK }
	}
	const to = colors.at(-1) ?? from
	return { from, to, ink: (lightnessOf(from) + lightnessOf(to)) / 2 > 0.62 ? DARK_INK : LIGHT_INK }
}

/** The four colours of the glow: those of the spaces coming along, then Bark's own. */
const glowOf = (model: ArcImportModel, library: ArcLibrary | null) => {
	const chosen =
		library === null
			? []
			: library.spaces
					.filter((space) => space.pinned.length > 0 && !model.leftSpaces.includes(space.id))
					.flatMap((space) => space.colors.filter((color) => HEX_COLOR.test(color)).slice(0, 2))
	return [...new Set(chosen), ...BARK_COLORS].slice(0, 4)
}

/** What stands in for a missing favicon or emoji: the first letter or digit of the name. */
const initialOf = (text: string) => /[\p{L}\p{N}]/u.exec(text)?.[0]?.toUpperCase()

const hostOf = (url: string) => /^[a-z][a-z0-9+.-]*:\/\/(?:www\.)?([^/:?#]+)/i.exec(url)?.[1] ?? ""

/** A tab as a little tile: its favicon, or its initial while Arc has no icon for it. */
const Tile = (h: H, item: ArcItem) =>
	h.span
		.key(item.id)
		.class("arc-tile")
		.children(
			item.favicon === null
				? h.span
						.class("arc-tile-letter")
						.children(initialOf(item.title) ?? initialOf(hostOf(item.url)) ?? "·")
				: h.img.attrs({ src: item.favicon, alt: "", draggable: "false" }),
		)

/** The first `limit` tabs as tiles, and how many more there are. */
const Tiles = (h: H, items: ReadonlyArray<ArcItem>, limit: number) => {
	// The count takes a tile's place, so a row that would end in "+1" shows that tab instead.
	const shown = items.length > limit ? items.slice(0, limit - 1) : items
	return h.span
		.class("arc-tiles")
		.attr("aria-hidden", "true")
		.children(
			shown.map((item) => Tile(h, item)),
			items.length > shown.length &&
				h.span.class("arc-more").children(`+${items.length - shown.length}`),
		)
}

/** A card's tick: a dash while only some of what is in the card comes along. */
const Tick = (h: H, some = false) => h.span.class("arc-tick").children(Icon(h, some ? "minus" : "check"))

const FAVORITE_TILES = 12
const SPACE_TILES = 5

const FavoritesCard = (h: H, model: ArcImportModel, favorites: ReadonlyArray<ArcItem>) =>
	h.button
		.key("favorites")
		.class("arc-card arc-favorites")
		.attrs({ type: "button", "aria-pressed": String(!model.leftFavorites) })
		.style({ "--arc-from": "var(--cedar)", "--arc-to": "var(--amber)", "--arc-ink": LIGHT_INK })
		.on("click", ArcImportMessage.ClickedFavorites())
		.children(
			h.span.class("arc-swatch").children(Icon(h, "star")),
			h.span
				.class("arc-card-text")
				.children(
					h.span.class("arc-card-title").children("Favorites"),
					h.span.class("arc-card-meta").children(plural(favorites.length, "tab", "tabs")),
				),
			Tick(h),
			Tiles(h, favorites, FAVORITE_TILES),
		)

const SpaceCard = (h: H, model: ArcImportModel, space: ArcSpace, index: number) => {
	const empty = space.pinned.length === 0
	const colors = colorsOf(space)
	const folders = folderCountOf(space)
	return h.button
		.key(space.id)
		.class("arc-card arc-space")
		.attrs({
			type: "button",
			"aria-pressed": String(!empty && !model.leftSpaces.includes(space.id)),
			title: space.title,
		})
		.disabled(empty)
		.style({
			"--arc-from": colors.from,
			"--arc-to": colors.to,
			"--arc-ink": colors.ink,
			"--arc-index": String(Math.min(index, 10)),
		})
		.on("click", ArcImportMessage.ClickedSpace({ id: space.id }))
		.children(
			h.span
				.class("arc-swatch", space.icon === null && "monogram")
				.attr("aria-hidden", "true")
				.children(space.icon ?? initialOf(space.title) ?? "·"),
			h.span
				.class("arc-card-text")
				.children(
					h.span.class("arc-card-title").children(space.title),
					h.span
						.class("arc-card-meta")
						.children(
							empty
								? "Nothing pinned"
								: [
										plural(space.pinned.length, "pinned tab", "pinned tabs"),
										folders > 0 && ` · ${plural(folders, "folder", "folders")}`,
									],
						),
				),
			Tiles(h, space.pinned, SPACE_TILES),
			Tick(h),
		)
}

const SignInsCard = (h: H, model: ArcImportModel, sites: number) =>
	h.button
		.key("sign-ins")
		.class("arc-card arc-signins")
		.attrs({ type: "button", "aria-pressed": String(!model.leftCookies) })
		.style({ "--arc-from": "#2f8f7b", "--arc-to": "#8fd0a2", "--arc-ink": LIGHT_INK })
		.on("click", ArcImportMessage.ClickedSignIns())
		.children(
			h.span.class("arc-swatch").children(Icon(h, "key")),
			h.span
				.class("arc-card-text")
				.children(
					h.span.class("arc-card-title").children("Sign-ins"),
					h.span
						.class("arc-card-meta")
						.children(`Stay signed in to ${plural(sites, "site", "sites")}`),
				),
			Tick(h),
			h.span
				.class("arc-privacy")
				.children(Icon(h, "lock"), "Cookies are decrypted on this Mac and never leave it."),
		)

/** One extension: its icon on a tile and its name. One Bark already has is shown as done. */
const ExtensionChip = (h: H, model: ArcImportModel, extension: ArcExtension) => {
	const on = !extension.installed && !model.leftExtensions.includes(extension.id)
	return h.button
		.key(extension.id)
		.class("arc-chip", extension.installed && "installed", !extension.installed && !on && "off")
		.attrs({
			type: "button",
			"aria-pressed": extension.installed ? undefined : String(on),
			"aria-label": extension.installed ? `${extension.name}, already in Bark` : extension.name,
			title: extension.installed ? `${extension.name} is already in Bark` : extension.name,
		})
		.disabled(extension.installed)
		.on("click", ArcImportMessage.ClickedExtension({ id: extension.id }))
		.children(
			h.span
				.class("arc-tile")
				.children(
					extension.icon === null
						? h.span.class("arc-tile-letter").children(initialOf(extension.name) ?? "·")
						: h.img.attrs({ src: extension.icon, alt: "", draggable: "false" }),
				),
			h.span.class("arc-chip-name").children(extension.name),
			h.span.class("arc-chip-mark").attr("aria-hidden", "true").children(Icon(h, "check")),
		)
}

/**
 * The extensions: the card's head ticks them all or none, and each has a tick of its own under it. A
 * button cannot hold buttons, so this card is a box around its head rather than one button.
 */
const ExtensionsCard = (h: H, model: ArcImportModel, extensions: ReadonlyArray<ArcExtension>) => {
	const open = extensions.filter((extension) => !extension.installed)
	const chosen = open.filter((extension) => !model.leftExtensions.includes(extension.id))
	const installed = extensions.length - open.length
	const pressed = chosen.length === 0 ? "false" : chosen.length === open.length ? "true" : "mixed"
	return h.div
		.key("extensions")
		.class("arc-card arc-extensions", pressed === "false" && open.length > 0 && "off")
		.style({ "--arc-from": "#5867d8", "--arc-to": "#a48df0", "--arc-ink": LIGHT_INK })
		.children(
			h.button
				.class("arc-card-head")
				.attrs({ type: "button", "aria-pressed": open.length === 0 ? undefined : pressed })
				.disabled(open.length === 0)
				.on("click", ArcImportMessage.ClickedExtensions())
				.children(
					h.span.class("arc-swatch").children(Icon(h, "puzzle")),
					h.span
						.class("arc-card-text")
						.children(
							h.span.class("arc-card-title").children("Extensions"),
							h.span
								.class("arc-card-meta")
								.children(
									open.length === 0
										? "All already in Bark"
										: [
												pressed === "mixed"
													? `${chosen.length} of ${plural(open.length, "extension", "extensions")}`
													: `${plural(open.length, "extension", "extensions")} from the Chrome Web Store`,
												installed > 0 &&
													pressed === "mixed" &&
													` · ${installed} already in Bark`,
											],
								),
						),
					Tick(h, pressed === "mixed"),
				),
			h.div
				.class("arc-chips")
				.attrs({ role: "group", "aria-label": "Extensions" })
				.children(extensions.map((extension) => ExtensionChip(h, model, extension))),
		)
}

const Heading = (h: H, title: string, detail: string) => [
	h.h1.class("arc-title").attr("id", "arc-title").children(title),
	h.p.class("arc-detail").children(detail),
]

/** Bark's mark on a tile of its own, as the tabs sit on theirs: it turns into a tick once the tabs are over. */
const Emblem = (h: H, done: boolean) =>
	h.span
		.class("arc-emblem", done && "done")
		.attr("aria-hidden", "true")
		.children(done ? Icon(h, "check") : Mark(h))

/**
 * A button that closes the sheet without importing. Enter is the cedar button wherever the keyboard is,
 * except on one of these: there it presses the button it is on.
 */
const Quiet = (h: H, label: string) =>
	h.button
		.class("arc-button")
		.attr("type", "button")
		.on(
			"keydown",
			({ key }) => (key === "Enter" ? ArcImportMessage.PressedEnterOnQuietButton() : undefined),
			{ preventDefault: true },
		)
		.children(label)

const Primary = (h: H, label: string) =>
	h.button
		.class("arc-button primary")
		.attr("type", "button")
		.children(h.span.children(label), h.kbd.attr("aria-hidden", "true").children("↵"))

const Scanning = (h: H) => [
	h.header
		.class("arc-header")
		.children(
			Emblem(h, false),
			Heading(
				h,
				"Looking through Arc…",
				"Finding your Favorites, pinned tabs, sign-ins and extensions.",
			),
		),
	h.div
		.class("arc-list arc-skeleton")
		.attr("aria-hidden", "true")
		.children(h.span.class("arc-bone tall"), h.span.class("arc-bone"), h.span.class("arc-bone")),
	h.footer
		.class("arc-footer")
		.children(
			h.span.class("arc-note"),
			Quiet(h, "Not Now").on("click", ArcImportMessage.ClickedNotNow()),
		),
]

const Ready = (h: H, model: ArcImportModel, library: ArcLibrary) => {
	const selection = selectionOf(model, library)
	const nothing = isEmpty(library)
	const signIns = signInsOf(library)
	return [
		h.header
			.class("arc-header")
			.children(
				Emblem(h, false),
				nothing
					? Heading(
							h,
							"Arc has nothing to bring",
							"There is nothing in Arc that Bark doesn’t have already.",
						)
					: Heading(h, "Bring Arc with you", "Pick what comes along. Arc stays exactly as it is."),
			),
		h.div
			.class("arc-list")
			.attrs({ role: "group", "aria-label": "What to bring over" })
			.children(
				library.favorites.length > 0 && FavoritesCard(h, model, library.favorites),
				library.spaces.length > 0 && h.h2.key("spaces").class("arc-label").children("Spaces"),
				library.spaces.map((space, index) => SpaceCard(h, model, space, index)),
				(signIns !== null || library.extensions.length > 0) &&
					h.h2.key("profile").class("arc-label").children("Also from Arc"),
				signIns !== null && SignInsCard(h, model, signIns.sites),
				library.extensions.length > 0 && ExtensionsCard(h, model, library.extensions),
			),
		h.footer.class("arc-footer").children(
			h.span.class("arc-note"),
			Quiet(h, nothing ? "Close" : "Not Now").on("click", ArcImportMessage.ClickedNotNow()),
			!nothing &&
				Primary(h, model.importing ? "Importing…" : importLabelOf(selection, library))
					.attr("aria-disabled", String(isNothing(selection, library) || model.importing))
					.on("click", ArcImportMessage.ClickedImport()),
		),
	]
}

const STEP_LINES = {
	Cookies: "Bringing your sign-ins over…",
	Extensions: "Installing extensions from the Chrome Web Store…",
	Tabs: "Opening your tabs…",
} satisfies Record<ArcImportStep, string>

/** The import under way: the shell does it, and keeps at it if the sheet is hidden meanwhile. */
const Importing = (h: H, step: ArcImportStep, finished: number, total: number) => {
	const fraction = total > 0 ? Math.min(1, Math.max(0, finished / total)) : 0
	return [
		h.header
			.class("arc-header")
			.children(
				Emblem(h, false),
				Heading(h, "Moving you in…", "Bringing everything over. This can take a little while."),
			),
		h.div.class("arc-progress").children(
			h.div
				.class("arc-bar")
				.attrs({
					role: "progressbar",
					"aria-label": "Import progress",
					"aria-valuemin": "0",
					"aria-valuemax": String(total),
					"aria-valuenow": String(finished),
				})
				.children(
					// A sliver from the start, so the bar reads as one before the first step is done.
					h.span.class("arc-bar-fill").style({
						transform: `translateX(${(Math.max(fraction, 0.04) - 1) * 100}%)`,
					}),
				),
			h.p
				.class("arc-step")
				.attr("aria-live", "polite")
				.children(
					h.span.children(STEP_LINES[step]),
					total > 0 &&
						h.span
							.class("arc-step-count")
							.children(`${Math.min(finished + 1, total)} of ${total}`),
				),
			step === "Cookies" &&
				h.p
					.class("arc-keychain")
					.children(
						Icon(h, "lock"),
						h.span.children(
							"macOS may ask to let Bark use ",
							h.strong.children("“Arc Safe Storage”"),
							" from your Keychain. It’s fine to allow it: that is the key to Arc’s sign-ins, and they stay on this Mac.",
						),
					),
		),
		h.footer
			.class("arc-footer")
			.children(
				h.span.class("arc-note").children("Hide this if you like. The import keeps going."),
				Quiet(h, "Hide").on("click", ArcImportMessage.ClickedHide()),
			),
	]
}

const NotFound = (h: H) => [
	h.header
		.class("arc-header")
		.children(
			Emblem(h, false),
			Heading(
				h,
				"Arc isn’t on this Mac",
				"Bark looked for Arc’s sidebar and didn’t find one. If you use Arc on another Mac, open Bark there to bring it over.",
			),
		),
	h.footer
		.class("arc-footer")
		.children(h.span.class("arc-note"), Primary(h, "Close").on("click", ArcImportMessage.ClickedClose())),
]

const Failed = (h: H, reason: string) => [
	h.header
		.class("arc-header")
		.children(
			Emblem(h, false),
			Heading(
				h,
				"Couldn’t read Arc’s sidebar",
				"Nothing was brought over, and nothing changed in Arc.",
			),
			h.p.class("arc-reason").children(reason),
		),
	h.footer
		.class("arc-footer")
		.children(
			h.span.class("arc-note"),
			Quiet(h, "Close").on("click", ArcImportMessage.ClickedClose()),
			Primary(h, "Try Again").on("click", ArcImportMessage.ClickedTryAgain()),
		),
]

const Count = (h: H, count: number, one: string, many: string) =>
	h.span.children(h.strong.children(numeral(count)), ` ${count === 1 ? one : many}`)

type DoneStage = Extract<ArcImportStage, { readonly _tag: "Done" }>

const Done = (h: H, done: DoneStage) => {
	const { favorites, pinned, skipped, cookies, extensions, problems } = done
	const parts = [
		favorites > 0 && Count(h, favorites, "favorite", "favorites"),
		pinned > 0 && Count(h, pinned, "pinned tab", "pinned tabs"),
		extensions > 0 && Count(h, extensions, "extension", "extensions"),
		cookies > 0 && Count(h, cookies, "cookie", "cookies"),
	].filter((part) => part !== false)
	const brought = parts.length > 0
	const troubled = problems.length > 0
	return [
		h.header.class("arc-header").children(
			Emblem(h, brought),
			h.h1
				.class("arc-title")
				.attr("id", "arc-title")
				.children(
					brought
						? troubled
							? "You’re mostly moved in"
							: "You’re moved in"
						: troubled
							? "Nothing came over"
							: "Already here",
				),
			h.p
				.class("arc-detail arc-summary")
				.children(
					brought
						? [
								"Brought over ",
								...parts.flatMap((part, index) =>
									index === 0
										? [part]
										: [index === parts.length - 1 ? " and " : ", ", part],
								),
								".",
							]
						: troubled
							? "Nothing was added to Bark."
							: "Everything you picked was already in Bark, so nothing was added.",
				),
			skipped > 0 &&
				h.p
					.class("arc-skipped")
					.children(
						skipped === 1
							? "1 tab was already in Bark and was left as it is."
							: `${numeral(skipped)} tabs were already in Bark and were left as they are.`,
					),
			troubled &&
				h.div
					.class("arc-problems")
					.children(
						h.h2.children(
							problems.length === 1
								? "One thing didn’t make it"
								: "A few things didn’t make it",
						),
						h.ul.children(
							problems.map((problem, index) => h.li.key(String(index)).children(problem)),
						),
					),
		),
		h.footer
			.class("arc-footer")
			.children(
				h.span.class("arc-note"),
				Primary(h, "Done").on("click", ArcImportMessage.ClickedDone()),
			),
	]
}

const changedBrowserState = ArcImportDef.update("ChangedBrowserState", ($, { state }) => {
	const before = $.model.browser
	if (!isOpen(state)) {
		return isOpen(before)
			? $.evolve({ browser: state, leaving: before }).run(WaitForExit.make({}))
			: $.evolve({ browser: state })
	}
	// Opened, or opened again mid-exit, which turns the exit around: everything is ticked again.
	if (!isOpen(before)) {
		return $.evolve({
			browser: state,
			leaving: null,
			leftFavorites: false,
			leftSpaces: [],
			leftCookies: false,
			leftExtensions: [],
			importing: false,
		}).run(focusSheet)
	}
	const stage = stageOf(state)
	const shown = stageOf(before)
	if (stage._tag === shown._tag) {
		// The Keychain's note goes with the cookies' step, and the sheet closes up over it rather than jumping.
		return stage._tag === "Importing" && shown._tag === "Importing" && stage.step !== shown.step
			? $.evolve({ browser: state }).viewTransition(["arc"])
			: $.evolve({ browser: state })
	}
	// The sheet grows or shrinks to what it shows next rather than jumping (`arc` in `styles.css`).
	return $.evolve({ browser: state, importing: false }).viewTransition(["arc"]).run(focusSheet)
})

/** What Import would send now, or `null` while there is nothing to send or it was sent already. */
const pendingSelectionOf = (model: ArcImportModel): ArcSelection | null => {
	const library = libraryOf(model.browser)
	if (library === null || model.importing) return null
	const selection = selectionOf(model, library)
	return isNothing(selection, library) ? null : selection
}

const importFromArc = (selection: ArcSelection) => send(ShellCommand.cases.ImportFromArc.make({ selection }))

const ArcImportNoDeps = ArcImportDef.make({
	init: () => ({
		browser: null,
		leaving: null,
		leftFavorites: false,
		leftSpaces: [],
		leftCookies: false,
		leftExtensions: [],
		importing: false,
	}),
	update: {
		ChangedBrowserState: changedBrowserState,
		ClickedFavorites: ($) => ($.model.importing ? $.model : $.evolve({ leftFavorites: (left) => !left })),
		ClickedSpace: ($, { id }) =>
			$.model.importing
				? $.model
				: $.evolve({
						leftSpaces: (left) =>
							left.includes(id) ? left.filter((each) => each !== id) : [...left, id],
					}),
		ClickedSignIns: ($) => ($.model.importing ? $.model : $.evolve({ leftCookies: (left) => !left })),
		ClickedExtensions: ($) => {
			const library = libraryOf($.model.browser)
			if (library === null || $.model.importing) return $.model
			const ids = installableOf(library).map((extension) => extension.id)
			// All of them ticked, the head unticks them all; with any unticked, it ticks them all.
			return $.evolve({
				leftExtensions: (left) => (ids.some((id) => left.includes(id)) ? [] : ids),
			})
		},
		ClickedExtension: ($, { id }) =>
			$.model.importing
				? $.model
				: $.evolve({
						leftExtensions: (left) =>
							left.includes(id) ? left.filter((each) => each !== id) : [...left, id],
					}),
		// The shell goes on importing with the sheet closed, and shows where it got to when it is opened again.
		ClickedHide: ($) => $.run(close),
		ClickedImport: ($) => {
			const selection = pendingSelectionOf($.model)
			return selection === null ? $.model : $.evolve({ importing: true }).run(importFromArc(selection))
		},
		ClickedNotNow: ($) => $.run(close),
		PressedEnterOnQuietButton: ($) => $.run(close),
		ClickedTryAgain: ($) => $.run(send(ShellCommand.cases.OpenArcImport.make({}))),
		ClickedClose: ($) => $.run(close),
		ClickedDone: ($) => $.run(close),
		PressedEnter: ($) => {
			if (!isOpen($.model.browser)) return $.model
			const selection = pendingSelectionOf($.model)
			return ArcImportStage.match(stageOf($.model.browser), {
				Scanning: () => $.model,
				Ready: ({ library }) =>
					isEmpty(library)
						? $.run(close)
						: selection === null
							? $.model
							: $.evolve({ importing: true }).run(importFromArc(selection)),
				Importing: () => $.model,
				NotFound: () => $.run(close),
				Failed: () => $.run(send(ShellCommand.cases.OpenArcImport.make({}))),
				Done: () => $.run(close),
			})
		},
		PressedEscape: ($) => $.run(close),
		PressedOutside: ($) => {
			if (isOpen($.model.browser)) return $.run(close)
			// A press while it animates away is meant for the page: the exit ends now, so the next one lands.
			return $.model.leaving === null ? $.model : $.evolve({ leaving: null }).run(finishExit)
		},
		CompletedWaitForExit: ($) =>
			$.model.leaving === null ? $.model : $.evolve({ leaving: null }).run(finishExit),
	},
	subscriptions: ({ model }) => [
		Subscription.make(
			"browserState",
			Stream.unwrap(ShellBridge.useSync((bridge) => bridge.states)).pipe(
				Stream.map((state) => ArcImportMessage.ChangedBrowserState({ state })),
			),
		),
		isOpen(model.browser) &&
			HtmlSubscription.onDocument(
				"keydown",
				({ key, defaultPrevented, repeat }) => {
					if (key === "Escape") return ArcImportMessage.PressedEscape()
					// Cancelled, so the focused button took it and keeps it from pressing that button too.
					return key === "Enter" && !defaultPrevented && !repeat
						? ArcImportMessage.PressedEnter()
						: undefined
				},
				{ preventDefault: true },
			),
	],
	view: (h, model) => {
		const leaving = !isOpen(model.browser)
		const browser = leaving ? model.leaving : model.browser
		if (!isOpen(browser)) return h.div.class("arc-layer")
		const stage = stageOf(browser)
		const [first, second, third, fourth] = glowOf(model, libraryOf(browser))
		return h.div.class("arc-layer", leaving && "leaving").children(
			h.div.class("arc-scrim").on("pointerdown", ArcImportMessage.PressedOutside()),
			h.div
				.ref(Sheet)
				.class("arc-sheet", `arc-${stage._tag.toLowerCase()}`, model.importing && "importing")
				.attrs({
					role: "dialog",
					"aria-modal": "true",
					"aria-labelledby": "arc-title",
					tabindex: "-1",
				})
				.style({
					"--arc-glow-1": first,
					"--arc-glow-2": second,
					"--arc-glow-3": third,
					"--arc-glow-4": fourth,
				})
				.children(
					h.span.class("arc-glow").attr("aria-hidden", "true"),
					ArcImportStage.match(stage, {
						Scanning: () => Scanning(h),
						Ready: ({ library }) => Ready(h, model, library),
						Importing: ({ step, finished, total }) => Importing(h, step, finished, total),
						NotFound: () => NotFound(h),
						Failed: ({ reason }) => Failed(h, reason),
						Done: (done) => Done(h, done),
					}),
				),
		)
	},
})

export const ArcImport = ArcImportNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(WaitForExit.layer, SendShellCommand.layer).pipe(Layer.provideMerge(ShellBridge.layer)),
	),
)
