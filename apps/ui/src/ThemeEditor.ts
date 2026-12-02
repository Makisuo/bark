/**
 * The theme editor, after Arc's: a popover over the page by the sidebar, so the window behind changes as
 * the theme does. A colour pad with a handle for each of the theme's colours (drag one to change its hue
 * and saturation, `+` and `−` to add or drop a colour), Light, Auto and Dark, sliders for intensity and
 * grain, and every theme to switch to, with importing Arc's. It is drawn in the overlay's view, over the
 * page, while `BrowserState.overlay` is `ThemeEditor`; a press outside it or Escape closes it.
 *
 * Closed, it fades back towards the sidebar's foot before it goes, as the site controls do: it keeps
 * drawing what it last showed, with `leaving` on its layer, then tells the shell (`FinishedOverlayExit`).
 */
import {
	type Backdrop,
	BrowserState,
	MAX_THEME_COLORS,
	modeOf,
	ShellCommand,
	type Theme,
	ThemeId,
	ThemeMode,
	backdropOf,
	hslOfHex,
} from "@bark/protocol"
import { Command, Component, Mount, Subscription, UiSchema } from "@effect/ui"
import { Html, HtmlSubscription } from "@effect/ui/html"
import { Effect, Layer, Queue, Schema, Stream } from "effect"
import { type Glyph, Icon } from "./Icon.ts"
import { send, SendShellCommand } from "./SendShellCommand.ts"
import { ShellBridge } from "./ShellBridge.ts"
import {
	backdropFill,
	colorAtPad,
	grainOpacity,
	nearestHandle,
	nextColor,
	padPointOf,
	shownTheme,
	themeStyle,
} from "./theme.ts"

const ThemeEditorMessage = UiSchema.TaggedEnum({
	ChangedBrowserState: { state: BrowserState },
	PressedOutside: {},
	PressedEscape: {},
	CompletedWaitForExit: {},
	PressedPad: { x: Schema.Finite, y: Schema.Finite },
	DraggedPad: { x: Schema.Finite, y: Schema.Finite },
	ReleasedPad: {},
	ClickedAddColor: {},
	ClickedRemoveColor: {},
	ClickedMode: { mode: ThemeMode },
	ChangedIntensity: { value: Schema.Finite },
	ChangedGrain: { value: Schema.Finite },
	ClickedTheme: { id: ThemeId },
	ClickedDeleteTheme: { id: ThemeId },
	ClickedImportArcThemes: {},
})
type ThemeEditorMessage = typeof ThemeEditorMessage.Type

const ThemeEditorModel = Schema.Struct({
	browser: Schema.NullOr(BrowserState),
	/** What the editor showed when it closed, which it keeps showing while it animates away. */
	leaving: Schema.NullOr(BrowserState),
	/** The colour whose handle is being dragged on the pad. */
	dragging: Schema.NullOr(Schema.Int),
})
type ThemeEditorModel = typeof ThemeEditorModel.Type

const ThemeEditorDef = Html.component({
	name: "ThemeEditor",
	model: ThemeEditorModel,
	message: ThemeEditorMessage,
})

type H = Component.Helper<typeof ThemeEditorDef>

/**
 * Follows a press and drag on the colour pad, in fractions of its box. The pad captures the pointer, so
 * a drag that leaves it keeps reporting, clamped to its edge.
 */
const TrackPad = Mount.makeStream("TrackPad", { args: {} }, (node: HTMLDivElement) =>
	Stream.callback<ThemeEditorMessage>((queue) =>
		Effect.acquireRelease(
			Effect.sync(() => {
				let pressed = false
				const at = (event: PointerEvent) => {
					const box = node.getBoundingClientRect()
					const clamp = (value: number) => Math.min(1, Math.max(0, value))
					return {
						x: clamp((event.clientX - box.left) / box.width),
						y: clamp((event.clientY - box.top) / box.height),
					}
				}
				const down = (event: PointerEvent) => {
					if (event.button !== 0 || event.target !== node) return
					node.setPointerCapture(event.pointerId)
					pressed = true
					Queue.offerUnsafe(queue, ThemeEditorMessage.PressedPad(at(event)))
				}
				const move = (event: PointerEvent) => {
					if (pressed) Queue.offerUnsafe(queue, ThemeEditorMessage.DraggedPad(at(event)))
				}
				const up = () => {
					if (!pressed) return
					pressed = false
					Queue.offerUnsafe(queue, ThemeEditorMessage.ReleasedPad())
				}
				node.addEventListener("pointerdown", down)
				node.addEventListener("pointermove", move)
				node.addEventListener("pointerup", up)
				node.addEventListener("lostpointercapture", up)
				return () => {
					node.removeEventListener("pointerdown", down)
					node.removeEventListener("pointermove", move)
					node.removeEventListener("pointerup", up)
					node.removeEventListener("lostpointercapture", up)
				}
			}),
			(remove) => Effect.sync(remove),
		),
	),
)

/** How long the exit takes: `.te-layer.leaving` in `styles.css` is done a frame before this is. */
class WaitForExit extends Command.Service<WaitForExit>()("theme/WaitForExit", {
	args: {},
	success: ThemeEditorMessage,
	// Closed, opened and closed again within one exit, only the last close's wait ends it.
	mode: "switch",
}) {
	static readonly layer = this.toLayer(
		Effect.succeed(() =>
			Effect.sleep("150 millis").pipe(Effect.as(ThemeEditorMessage.CompletedWaitForExit())),
		),
	)
}

const isOpen = (browser: BrowserState | null) => browser?.overlay?._tag === "ThemeEditor"

const finishExit = send(ShellCommand.cases.FinishedOverlayExit.make({}))

const clampFraction = (value: number) => Math.min(1, Math.max(0, value))

/**
 * Asks the shell for the backdrop the window shows, changed by `change`. Nothing changes here: the edited
 * theme comes back with the next `BrowserState`.
 */
const editBackdrop = (model: ThemeEditorModel, change: (backdrop: Backdrop) => Backdrop) => {
	const changed = change(shownTheme(model.browser).backdrop)
	const backdrop = {
		...changed,
		intensity: clampFraction(changed.intensity),
		grain: clampFraction(changed.grain),
	}
	return send(ShellCommand.cases.EditTheme.make({ backdrop }))
}

/** Moves the handle of colour `index` to the point, keeping the colour's lightness. */
const moveHandle = (model: ThemeEditorModel, index: number, point: { x: number; y: number }) =>
	editBackdrop(model, (backdrop) => ({
		...backdrop,
		colors: backdrop.colors.map((color, at) =>
			at === index ? colorAtPad(point, hslOfHex(color).l) : color,
		),
	}))

const close = send(ShellCommand.cases.CloseOverlay.make({}))

const MODES: ReadonlyArray<{ readonly mode: ThemeMode; readonly glyph: Glyph; readonly label: string }> = [
	{ mode: "Light", glyph: "sun", label: "Light" },
	{ mode: "Auto", glyph: "auto", label: "Auto: follow the system" },
	{ mode: "Dark", glyph: "moon", label: "Dark" },
]

const ColorPad = (h: H, backdrop: Backdrop, dragging: number | null) =>
	h.div
		.class("te-pad", backdrop.scheme === "Dark" && "dark", dragging !== null && "dragging")
		.attrs({ role: "group", "aria-label": "Colors" })
		.onMount(TrackPad())
		.children(
			backdrop.colors.map((color, index) => {
				const { x, y } = padPointOf(color)
				return h.span
					.class("te-handle", index === 0 && "primary", index === dragging && "active")
					.attrs({ "aria-hidden": "true", title: color })
					.style({ left: `${x * 100}%`, top: `${y * 100}%`, backgroundColor: color })
			}),
			h.div.class("te-pad-buttons").children(
				h.button
					.class("te-pad-button")
					.attrs({ "aria-label": "Remove a color", title: "Remove a color" })
					.disabled(backdrop.colors.length <= 1)
					.on("click", ThemeEditorMessage.ClickedRemoveColor())
					.children(Icon(h, "minus")),
				h.button
					.class("te-pad-button")
					.attrs({ "aria-label": "Add a color", title: "Add a color" })
					.disabled(backdrop.colors.length >= MAX_THEME_COLORS)
					.on("click", ThemeEditorMessage.ClickedAddColor())
					.children(Icon(h, "plus")),
			),
		)

const Slider = (
	h: H,
	options: {
		readonly kind: "intensity" | "grain"
		readonly label: string
		readonly glyph: Glyph
		readonly value: number
		readonly track: string
		/** The track's colour where it starts, which the grain slider's noise fades in from. */
		readonly clean: string
		readonly message: (value: number) => ThemeEditorMessage
	},
) =>
	h.label
		.class("te-slider", options.kind)
		.attr("title", options.label)
		.children(
			Icon(h, options.glyph),
			h.input
				.attrs({ type: "range", min: "0", max: "100", step: "1", "aria-label": options.label })
				.style({ "--track": options.track, "--track-clean": options.clean })
				.value(String(Math.round(options.value * 100)))
				.on("input", ({ value }) => options.message(Number(value) / 100)),
		)

const Swatch = (h: H, theme: Theme, browser: BrowserState) => {
	const backdrop = backdropOf(theme, browser.appearance)
	const selected = theme.id === browser.themeId
	return h.li.class("te-theme", selected && "selected").children(
		h.button
			.class("te-swatch")
			.attrs({ title: theme.name, "aria-label": theme.name, "aria-pressed": String(selected) })
			.style({
				backgroundImage: backdropFill({ ...backdrop, intensity: 1 }),
				"--swatch-grain": grainOpacity(backdrop.grain).toFixed(3),
			})
			.on("click", ThemeEditorMessage.ClickedTheme({ id: theme.id })),
		theme.origin !== "Preset" &&
			h.button
				.class("te-theme-delete")
				.attrs({ "aria-label": `Delete ${theme.name}`, title: `Delete ${theme.name}` })
				.on("click", ThemeEditorMessage.ClickedDeleteTheme({ id: theme.id }))
				.children(Icon(h, "close")),
	)
}

const Popover = (h: H, model: ThemeEditorModel, browser: BrowserState) => {
	const { theme, backdrop } = shownTheme(browser)
	const mode = modeOf(theme)
	const [first = "#808080", second = first, third = second] = backdrop.colors
	return h.div
		.class("te-popover")
		.attrs({ role: "dialog", "aria-label": "Edit Theme" })
		.children(
			ColorPad(h, backdrop, model.dragging),
			h.div.class("te-controls").children(
				h.div
					.class("te-modes")
					.attr("role", "group")
					.children(
						MODES.map((each) =>
							h.button
								.class("te-mode", mode === each.mode && "selected")
								.attrs({
									"aria-label": each.label,
									title: each.label,
									"aria-pressed": String(mode === each.mode),
								})
								.on("click", ThemeEditorMessage.ClickedMode({ mode: each.mode }))
								.children(Icon(h, each.glyph)),
						),
					),
				h.span.class("te-name").attr("title", theme.name).children(theme.name),
			),
			Slider(h, {
				kind: "intensity",
				label: "Intensity",
				glyph: "drop",
				value: backdrop.intensity,
				track: `linear-gradient(90deg, color-mix(in srgb, ${first} 25%, #9a9a9a), ${second}, ${third})`,
				clean: "transparent",
				message: (value) => ThemeEditorMessage.ChangedIntensity({ value }),
			}),
			Slider(h, {
				kind: "grain",
				label: "Grain",
				glyph: "grain",
				value: backdrop.grain,
				track: `linear-gradient(90deg, ${first}, ${third})`,
				clean: first,
				message: (value) => ThemeEditorMessage.ChangedGrain({ value }),
			}),
			h.div
				.class("te-section")
				.children(
					h.span.class("te-heading").children("Themes"),
					h.button
						.class("te-import")
						.attr("title", "Import the themes of your Arc spaces")
						.on("click", ThemeEditorMessage.ClickedImportArcThemes())
						.children(Icon(h, "import"), "Import from Arc"),
				),
			h.ul.class("te-themes").children(browser.themes.map((each) => Swatch(h, each, browser))),
		)
}

const ThemeEditorNoDeps = ThemeEditorDef.make({
	init: () => ({ browser: null, leaving: null, dragging: null }),
	update: {
		ChangedBrowserState: ($, { state }) => {
			// Open, or opened again mid-exit, which turns the exit around from wherever it got to.
			if (isOpen(state)) return $.evolve({ browser: state, leaving: null })
			return isOpen($.model.browser)
				? $.evolve({ browser: state, leaving: $.model.browser, dragging: null }).run(
						WaitForExit.make({}),
					)
				: $.evolve({ browser: state })
		},
		PressedOutside: ($) => {
			if (isOpen($.model.browser)) return $.run(close)
			// A press while it animates away is meant for the page: the exit ends now, so the next one lands.
			return $.model.leaving === null ? $.model : $.evolve({ leaving: null }).run(finishExit)
		},
		CompletedWaitForExit: ($) =>
			$.model.leaving === null ? $.model : $.evolve({ leaving: null }).run(finishExit),
		PressedEscape: ($) => $.run(close),
		PressedPad: ($, point) => {
			const colors = shownTheme($.model.browser).backdrop.colors
			const index = nearestHandle(colors, point)
			return $.evolve({ dragging: index }).run(moveHandle($.model, index, point))
		},
		DraggedPad: ($, point) =>
			$.model.dragging === null ? $.model : $.run(moveHandle($.model, $.model.dragging, point)),
		ReleasedPad: ($) => $.evolve({ dragging: null }),
		ClickedAddColor: ($) =>
			$.run(
				editBackdrop($.model, (backdrop) => {
					const last = backdrop.colors.at(-1)
					return last === undefined || backdrop.colors.length >= MAX_THEME_COLORS
						? backdrop
						: { ...backdrop, colors: [...backdrop.colors, nextColor(last)] }
				}),
			),
		ClickedRemoveColor: ($) =>
			$.run(
				editBackdrop($.model, (backdrop) =>
					backdrop.colors.length <= 1
						? backdrop
						: { ...backdrop, colors: backdrop.colors.slice(0, -1) },
				),
			),
		ClickedMode: ($, { mode }) => $.run(send(ShellCommand.cases.SetThemeMode.make({ mode }))),
		ChangedIntensity: ($, { value }) =>
			$.run(editBackdrop($.model, (backdrop) => ({ ...backdrop, intensity: value }))),
		ChangedGrain: ($, { value }) =>
			$.run(editBackdrop($.model, (backdrop) => ({ ...backdrop, grain: value }))),
		ClickedTheme: ($, { id }) => $.run(send(ShellCommand.cases.SelectTheme.make({ id }))),
		ClickedDeleteTheme: ($, { id }) => $.run(send(ShellCommand.cases.DeleteTheme.make({ id }))),
		ClickedImportArcThemes: ($) =>
			$.run(send(ShellCommand.cases.RunAction.make({ id: "ImportArcThemes" }))),
	},
	subscriptions: ({ model }) => [
		Subscription.make(
			"browserState",
			Stream.unwrap(ShellBridge.useSync((bridge) => bridge.states)).pipe(
				Stream.map((state) => ThemeEditorMessage.ChangedBrowserState({ state })),
			),
		),
		isOpen(model.browser) &&
			HtmlSubscription.onDocument("keydown", ({ key }) =>
				key === "Escape" ? ThemeEditorMessage.PressedEscape() : undefined,
			),
	],
	view: (h, model) => {
		const leaving = !isOpen(model.browser)
		const browser = leaving ? model.leaving : model.browser
		if (browser === null) return h.div.class("te-layer")
		return h.div
			.class("te-layer", "shown", leaving && "leaving")
			.style(themeStyle(shownTheme(browser).backdrop))
			.children(
				h.div.class("te-outside").on("pointerdown", ThemeEditorMessage.PressedOutside()),
				Popover(h, model, browser),
			)
	},
})

export const ThemeEditor = ThemeEditorNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(WaitForExit.layer, SendShellCommand.layer).pipe(Layer.provideMerge(ShellBridge.layer)),
	),
)
