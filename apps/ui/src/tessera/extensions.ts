/**
 * Bark's own pieces in a Tessera screen (`h.extension`): a Bark glyph, a page's favicon, a mod's frame,
 * the Bark mark, a profile's mark, a tinted settings tile, a theme swatch and a window layout preview.
 * Each is declared once, with its props, and drawn here as the parts Bark's hosts already know (`Icon.ts`,
 * `app/Widget.ts`), so Rune draws them natively and the mod host finds its frames.
 */
import { ProfileIcon } from "@bark/protocol"
import type { View } from "@effect/ui"
import { UI } from "@mapletechlabs/tessera/ui"
import { Schema } from "effect"
import { NativeClass, DRAG_HANDLE, nativeAttributes } from "../native-contract.ts"
import { firstGlyph } from "../tabs.ts"
import { chromeBarExtensions } from "./chrome-bars.ts"
import { chromePageExtensions } from "./chrome-page.ts"
import { chromeShellExtensions } from "./chrome-shell.ts"
import { chromeTabExtensions } from "./chrome-tabs.ts"
import { importExtensions } from "./imports.ts"
import { mediaExtensions } from "./media.ts"
import { overlayExtensions } from "./overlays.ts"
import { panelExtensions } from "./panels.ts"
import { welcomeExtensions } from "./welcome.ts"
import type { Kit } from "./primitives.ts"

/** A Bark glyph by name (`Icon.ts`'s `Glyph`): the browser's actions have glyphs Tessera's set lacks. */
export const Glyph = UI.extension({
	name: "bark.glyph",
	props: Schema.Struct({ name: Schema.String }),
	platforms: ["web"],
})

/** A page's favicon, or its title's first letter on a tile while it has none. */
export const Favicon = UI.extension({
	name: "bark.favicon",
	props: Schema.Struct({ title: Schema.String, favicon: Schema.NullOr(Schema.String) }),
	platforms: ["web"],
})

/** Where a mod's view is drawn: its frame, which the mod host fills (`rune/Widgets.ts`). */
export const ModFrame = UI.extension({
	name: "bark.modFrame",
	props: Schema.Struct({
		mod: Schema.String,
		profile: Schema.String,
		surface: Schema.String,
		command: Schema.String,
		height: Schema.Union([Schema.Finite, Schema.Literal("window")]),
		width: Schema.optional(Schema.Finite),
	}),
	platforms: ["web"],
})

/** Bark's app mark (`Icon.ts`'s `Mark`), optionally on its cedar/amber badge tile. */
export const BarkMark = UI.extension({
	name: "bark.mark",
	props: Schema.Struct({ surface: Schema.optional(Schema.Literals(["nav", "about"])) }),
	platforms: ["web"],
})

/** A profile's mark: its glyph or emoji, or the Private glyph for the Private profile. */
export const ProfileMarkExt = UI.extension({
	name: "bark.profileMark",
	props: Schema.Struct({
		icon: ProfileIcon,
		private: Schema.Boolean,
		themeId: Schema.optional(Schema.String),
	}),
	platforms: ["web"],
})

/** A theme's gradient swatch, painted by Rune from `state.themes` using `data-theme`. */
export const ThemeSwatch = UI.extension({
	name: "bark.themeSwatch",
	props: Schema.Struct({ themeId: Schema.String }),
	platforms: ["web"],
})

/** A System Settings style tinted gradient tile holding a glyph or a mod's initial letter. */
export const BarkTile = UI.extension({
	name: "bark.tile",
	props: Schema.Struct({
		tint: Schema.String,
		glyph: Schema.optional(Schema.String),
		letter: Schema.optional(Schema.String),
		large: Schema.optional(Schema.Boolean),
	}),
	platforms: ["web"],
})

/** A tab switcher card's thumbnail box (`<img>` snapshot or centered fallback favicon). */
export const TabCardThumb = UI.extension({
	name: "bark.tabCardThumb",
	props: Schema.Struct({
		title: Schema.String,
		favicon: Schema.NullOr(Schema.String),
		snapshot: Schema.NullOr(Schema.String),
	}),
	platforms: ["web"],
})

/** Arc's hovered link preview capsule in a dark shade of the space's color. */
export const LinkCapsule = UI.extension({
	name: "bark.linkCapsule",
	props: Schema.Struct({
		fill: Schema.String,
		lead: Schema.String,
		emphasis: Schema.String,
		trail: Schema.String,
	}),
	platforms: ["web"],
})

/** Arc's transient toast pill (deed confirmation with check badge, or zoom odometer readout). */
export const ToastPill = UI.extension({
	name: "bark.toastPill",
	props: Schema.Struct({
		id: Schema.Int,
		glyph: Schema.String,
		text: Schema.String,
		zoom: Schema.NullOr(Schema.Int),
		deed: Schema.Boolean,
		leaving: Schema.Boolean,
	}),
	platforms: ["web"],
})

/** Peek's "Open in Tab" button, forwarding ⌘/Ctrl-click as `inSourceTab`. */
export const PeekOpenButton = UI.extension({
	name: "bark.peekOpenButton",
	props: Schema.Struct({}),
	events: { press: Schema.Struct({ inSourceTab: Schema.Boolean }) },
	platforms: ["web"],
})

/** The Downloads bucket's stand-in over the sidebar's own while the Downloads card is open. */
export const DownloadsBucket = UI.extension({
	name: "bark.downloadsBucket",
	props: Schema.Struct({}),
	events: {
		enter: Schema.Struct({}),
		leave: Schema.Struct({}),
		press: Schema.Struct({}),
	},
	platforms: ["web"],
})

/** The Downloads peek's rows and footer, which keep it open while the pointer is on them. */
export const DownloadsPeek = UI.extension({
	name: "bark.downloadsPeek",
	content: "elements",
	props: Schema.Struct({}),
	events: {
		enter: Schema.Struct({}),
		leave: Schema.Struct({}),
	},
	platforms: ["web"],
})

/** One download entry (row in Peek, tile in Big): native file drag, context menu, thumbnail ring & progress bar. */
export const DownloadEntry = UI.extension({
	name: "bark.downloadEntry",
	props: Schema.Struct({
		name: Schema.String,
		detail: Schema.String,
		kind: Schema.String,
		mode: Schema.Literals(["row", "tile"]),
		active: Schema.Boolean,
		failed: Schema.Boolean,
		completed: Schema.Boolean,
		canRetry: Schema.Boolean,
		progress: Schema.NullOr(Schema.Finite),
		thumbnail: Schema.NullOr(Schema.String),
		revealLabel: Schema.String,
	}),
	events: {
		open: Schema.Struct({}),
		cancel: Schema.Struct({}),
		retry: Schema.Struct({}),
		reveal: Schema.Struct({}),
		drag: Schema.Struct({}),
		contextmenu: Schema.Struct({ x: Schema.Finite, y: Schema.Finite }),
	},
	platforms: ["web"],
})

/** One extension as drawn: its node, optional child container/focus/placer, and how its `args` change it. */
interface Drawing<N> {
	readonly node: N
	readonly content?: N
	readonly focus?: N
	readonly place?: (child: N, ref: N | undefined, slot: string | undefined) => boolean
	// BOUNDARY: an extension's `args` reach the host as a prop, untyped; each drawing decodes its own.
	readonly set: (args: unknown) => void
}

type Fire = (event: string, payload?: unknown, onMessage?: (options: View.EventOptions) => void) => boolean

export interface Drawn {
	readonly create: <N>(kit: Kit<N>, fire: Fire, initialArgs?: unknown) => Drawing<N>
}

const decodeClick = Schema.decodeUnknownOption(
	Schema.Struct({ meta: Schema.optional(Schema.Boolean), ctrl: Schema.optional(Schema.Boolean) }),
)
const decodePoint = Schema.decodeUnknownOption(Schema.Struct({ x: Schema.Finite, y: Schema.Finite }))
const downloadEntry = Schema.decodeUnknownOption(DownloadEntry.props)

const glyph = Schema.decodeUnknownOption(Glyph.props)
const favicon = Schema.decodeUnknownOption(Favicon.props)
const frame = Schema.decodeUnknownOption(ModFrame.props)
const barkMark = Schema.decodeUnknownOption(BarkMark.props)
const profileMark = Schema.decodeUnknownOption(ProfileMarkExt.props)
const themeSwatch = Schema.decodeUnknownOption(ThemeSwatch.props)
const barkTile = Schema.decodeUnknownOption(BarkTile.props)
const tabCardThumb = Schema.decodeUnknownOption(TabCardThumb.props)
const linkCapsule = Schema.decodeUnknownOption(LinkCapsule.props)
const toastPill = Schema.decodeUnknownOption(ToastPill.props)

const DIGITS = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"]

/** How Bark draws each extension it declares, by name. */
export const extensions = new Map<string, Drawn>([
	...chromeShellExtensions,
	...chromeBarExtensions,
	...chromeTabExtensions,
	...chromePageExtensions,
	...overlayExtensions,
	...importExtensions,
	...panelExtensions,
	...welcomeExtensions,
	...mediaExtensions,
	[
		Glyph.name,
		{
			create: (kit) => {
				const node = kit.el("span", { "aria-hidden": "true" })
				return {
					node,
					set: (args) => {
						const decoded = glyph(args)
						kit.attr(
							node,
							"class",
							decoded._tag === "Some" ? `icon icon-${decoded.value.name}` : undefined,
						)
					},
				}
			},
		},
	],
	[
		Favicon.name,
		{
			// Its picture, which the host draws natively, or a tile with a letter: made anew when it changes.
			create: (kit) => {
				const node = kit.el("span", { "data-ts-part": "favicon", "aria-hidden": "true" })
				let shown: typeof node | undefined
				let drawnFor: { readonly letter: string; readonly src: string | null } | undefined
				return {
					node,
					set: (args) => {
						const decoded = favicon(args)
						if (decoded._tag === "None") return
						const letter = firstGlyph(decoded.value.title).toUpperCase()
						const src = decoded.value.favicon
						// Each view passes new args: the picture is made again only when what it shows changes.
						if (drawnFor?.letter === letter && drawnFor.src === src) return
						drawnFor = { letter, src }
						if (shown !== undefined) kit.remove(shown)
						shown =
							src === null
								? kit.el("span", { class: "favicon placeholder", "aria-hidden": "true" })
								: kit.el("img", {
										class: NativeClass.favicon,
										src,
										alt: "",
										loading: "lazy",
										...nativeAttributes({ monogram: letter || "•" }),
									})
						if (src === null) kit.append(shown, kit.text(letter))
						kit.append(node, shown)
					},
				}
			},
		},
	],
	[
		ModFrame.name,
		{
			create: (kit) => {
				const node = kit.el("div")
				return {
					node,
					set: (args) => {
						const decoded = frame(args)
						if (decoded._tag === "None") return
						const { mod, profile, surface, command, height, width } = decoded.value
						kit.attr(node, "class", `mod-widget mod-widget-${surface}`)
						kit.attr(node, "data-mod", mod)
						kit.attr(node, "data-surface", surface)
						kit.attr(node, "data-command", command)
						kit.attr(node, "data-profile", profile)
						kit.attr(node, "data-width", width?.toString())
						kit.attr(node, "data-height", String(height))
					},
				}
			},
		},
	],
	[
		BarkMark.name,
		{
			create: (kit) => {
				const node = kit.el("span", { "data-ts-part": "barkMark", "aria-hidden": "true" })
				const mark = kit.el("span", { class: "mark", "aria-hidden": "true" })
				kit.append(node, mark)
				return {
					node,
					set: (args) => {
						const decoded = barkMark(args)
						kit.attr(
							node,
							"data-surface",
							decoded._tag === "Some" ? decoded.value.surface : undefined,
						)
					},
				}
			},
		},
	],
	[
		ProfileMarkExt.name,
		{
			create: (kit) => {
				const node = kit.el("span", { "data-ts-part": "profileMark", "aria-hidden": "true" })
				let shown: typeof node | undefined
				let lastKey: string | undefined
				return {
					node,
					set: (args) => {
						const decoded = profileMark(args)
						if (decoded._tag === "None") return
						const { icon, private: isPrivate, themeId } = decoded.value
						kit.attr(node, "data-theme", themeId)
						const key = isPrivate
							? "private"
							: icon._tag === "Glyph"
								? `glyph:${icon.name}`
								: `emoji:${icon.emoji}`
						if (key === lastKey) return
						lastKey = key
						if (shown !== undefined) kit.remove(shown)
						if (isPrivate) {
							shown = kit.el("span", {
								class: "icon profile-glyph glyph-private",
								"aria-hidden": "true",
							})
						} else if (icon._tag === "Glyph") {
							shown = kit.el("span", {
								class: `icon profile-glyph glyph-${icon.name}`,
								"aria-hidden": "true",
							})
						} else {
							shown = kit.el("span", { class: "profile-emoji", "aria-hidden": "true" })
							kit.append(shown, kit.text(icon.emoji))
						}
						kit.append(node, shown)
					},
				}
			},
		},
	],
	[
		ThemeSwatch.name,
		{
			create: (kit) => {
				const node = kit.el("span", { "data-ts-part": "themeSwatch", "aria-hidden": "true" })
				return {
					node,
					set: (args) => {
						const decoded = themeSwatch(args)
						kit.attr(
							node,
							"data-theme",
							decoded._tag === "Some" ? decoded.value.themeId : undefined,
						)
					},
				}
			},
		},
	],
	[
		BarkTile.name,
		{
			create: (kit) => {
				const node = kit.el("span", { "data-ts-part": "barkTile", "aria-hidden": "true" })
				let inner: typeof node | undefined
				let lastKey: string | undefined
				return {
					node,
					set: (args) => {
						const decoded = barkTile(args)
						if (decoded._tag === "None") return
						const { tint, glyph: glyphName, letter, large } = decoded.value
						kit.attr(node, "data-tint", tint)
						kit.attr(node, "data-large", large === true ? "" : undefined)
						kit.attr(node, "data-letter", letter !== undefined ? "" : undefined)
						const key = letter !== undefined ? `letter:${letter}` : `glyph:${glyphName ?? ""}`
						if (key === lastKey) return
						lastKey = key
						if (inner !== undefined) kit.remove(inner)
						if (letter !== undefined) {
							inner = kit.text(letter)
						} else if (glyphName !== undefined) {
							inner = kit.el("span", { class: `icon icon-${glyphName}`, "aria-hidden": "true" })
						} else {
							inner = undefined
						}
						if (inner !== undefined) kit.append(node, inner)
					},
				}
			},
		},
	],
	[
		TabCardThumb.name,
		{
			create: (kit) => {
				const node = kit.el("span", { "data-ts-part": "thumb", "aria-hidden": "true" })
				let shown: typeof node | undefined
				let lastKey: string | undefined
				return {
					node,
					set: (args) => {
						const decoded = tabCardThumb(args)
						if (decoded._tag === "None") return
						const { title, favicon: src, snapshot } = decoded.value
						const letter = firstGlyph(title).toUpperCase()
						const key = snapshot !== null ? `snap:${snapshot}` : `fav:${src ?? ""}:${letter}`
						if (key === lastKey) return
						lastKey = key
						if (shown !== undefined) kit.remove(shown)
						if (snapshot !== null) {
							shown = kit.el("img", { src: snapshot, alt: "", draggable: "false" })
						} else {
							const fallback = kit.el("span", { "data-ts-part": "fallback" })
							const fav =
								src === null
									? kit.el("span", { class: "favicon placeholder", "aria-hidden": "true" })
									: kit.el("img", {
											class: NativeClass.favicon,
											src,
											alt: "",
											loading: "lazy",
											...nativeAttributes({ monogram: letter || "•" }),
										})
							if (src === null) kit.append(fav, kit.text(letter))
							kit.append(fallback, fav)
							shown = fallback
						}
						kit.append(node, shown)
					},
				}
			},
		},
	],
	[
		LinkCapsule.name,
		{
			create: (kit) => {
				const node = kit.el("div", { class: "link-preview", "aria-hidden": "true" })
				let children: Array<typeof node> = []
				let lastKey: string | undefined
				return {
					node,
					set: (args) => {
						const decoded = linkCapsule(args)
						if (decoded._tag === "None") return
						const { fill, lead, emphasis, trail } = decoded.value
						kit.attr(node, "data-fill", fill)
						const key = `${lead}\0${emphasis}\0${trail}`
						if (key === lastKey) return
						lastKey = key
						for (const child of children) kit.remove(child)
						children = []
						const push = (cls: string, text: string) => {
							const span = kit.el("span", { class: cls })
							kit.append(span, kit.text(text))
							kit.append(node, span)
							children.push(span)
						}
						if (lead !== "") push("link-preview-dim", lead)
						if (emphasis !== "") push("link-preview-bright link-preview-address", emphasis)
						if (trail !== "")
							push(
								emphasis === ""
									? "link-preview-dim link-preview-address"
									: "link-preview-dim",
								trail,
							)
					},
				}
			},
		},
	],
	[
		ToastPill.name,
		{
			create: (kit) => {
				const node = kit.el("div")
				let pill: typeof node | undefined
				let lastKey: string | undefined
				return {
					node,
					set: (args) => {
						const decoded = toastPill(args)
						if (decoded._tag === "None") return
						const { id, glyph: glyphName, text, zoom, deed, leaving } = decoded.value
						kit.attr(node, "class", leaving ? NativeClass.leaving : undefined)
						const key = `${id}\0${glyphName}\0${text}\0${zoom ?? ""}\0${deed ? "1" : "0"}`
						if (key === lastKey) return
						lastKey = key
						if (pill !== undefined) kit.remove(pill)
						const isZoom = zoom !== null
						pill = kit.el("div", {
							class: isZoom ? "toast zoom" : "toast",
							role: "status",
							"aria-live": "polite",
							"aria-label": isZoom ? `Zoom ${text}` : undefined,
						})
						const inner = kit.el("div")
						const iconBox = kit.el("span")
						kit.append(
							iconBox,
							kit.el("span", { class: `icon icon-${glyphName}`, "aria-hidden": "true" }),
						)
						if (deed) {
							const checkBox = kit.el("span")
							kit.append(
								checkBox,
								kit.el("span", { class: "icon icon-check", "aria-hidden": "true" }),
							)
							kit.append(iconBox, checkBox)
						}
						kit.append(inner, iconBox)
						if (isZoom) {
							const odometer = kit.el("span", { class: "toast-text", "aria-hidden": "true" })
							for (const _digit of [...String(zoom)]) {
								const wheel = kit.el("span")
								const reel = kit.el("span")
								for (const each of DIGITS) {
									const d = kit.el("span")
									kit.append(d, kit.text(each))
									kit.append(reel, d)
								}
								kit.append(wheel, reel)
								kit.append(odometer, wheel)
							}
							const pct = kit.el("span")
							kit.append(pct, kit.text("%"))
							kit.append(odometer, pct)
							kit.append(inner, odometer)
						} else {
							const label = kit.el("span", { class: "toast-text" })
							kit.append(label, kit.text(text))
							kit.append(inner, label)
						}
						kit.append(pill, inner)
						kit.append(node, pill)
					},
				}
			},
		},
	],
	[
		PeekOpenButton.name,
		{
			create: (kit, fire) => {
				const node = kit.el("button", {
					type: "button",
					class: "peek-open",
					title: "Open in a new tab, or ⌘-click to open it in this tab",
				})
				kit.append(node, kit.el("span", { class: "icon icon-expand", "aria-hidden": "true" }))
				const label = kit.el("span")
				kit.append(label, kit.text("Open in Tab"))
				kit.append(node, label)
				kit.on(node, {
					click: (payload, onMessage) => {
						const decoded = decodeClick(payload)
						const inSourceTab =
							decoded._tag === "Some" &&
							(decoded.value.meta === true || decoded.value.ctrl === true)
						return fire("press", { inSourceTab }, onMessage)
					},
				})
				return { node, set: () => {} }
			},
		},
	],
	[
		DownloadsPeek.name,
		{
			create: (kit, fire) => {
				const node = kit.el("div", {
					class: "dl-peek-body",
					role: "group",
					"aria-label": "Recent downloads",
				})
				kit.on(node, {
					pointerenter: () => fire("enter", {}),
					pointerleave: () => fire("leave", {}),
				})
				return { node, set: () => {} }
			},
		},
	],
	[
		DownloadsBucket.name,
		{
			create: (kit, fire) => {
				const node = kit.el("button", {
					type: "button",
					class: "dl-bucket",
					"aria-label": "Downloads",
					title: "Downloads",
				})
				kit.append(node, kit.el("span", { class: "icon icon-downloads", "aria-hidden": "true" }))
				kit.on(node, {
					pointerenter: () => fire("enter", {}),
					pointerleave: () => fire("leave", {}),
					click: (_payload, onMessage) => fire("press", {}, onMessage),
				})
				return { node, set: () => {} }
			},
		},
	],
	[
		DownloadEntry.name,
		{
			create: (kit, fire) => {
				const node = kit.el("li", { class: "dl-row", draggable: "true" })
				const openBtn = kit.el("button", { type: "button", class: "dl-open", ...DRAG_HANDLE })
				const thumb = kit.el("span", { class: "dl-thumb", "aria-hidden": "true" })
				const kindSpan = kit.el("span", { class: "dl-kind" })
				const kindText = kit.text("")
				kit.append(kindSpan, kindText)
				kit.append(thumb, kindSpan)
				let imgNode: typeof node | undefined
				let imgSrc: string | null = null
				let ringNode: typeof node | undefined
				const textWrap = kit.el("span", { class: "dl-text" })
				const nameSpan = kit.el("span", { class: "dl-name" })
				const nameText = kit.text("")
				kit.append(nameSpan, nameText)
				const detailSpan = kit.el("span", { class: "dl-detail" })
				const detailText = kit.text("")
				kit.append(detailSpan, detailText)
				let barNode: typeof node | undefined
				kit.append(textWrap, nameSpan)
				kit.append(textWrap, detailSpan)
				kit.append(openBtn, thumb)
				kit.append(openBtn, textWrap)
				const actionBtn = kit.el("button", { type: "button", class: "dl-round" })
				const actionIcon = kit.el("span", { class: "icon icon-search", "aria-hidden": "true" })
				kit.append(actionBtn, actionIcon)
				kit.append(node, openBtn)
				kit.append(node, actionBtn)
				let actionKind: "cancel" | "retry" | "reveal" = "reveal"
				kit.on(
					node,
					{
						dragstart: (_payload, onMessage) => fire("drag", {}, onMessage),
						contextmenu: (payload, onMessage) => {
							const pt = decodePoint(payload)
							return pt._tag === "Some"
								? fire("contextmenu", { x: pt.value.x, y: pt.value.y }, onMessage)
								: false
						},
					},
					{ dragstart: { preventDefault: true }, contextmenu: { preventDefault: true } },
				)
				kit.on(openBtn, { click: (_payload, onMessage) => fire("open", {}, onMessage) })
				kit.on(actionBtn, { click: (_payload, onMessage) => fire(actionKind, {}, onMessage) })
				return {
					node,
					set: (args) => {
						const decoded = downloadEntry(args)
						if (decoded._tag === "None") return
						const v = decoded.value
						const classes = [`dl-${v.mode}`]
						if (v.active) classes.push("active")
						if (v.failed) classes.push("failed")
						kit.attr(node, "class", classes.join(" "))
						kit.attr(openBtn, "title", v.name)
						kit.attr(thumb, "class", v.completed ? "dl-thumb" : "dl-thumb pending")
						kit.setText(kindText, v.kind)
						kit.setText(nameText, v.name)
						kit.setText(detailText, v.detail)
						const nextSrc = v.completed ? v.thumbnail : null
						if (nextSrc !== imgSrc) {
							imgSrc = nextSrc
							if (imgNode !== undefined) kit.remove(imgNode)
							imgNode =
								nextSrc === null
									? undefined
									: kit.el("img", { src: nextSrc, alt: "", draggable: "false" })
							if (imgNode !== undefined) kit.append(thumb, imgNode, ringNode)
						}
						if (v.active) {
							if (ringNode === undefined) {
								ringNode = kit.el("span", { class: "dl-ring" })
								kit.append(thumb, ringNode)
							}
							kit.attr(
								ringNode,
								"class",
								v.progress === null ? "dl-ring indeterminate" : "dl-ring",
							)
							kit.attr(ringNode, "data-progress", String(v.progress ?? 0.25))
							if (barNode === undefined) {
								barNode = kit.el("span", { class: "dl-bar" })
								kit.append(barNode, kit.el("span"))
								kit.append(textWrap, barNode)
							}
							kit.attr(
								barNode,
								"class",
								v.progress === null ? "dl-bar indeterminate" : "dl-bar",
							)
							kit.attr(barNode, "data-progress", String((v.progress ?? 0) * 100))
						} else {
							if (ringNode !== undefined) {
								kit.remove(ringNode)
								ringNode = undefined
							}
							if (barNode !== undefined) {
								kit.remove(barNode)
								barNode = undefined
							}
						}
						const nextAction = v.active ? "cancel" : v.canRetry ? "retry" : "reveal"
						actionKind = nextAction
						const glyphName =
							nextAction === "cancel" ? "close" : nextAction === "retry" ? "reload" : "search"
						const actionLabel =
							nextAction === "cancel"
								? "Cancel Download"
								: nextAction === "retry"
									? "Retry"
									: v.revealLabel
						kit.attr(actionIcon, "class", `icon icon-${glyphName}`)
						kit.attr(actionBtn, "aria-label", actionLabel)
						kit.attr(actionBtn, "title", actionLabel)
					},
				}
			},
		},
	],
])
