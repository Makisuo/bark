/**
 * The downloads, after Arc's bucket at the sidebar's foot. Hovering the bucket peeks at the latest few, a
 * card over the sidebar with a picture of each file, that goes again once the pointer has left both. A
 * click on the bucket, or Show All, grows the card into the big view: every download as a large tile.
 * Click a file to open it, drag it out to the Finder or another app, or right-click it for the rest. One
 * that was cancelled or cut off has Retry, which downloads it again.
 *
 * It is drawn in the overlay's view, over the page, while `BrowserState.overlay` is `Downloads`. The
 * overlay's view covers the bucket too, so while the card is up the bucket is drawn here as well
 * (`.dl-bucket`), where it takes the hover and the click. Closed, the card sinks back into the bucket as
 * the other overlays do, then tells the shell (`FinishedOverlayExit`).
 */
import {
	BrowserState,
	hasOverlay,
	canRetry,
	type Download,
	DownloadId,
	downloadProgress,
	isActive,
	ShellCommand,
	thumbnailUrl,
} from "@bark/protocol"
import { Command, Component, Subscription, UiSchema } from "@effect/ui"
import { HtmlSubscription } from "@effect/ui/html"
import { Clock, Effect, Layer, Schema, Stream } from "effect"
import { barkScreen } from "./tessera/screen.ts"
import { barkThemes, cardStyles } from "./design/index.ts"
import { detailOf, kindOf } from "./download-text.ts"
import { closeOverlay, DOWNLOADS_EXIT_MS, finishExit, WaitForExit, waitForExit } from "./overlay-exit.ts"
import { send, SendShellCommand } from "./SendShellCommand.ts"
import { ShellBridge } from "./ShellBridge.ts"
import { DownloadEntry, DownloadsBucket, DownloadsPeek } from "./tessera/extensions.ts"

/** How many the peek shows; the big view shows them all. */
const PEEK_COUNT = 5
/** The pictures, in device pixels: twice their size in the card, for the Retina display. */
const PEEK_THUMBNAIL = 96
const TILE_THUMBNAIL = 440

const DownloadsMessage = UiSchema.TaggedEnum({
	ChangedBrowserState: { state: BrowserState, now: Schema.Finite },
	EnteredCard: {},
	LeftCard: {},
	CompletedWaitToClose: {},
	PressedOutside: {},
	PressedEscape: {},
	CompletedWaitForExit: {},
	ClickedBucket: {},
	ClickedShowAll: {},
	ClickedOpenFolder: {},
	ClickedClear: {},
	ClickedClose: {},
	ClickedDownload: { id: DownloadId },
	ClickedReveal: { id: DownloadId },
	ClickedCancel: { id: DownloadId },
	ClickedRetry: { id: DownloadId },
	DraggedDownload: { id: DownloadId },
	RightClickedDownload: { id: DownloadId, x: Schema.Finite, y: Schema.Finite },
})

const DownloadsModel = Schema.Struct({
	browser: Schema.NullOr(BrowserState),
	/** What the card showed when it closed, which it keeps showing while it animates away. */
	leaving: Schema.NullOr(BrowserState),
	/** Whether the pointer is over the card or the bucket, which keeps a peek open. */
	hovered: Schema.Boolean,
	/** The time of the last state, which the card's "3 days ago" counts from. */
	now: Schema.Finite,
})

const DownloadsDef = barkScreen({ name: "Downloads", model: DownloadsModel, message: DownloadsMessage })

type H = Component.Helper<typeof DownloadsDef>

/**
 * How long a peek stays once the pointer has left: long enough to cross from the bucket to the card, or
 * to come back after overshooting it.
 */
class WaitToClose extends Command.Service<WaitToClose>()("downloads/WaitToClose", {
	args: {},
	success: DownloadsMessage,
	mode: "switch",
}) {
	static readonly layer = this.toLayer(
		Effect.succeed(() =>
			Effect.sleep("220 millis").pipe(Effect.as(DownloadsMessage.CompletedWaitToClose())),
		),
	)
}

/** The downloads overlay while it is open, which is all that says it is. */
const openOf = (browser: BrowserState | null) => (hasOverlay(browser, "Downloads") ? browser.overlay : null)

/** What every download is, in either view: open it, drag it out, or right-click it. */
const DownloadItem = (h: H, download: Download, now: number, mode: "row" | "tile", revealLabel: string) => {
	const active = isActive(download)
	const failed = download.state === "Cancelled" || download.state === "Interrupted"
	const completed = download.state === "Completed"
	const size = mode === "row" ? PEEK_THUMBNAIL : TILE_THUMBNAIL
	return h
		.extension(DownloadEntry, {
			name: download.name,
			detail: detailOf(download, now),
			kind: kindOf(download.name),
			mode,
			active,
			failed,
			completed,
			canRetry: canRetry(download),
			progress: downloadProgress(download),
			thumbnail: completed ? thumbnailUrl(download.id, size) : null,
			revealLabel,
		})
		.key(download.id)
		.on("open", () => DownloadsMessage.ClickedDownload({ id: download.id }))
		.on("cancel", () => DownloadsMessage.ClickedCancel({ id: download.id }))
		.on("retry", () => DownloadsMessage.ClickedRetry({ id: download.id }))
		.on("reveal", () => DownloadsMessage.ClickedReveal({ id: download.id }))
		.on("drag", () => DownloadsMessage.DraggedDownload({ id: download.id }))
		.on("contextmenu", ({ x, y }) => DownloadsMessage.RightClickedDownload({ id: download.id, x, y }))
}

const Empty = (h: H) => h.emptyState.icon("download").description("Nothing downloaded yet")

const Peek = (h: H, browser: BrowserState, now: number) => {
	const shown = browser.downloads.slice(0, PEEK_COUNT)
	const showAllLabel =
		browser.downloads.length > PEEK_COUNT ? `Show All ${browser.downloads.length}` : "Show All"
	return [
		shown.length === 0
			? Empty(h)
			: h.list.children(...shown.map((each) => DownloadItem(h, each, now, "row", browser.revealLabel))),
		h.stack
			.style(cardStyles.dlPeekFooter)
			.axis("horizontal")
			.align("center")
			.children(
				h.button
					.variant("ghost")
					.icon("maximize")
					.label(showAllLabel)
					.on("press", DownloadsMessage.ClickedShowAll()),
			),
	]
}

const Big = (h: H, browser: BrowserState, now: number) => [
	h.stack
		.style(cardStyles.dlHeader)
		.axis("horizontal")
		.align("center")
		.children(
			h.heading.level("2").children("Downloads"),
			h.badge.label(String(browser.downloads.length)),
			h.spacer,
			...(browser.downloads.every(isActive)
				? []
				: [
						h.button
							.variant("secondary")
							.icon("trash")
							.label("Clear List")
							.on("press", DownloadsMessage.ClickedClear()),
					]),
			h.button
				.variant("secondary")
				.icon("folders")
				.label("Open Folder")
				.on("press", DownloadsMessage.ClickedOpenFolder()),
			h.button.iconOnly().icon("close").label("Close").on("press", DownloadsMessage.ClickedClose()),
		),
	browser.downloads.length === 0
		? Empty(h)
		: h.grid.children(
				...browser.downloads.map((each) => DownloadItem(h, each, now, "tile", browser.revealLabel)),
			),
]

const DownloadsNoDeps = DownloadsDef.make({
	init: () => ({ browser: null, leaving: null, hovered: true, now: 0 }),
	update: {
		ChangedBrowserState: ($, { state, now }) => {
			const wasOpen = openOf($.model.browser) !== null
			// Open, or opened again mid-exit, which turns the exit around from wherever it got to. A peek
			// opens because the pointer is on the bucket.
			if (openOf(state) !== null) {
				const next = $.evolve({
					browser: state,
					leaving: null,
					now,
					hovered: wasOpen ? $.model.hovered : true,
				})
				// A row's menu held the peek open; once it goes, a pointer that left is waited on again.
				const menuWent = $.model.browser?.menu != null && state.menu === null
				return menuWent && !$.model.hovered ? next.run(WaitToClose.make({})) : next
			}
			return wasOpen
				? $.evolve({ browser: state, leaving: $.model.browser, now }).run(
						waitForExit(DOWNLOADS_EXIT_MS, DownloadsMessage.CompletedWaitForExit()),
					)
				: $.evolve({ browser: state, now })
		},
		EnteredCard: ($) => $.evolve({ hovered: true }),
		LeftCard: ($) => $.evolve({ hovered: false }).run(WaitToClose.make({})),
		CompletedWaitToClose: ($) =>
			openOf($.model.browser)?.expanded === false && !$.model.hovered && $.model.browser?.menu === null
				? $.run(closeOverlay)
				: $.model,
		PressedOutside: ($) => {
			if (openOf($.model.browser) !== null) return $.run(closeOverlay)
			// A press while it animates away is meant for the page: the exit ends now, so the next one lands.
			return $.model.leaving === null ? $.model : $.evolve({ leaving: null }).run(finishExit)
		},
		PressedEscape: ($) => $.run(closeOverlay),
		CompletedWaitForExit: ($) =>
			$.model.leaving === null ? $.model : $.evolve({ leaving: null }).run(finishExit),
		ClickedBucket: ($) =>
			$.run(
				send(
					ShellCommand.cases.OpenDownloads.make({
						anchor: openOf($.model.browser)?.anchor ?? null,
						expanded: true,
					}),
				),
			),
		ClickedShowAll: ($) =>
			$.run(
				send(
					ShellCommand.cases.OpenDownloads.make({
						anchor: openOf($.model.browser)?.anchor ?? null,
						expanded: true,
					}),
				),
			),
		ClickedOpenFolder: ($) => $.run(send(ShellCommand.cases.OpenDownloadsFolder.make({}))),
		ClickedClear: ($) => $.run(send(ShellCommand.cases.ClearDownloads.make({}))),
		ClickedClose: ($) => $.run(closeOverlay),
		ClickedDownload: ($, { id }) => {
			const download = $.model.browser?.downloads.find((each) => each.id === id)
			return download?.state === "Completed"
				? $.run(send(ShellCommand.cases.OpenDownload.make({ id })))
				: $.run(send(ShellCommand.cases.RevealDownload.make({ id })))
		},
		ClickedReveal: ($, { id }) =>
			$.run(send(ShellCommand.cases.RevealDownload.make({ id }))).run(closeOverlay),
		ClickedCancel: ($, { id }) => $.run(send(ShellCommand.cases.CancelDownload.make({ id }))),
		ClickedRetry: ($, { id }) => $.run(send(ShellCommand.cases.RetryDownload.make({ id }))),
		DraggedDownload: ($, { id }) => $.run(send(ShellCommand.cases.DragDownload.make({ id }))),
		RightClickedDownload: ($, { id, x, y }) =>
			$.run(send(ShellCommand.cases.ShowDownloadMenu.make({ id, x: Math.round(x), y: Math.round(y) }))),
	},
	subscriptions: ({ model }) => [
		Subscription.make(
			"browserState",
			Stream.unwrap(
				ShellBridge.useSync((bridge) => bridge.statesWhen((state) => openOf(state) !== null)),
			).pipe(
				// The time comes from Effect's clock, so a test can say when "3 days ago" is counted from.
				Stream.mapEffect((state) =>
					Effect.map(Clock.currentTimeMillis, (now) =>
						DownloadsMessage.ChangedBrowserState({ state, now }),
					),
				),
			),
		),
		// A row's menu open over the card takes Escape for itself.
		openOf(model.browser) !== null &&
			model.browser?.menu === null &&
			HtmlSubscription.onDocument("keydown", ({ key }) =>
				key === "Escape" ? DownloadsMessage.PressedEscape() : undefined,
			),
	],
	view: (h, model) => {
		const leaving = openOf(model.browser) === null
		const browser = leaving ? model.leaving : model.browser
		const open = openOf(browser)
		if (browser === null || open === null) return h.stack
		const peek = !open.expanded
		const base = h.popover
			.theme(barkThemes.downloads)
			.open(!leaving)
			.trigger("hover")
			.width(open.expanded ? "regular" : "auto")
			.title("Downloads")
			.on("dismiss", () => DownloadsMessage.PressedOutside())
			.children(
				...(peek
					? [
							h
								.extension(DownloadsPeek, {})
								.on("enter", () => DownloadsMessage.EnteredCard())
								.on("leave", () => DownloadsMessage.LeftCard())
								.children(...Peek(h, browser, model.now)),
						]
					: Big(h, browser, model.now)),
			)
		return open.anchor === null
			? base
			: base.anchor(
					h
						.extension(DownloadsBucket, {})
						.on("enter", () => DownloadsMessage.EnteredCard())
						.on("leave", () => DownloadsMessage.LeftCard())
						.on("press", () => DownloadsMessage.ClickedBucket()),
				)
	},
})

export const Downloads = DownloadsNoDeps.pipe(
	Component.provide(Layer.mergeAll(WaitToClose.layer, WaitForExit.layer, SendShellCommand.layer)),
)
