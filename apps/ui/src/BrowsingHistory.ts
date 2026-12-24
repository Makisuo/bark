/**
 * Browsing History (`⌘Y`): the active profile's full visit journal, paged from the shell one screen at a
 * time (`Channel.visitPage`). Only the current page lives in this overlay; Private profiles never open it.
 *
 * It is a Tessera screen (`barkScreen`), drawn in the overlay's view while `BrowserState.overlay` is `History`
 * (and while it fades out): a sheet like the Archive's, its search field over date/visibility filters, a
 * day-grouped listbox of visits, and a pagination footer.
 */
import {
	BrowserState,
	hasOverlay,
	isRemembered,
	ShellCommand,
	titleFrom,
	VisitPage,
	VISITS_PER_PAGE,
	type VisitFilter,
} from "@bark/protocol"
import { Component, Renderer, Subscription, UiSchema } from "@effect/ui"
import { HtmlSubscription } from "@effect/ui/html"
import { TesseraCommand, TextField, UI } from "@mapletechlabs/tessera/ui"
import { Effect, Layer, Schema, Stream } from "effect"
import { barkScreen } from "./tessera/screen.ts"
import { barkThemes, paletteStyles } from "./design/index.ts"
import { ShellBridge } from "./ShellBridge.ts"
import { send, SendShellCommand } from "./SendShellCommand.ts"
import {
	closeOverlay,
	finishExit,
	PALETTE_EXIT_MS,
	silent,
	WaitForExit,
	waitForExit,
} from "./overlay-exit.ts"
import { Favicon, Glyph } from "./tessera/extensions.ts"

const BrowsingHistoryMessage = UiSchema.TaggedEnum({
	ChangedBrowserState: { browser: BrowserState },
	ReceivedPage: { page: VisitPage },
	ChangedQuery: TextField.ChangePayload.fields,
	SettledSearch: { request: Schema.Int },
	ChangedDate: { ...TextField.ChangePayload.fields, end: Schema.Boolean },
	ToggledHidden: {},
	ClickedReset: {},
	ClickedRetry: {},
	ClickedPage: { offset: Schema.Int },
	ClickedRemove: { id: Schema.Int },
	HoveredRow: { index: Schema.Int },
	ClickedRow: { id: Schema.Int },
	PressedKey: { chord: Schema.String },
	ClickedClose: {},
	PressedOutside: {},
	CompletedWaitForExit: {},
})

const BrowsingHistoryModel = Schema.Struct({
	browser: Schema.NullOr(BrowserState),
	/** What the sheet showed when it closed, which it keeps showing while it fades. */
	leaving: Schema.NullOr(BrowserState),
	request: Schema.Int,
	page: Schema.NullOr(VisitPage),
	query: TextField.State,
	start: TextField.State,
	end: TextField.State,
	hidden: Schema.Boolean,
	removing: Schema.Boolean,
	typing: Schema.Boolean,
	highlighted: Schema.Int,
})
type BrowsingHistoryModel = typeof BrowsingHistoryModel.Type

const HistoryDef = barkScreen({
	name: "BrowsingHistory",
	model: BrowsingHistoryModel,
	message: BrowsingHistoryMessage,
})
type H = Component.Helper<typeof HistoryDef>
type Visit = VisitPage["rows"][number]

const Query = Renderer.ref("History.query")
const KEYS = ["ArrowDown", "ArrowUp", "Enter", "Escape"]
const MAX_DATE_MS = 8.64e15
const day = new Intl.DateTimeFormat(undefined, { dateStyle: "full" })
const time = new Intl.DateTimeFormat(undefined, { timeStyle: "medium", hourCycle: "h23" })

const formatDay = (at: number) =>
	Number.isFinite(at) && Math.abs(at) <= MAX_DATE_MS ? day.format(at) : "Unknown date"
const formatTime = (at: number) => (Number.isFinite(at) && Math.abs(at) <= MAX_DATE_MS ? time.format(at) : "")

const activeProfile = (browser: BrowserState | null) =>
	browser?.profiles.find((profile) => profile.id === browser.activeProfileId)

const isOpen = (browser: BrowserState | null) =>
	hasOverlay(browser, "History") && activeProfile(browser)?.private === false

/** The state it draws: the browser's while it is open, and the one it closed on while it fades. */
const shownOf = (model: BrowsingHistoryModel) => (isOpen(model.browser) ? model.browser : model.leaving)

// Date inputs are local calendar dates. Adding one calendar day handles DST boundaries.
function boundary(value: string, next = false) {
	if (!value) return null
	if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
	const date = new Date(value + "T00:00:00")
	// Reject calendar overflows JS would silently roll into the next month (e.g. 2026-02-30).
	if (date.getDate() !== Number(value.slice(-2))) return null
	if (next) date.setDate(date.getDate() + 1)
	return Number.isFinite(date.getTime()) ? date.getTime() : null
}

/** Whether a shorter string is still a valid prefix of `YYYY-MM-DD`, so typing does not flash errors. */
const partialDate = (value: string) =>
	value.length > 0 && value.length < 10 && /^\d{1,4}(-\d{0,2}(-\d{0,2})?)?$/.test(value)

const dateErrorOf = (startText: string, endText: string): string | null => {
	const startBad = startText !== "" && !partialDate(startText) && boundary(startText) === null
	const endBad = endText !== "" && !partialDate(endText) && boundary(endText) === null
	if (startBad || endBad) return "Enter a valid date as YYYY-MM-DD."
	const from = boundary(startText)
	const to = boundary(endText)
	if (from !== null && to !== null && from > to) return "Choose an end date on or after the start date."
	return null
}

const load = (
	$: Component.Step<BrowsingHistoryModel, typeof BrowsingHistoryMessage.Type, never>,
	patch: Partial<BrowsingHistoryModel>,
	offset = 0,
	id?: number,
) => {
	const next = $.evolve({
		page: id === undefined ? null : $.model.page,
		removing: id !== undefined,
		typing: false,
		highlighted: id === undefined ? 0 : $.model.highlighted,
		request: $.model.request + 1,
		...patch,
	})
	const model = next.model
	if (!isOpen(model.browser) || model.browser === null) return next
	if (
		dateErrorOf(model.start.text, model.end.text) !== null ||
		partialDate(model.start.text) ||
		partialDate(model.end.text)
	)
		return next
	const filter: VisitFilter = {
		text: model.query.text,
		from: boundary(model.start.text),
		until: boundary(model.end.text, true),
		includeHidden: model.hidden,
		offset,
	}
	const args = { profile: model.browser.activeProfileId, request: model.request, filter }
	return next.run(
		send(
			id === undefined
				? ShellCommand.cases.QueryVisits.make(args)
				: ShellCommand.cases.ForgetVisit.make({ ...args, id }),
		),
	)
}

const currentVisit = (model: BrowsingHistoryModel, id: number) =>
	model.page?.request === model.request ? model.page.rows.find((row) => row.id === id) : undefined

const visitCount = (page: VisitPage | null) => {
	if (!page || page.failed) return ""
	const { total, offset, rows } = page
	if (total < 2) return total === 1 ? "1 visit" : "0 visits"
	const start = (offset + 1).toLocaleString()
	const end = (offset + rows.length).toLocaleString()
	return `${start}–${end} of ${total.toLocaleString()} visits`
}

// Never fetch favicons for history. A site's local monogram is stable across its visits.
const VisitRow = (h: H, row: Visit, index: number, highlighted: number) => {
	const url = URL.parse(row.url)
	const link = url !== null && isRemembered(row.url)
	const embedded = url?.protocol === "data:"
	if (url) {
		url.username = ""
		url.password = ""
	}
	const address = embedded ? "Embedded page" : (url?.href ?? row.url)
	const host = link ? url.hostname.replace(/^www\./, "") : ""
	const title =
		embedded || titleFrom(row.title ?? "") === "" || row.title === row.url ? host || address : row.title
	const detail = [
		link ? address.replace(/^https?:\/\//i, "") : address,
		row.hidden ? "Hidden" : "",
		row.source,
	]
		.filter((part) => part !== "")
		.join(" · ")
	return h.item
		.key(String(row.id))
		.title(title)
		.detail(detail)
		.current(index === highlighted)
		.disabled(!link)
		.leading(
			host
				? h.extension(Favicon, { title: host, favicon: null })
				: h.extension(Glyph, { name: "folder" }),
		)
		.trailing(h.text.tone("muted").children(formatTime(row.at)))
		.actions(
			h.button
				.variant("ghost")
				.icon("close")
				.iconOnly()
				.label("Remove visit to " + title)
				.on("press", () => BrowsingHistoryMessage.ClickedRemove({ id: row.id })),
		)
		.on("hover", () => BrowsingHistoryMessage.HoveredRow({ index }))
		.on("press", () => BrowsingHistoryMessage.ClickedRow({ id: row.id }))
}

const groupByDay = (rows: ReadonlyArray<Visit>) => {
	const groups: Array<{ readonly date: string; readonly items: Array<{ row: Visit; index: number }> }> = []
	for (const [index, row] of rows.entries()) {
		const date = formatDay(row.at)
		const last = groups.at(-1)
		if (last && last.date === date) last.items.push({ row, index })
		else groups.push({ date, items: [{ row, index }] })
	}
	return groups
}

const resetFields = (model: BrowsingHistoryModel) => ({
	query: TextField.set(model.query, ""),
	start: TextField.set(model.start, ""),
	end: TextField.set(model.end, ""),
	page: null,
	hidden: false,
	removing: false,
	typing: false,
	highlighted: 0,
})

export const BrowsingHistory = HistoryDef.make({
	init: () => ({
		browser: null,
		leaving: null,
		request: 0,
		page: null,
		query: TextField.empty,
		start: TextField.empty,
		end: TextField.empty,
		hidden: false,
		removing: false,
		typing: false,
		highlighted: 0,
	}),
	update: {
		ChangedBrowserState: ($, { browser }) => {
			const wasOpen = isOpen($.model.browser)
			if (!isOpen(browser)) {
				return wasOpen
					? $.evolve({
							...resetFields($.model),
							browser,
							leaving: $.model.browser,
						}).run(waitForExit(PALETTE_EXIT_MS, BrowsingHistoryMessage.CompletedWaitForExit()))
					: $.evolve({ browser })
			}
			if (wasOpen && browser.activeProfileId === $.model.browser?.activeProfileId)
				return $.evolve({ browser })
			return load($, { ...resetFields($.model), browser, leaving: null }).run(
				TesseraCommand.focus(Query, silent),
			)
		},
		ReceivedPage: ($, { page }) => {
			if (page.profile !== $.model.browser?.activeProfileId || page.request !== $.model.request)
				return $.model
			const count = page.rows.length
			return $.evolve({
				page,
				highlighted: count === 0 ? 0 : Math.max(0, Math.min($.model.highlighted, count - 1)),
			})
		},
		ChangedQuery: ($, edit) => {
			const query = TextField.changed($.model.query, edit)
			return query === $.model.query
				? $.model
				: $.evolve({ query, typing: true, request: $.model.request + 1, page: null, highlighted: 0 })
		},
		SettledSearch: ($, { request }) =>
			$.model.typing && request === $.model.request ? load($, { request }) : $.model,
		ChangedDate: ($, { end, ...edit }) => {
			const prev = end ? $.model.end : $.model.start
			const next = TextField.changed(prev, edit)
			if (next === prev) return $.model
			const patch = end ? { end: next } : { start: next }
			const startText = end ? $.model.start.text : next.text
			const endText = end ? next.text : $.model.end.text
			if (partialDate(startText) || partialDate(endText)) return $.evolve(patch)
			return load($, patch)
		},
		ToggledHidden: ($) => load($, { hidden: !$.model.hidden }),
		ClickedReset: ($) => load($, resetFields($.model)).run(TesseraCommand.focus(Query, silent)),
		ClickedRetry: ($) => load($, {}).run(TesseraCommand.focus(Query, silent)),
		ClickedPage: ($, { offset }) => load($, {}, offset).run(TesseraCommand.focus(Query, silent)),
		ClickedRemove: ($, { id }) =>
			currentVisit($.model, id) ? load($, {}, $.model.page?.offset, id) : $.model,
		HoveredRow: ($, { index }) => $.evolve({ highlighted: index }),
		ClickedRow: ($, { id }) => {
			const row = currentVisit($.model, id)
			return row && isRemembered(row.url) && URL.canParse(row.url)
				? $.run(send(ShellCommand.cases.OpenTab.make({ input: row.url })))
				: $.model
		},
		PressedKey: ($, { chord }) => {
			if (chord === "Escape") return $.run(closeOverlay)
			const rows = $.model.page?.request === $.model.request ? $.model.page.rows : []
			const step = (by: number) =>
				rows.length === 0
					? $.model
					: $.evolve({ highlighted: ($.model.highlighted + by + rows.length) % rows.length })
			if (chord === "ArrowDown") return step(1)
			if (chord === "ArrowUp") return step(-1)
			const row = rows[$.model.highlighted]
			return row && isRemembered(row.url) && URL.canParse(row.url)
				? $.run(send(ShellCommand.cases.OpenTab.make({ input: row.url })))
				: $.model
		},
		ClickedClose: ($) => $.run(closeOverlay),
		PressedOutside: ($) => {
			if (isOpen($.model.browser)) return $.run(closeOverlay)
			return $.model.leaving === null ? $.model : $.evolve({ leaving: null }).run(finishExit)
		},
		CompletedWaitForExit: ($) =>
			$.model.leaving === null ? $.model : $.evolve({ leaving: null }).run(finishExit),
	},
	subscriptions: ({ model }) => [
		// A full-text scan happens in the shell. Only ask once after a burst of keystrokes.
		model.typing &&
			Subscription.make("search", model.request, (request) =>
				Stream.fromEffect(
					Effect.sleep("120 millis").pipe(
						Effect.as(BrowsingHistoryMessage.SettledSearch({ request })),
					),
				),
			),
		Subscription.make(
			"browser",
			Stream.unwrap(ShellBridge.useSync((bridge) => bridge.statesWhen(isOpen))).pipe(
				Stream.map((browser) => BrowsingHistoryMessage.ChangedBrowserState({ browser })),
			),
		),
		Subscription.make(
			"page",
			Stream.unwrap(ShellBridge.useSync((bridge) => bridge.visitPages)).pipe(
				Stream.map((page) => BrowsingHistoryMessage.ReceivedPage({ page })),
			),
		),
		isOpen(model.browser) &&
			HtmlSubscription.onDocument("keydown", ({ key, composing, defaultPrevented }) =>
				key === "Escape" && !composing && !defaultPrevented
					? BrowsingHistoryMessage.PressedKey({ chord: key })
					: undefined,
			),
	],
	view: (h, model) => {
		const browser = shownOf(model)
		const open = isOpen(model.browser)
		const active = activeProfile(browser)
		const page = model.page
		const rows = page?.rows ?? []
		const total = page?.total ?? 0
		const offset = page?.offset ?? 0
		const dateError = dateErrorOf(model.start.text, model.end.text)
		const hasFilter =
			model.query.text !== "" || model.start.text !== "" || model.end.text !== "" || model.hidden
		return h.sheet
			.annotate(UI.Presentation, "custom")
			.theme(barkThemes.palette)
			.open(open)
			.chrome("none")
			.placement("top")
			.width("wide")
			.detent("large")
			.title("Browsing History")
			.on("dismiss", () => BrowsingHistoryMessage.PressedOutside())
			.children(
				browser !== null && [
					h.searchField
						.ref(Query)
						.appearance("bare")
						.label("Search history")
						.placeholder("Search titles, sites and URLs…")
						.value(model.query)
						.keys(KEYS)
						.leading(h.extension(Glyph, { name: "reopen" }))
						.trailing(
							active && h.text.tone("muted").children(active.name),
							h.button
								.variant("secondary")
								.circle()
								.icon("close")
								.iconOnly()
								.label("Close")
								.on("press", () => BrowsingHistoryMessage.ClickedClose()),
						)
						.on("change", (edit) => BrowsingHistoryMessage.ChangedQuery(edit))
						.on("key", ({ chord }) => BrowsingHistoryMessage.PressedKey({ chord })),
					h.stack
						.style(paletteStyles.band)
						.axis("horizontal")
						.align("center")
						.children(
							h.textField
								.label("From")
								.placeholder("YYYY-MM-DD")
								.value(model.start)
								.error(dateError ?? undefined)
								.on("change", (edit) =>
									BrowsingHistoryMessage.ChangedDate({ ...edit, end: false }),
								),
							h.textField
								.label("To")
								.placeholder("YYYY-MM-DD")
								.value(model.end)
								.error(dateError ?? undefined)
								.on("change", (edit) =>
									BrowsingHistoryMessage.ChangedDate({ ...edit, end: true }),
								),
							h.button
								.variant("secondary")
								.toggle()
								.selected(model.hidden)
								.label("Include hidden")
								.on("press", () => BrowsingHistoryMessage.ToggledHidden()),
							h.spacer,
							h.button
								.variant("ghost")
								.disabled(!hasFilter)
								.label("Reset")
								.on("press", () => BrowsingHistoryMessage.ClickedReset()),
						),
					dateError !== null
						? h.banner.tone("danger").description(dateError)
						: page?.failed
							? h.banner
									.tone("danger")
									.description(
										model.removing
											? "Could not confirm removal of this visit."
											: "Could not load history.",
									)
									.actions(
										h.button
											.style(paletteStyles.bannerAction)
											.variant("secondary")
											.label("Reload history")
											.on("press", () => BrowsingHistoryMessage.ClickedRetry()),
									)
							: rows.length === 0
								? h.emptyState.description(
										!page
											? "Loading history…"
											: model.query.text || model.start.text || model.end.text
												? "No matching visits. Try another search or date range."
												: "No visits in this profile yet.",
									)
								: h.list
										.key(String(offset))
										.role("listbox")
										.label("Visits")
										.children(
											groupByDay(rows).map(({ date, items }) =>
												h.section
													.key(date)
													.appearance("eyebrow")
													.title(date)
													.children(
														items.map(({ row, index }) =>
															VisitRow(h, row, index, model.highlighted),
														),
													),
											),
										),
					h.stack
						.style(paletteStyles.band)
						.axis("horizontal")
						.align("center")
						.children(
							h.text.style(paletteStyles.bandText).tone("muted").children(visitCount(page)),
							h.button
								.variant("secondary")
								.disabled(offset === 0)
								.label("Newer")
								.on("press", () =>
									BrowsingHistoryMessage.ClickedPage({ offset: offset - VISITS_PER_PAGE }),
								),
							h.button
								.variant("secondary")
								.disabled(offset + rows.length >= total)
								.label("Older")
								.on("press", () =>
									BrowsingHistoryMessage.ClickedPage({ offset: offset + VISITS_PER_PAGE }),
								),
						),
				],
			)
	},
}).pipe(Component.provide(Layer.mergeAll(WaitForExit.layer, SendShellCommand.layer)))
