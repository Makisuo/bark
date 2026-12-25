/**
 * Settings ▸ Privacy: Bark's own blocking of ads and trackers and the lists it downloads, usage data, and Clear
 * Browsing Data. What to clear is this page's own choice, kept while another section shows and from one opening
 * to the next; a Clear asked to confirm is put back as the sheet opens, takes Escape or
 * shows another profile (`signals.ts`).
 */
import {
	type BlockingSubscription,
	BrowserState,
	BrowsingData,
	CLEAR_RANGES,
	ClearRange,
	clearRangeLabel,
	DEFAULT_BROWSING_DATA,
	ShellCommand,
} from "@bark/protocol"
import { Component, UiSchema } from "@effect/ui"
import { Schema } from "effect"
import { barkScreen } from "../tessera/screen.ts"
import { bytes } from "../download-text.ts"
import { send, SendShellCommand } from "../SendShellCommand.ts"
import { DraftEvents, foundSetting, type PutBack, scrolledTo, SheetSignal, sheetSignals } from "./signals.ts"
import { activeProfileOf, TsGroup, TsPage, TsRow, TsSegmented, TsSwitch, SettingRow } from "./ts-parts.ts"
import { settingsStyles } from "../design/index.ts"

/** What of browsing a switch in Settings ▸ Privacy forgets. */
const ClearKind = Schema.Literals(["history", "cookies", "cache", "downloads"])
type ClearKind = typeof ClearKind.Type

/** Where clearing is: choosing what to clear, asked to confirm it, or done until the choice changes. */
const ClearStep = Schema.Literals(["Choosing", "Confirming", "Cleared"])

const PrivacyMessage = UiSchema.TaggedEnum({
	Signaled: { signal: SheetSignal },
	FoundSetting: { title: Schema.String },
	ClickedUsageSharing: { enabled: Schema.Boolean },
	ClickedContentBlocking: { enabled: Schema.Boolean },
	ClickedBlockingList: { id: Schema.String, enabled: Schema.Boolean },
	ClickedUpdateBlockingLists: {},
	ClickedPrivacyPolicy: {},
	ClickedClearRange: { range: ClearRange },
	ClickedClearKind: { kind: ClearKind },
	ClickedClear: {},
	ClickedConfirmClear: {},
	ClickedCancelClear: {},
	ClickedStorage: {},
})

const PrivacyModel = Schema.Struct({
	/** What Clear Browsing Data will forget, chosen before it is confirmed. */
	clearing: BrowsingData,
	clearStep: ClearStep,
	storageShown: Schema.Int,
})
type PrivacyModel = typeof PrivacyModel.Type

const PrivacyDef = barkScreen({
	name: "PrivacySettings",
	props: BrowserState,
	model: PrivacyModel,
	message: PrivacyMessage,
	events: DraftEvents,
})
type H = Component.Helper<typeof PrivacyDef>
type Up = Component.Update<PrivacyModel, typeof PrivacyMessage.Type, typeof DraftEvents.Type, BrowserState>

/** Escape puts a Clear asked to confirm back, wherever the sheet is. */
const putBackOf = (model: PrivacyModel): PutBack => (model.clearStep === "Confirming" ? "Always" : "Nothing")

/** `$.evolve(patch)`, telling the sheet when it changes what Escape would put back. */
const evolve = ($: Up, patch: Partial<PrivacyModel>) => {
	const putBack = putBackOf({ ...$.model, ...patch })
	return putBack === putBackOf($.model)
		? $.evolve(patch)
		: $.evolve(patch).emit(DraftEvents.ChangedPutBack({ putBack }))
}

/** What each switch under Clear Browsing Data forgets, and what clearing it costs. */
const CLEAR_KINDS: ReadonlyArray<{
	readonly kind: ClearKind
	readonly label: string
	readonly detail: (range: ClearRange) => string
}> = [
	{
		kind: "history",
		label: "Browsing history",
		detail: (range) =>
			range === "AllTime"
				? "Pages visited, closed tabs, and each tab's Back and Forward."
				: "Pages you last visited during this period.",
	},
	{
		kind: "cookies",
		label: "Cookies and site data",
		detail: () =>
			"Clears all cookies and site data, regardless of time range. Signs you out of most sites.",
	},
	{
		kind: "cache",
		label: "Cached images and files",
		detail: () => "Clears the entire cache. Sites may load more slowly at first.",
	},
	{
		kind: "downloads",
		label: "Downloads list",
		detail: () => "Removes entries from the list. Your files stay on disk.",
	},
]

/** Whether anything is chosen to clear. */
const clearsAnything = (data: BrowsingData) => data.history || data.cookies || data.cache || data.downloads

/** What the confirmation names: the chosen kinds, in words. */
export const clearSummary = (data: BrowsingData): string => {
	const kinds = CLEAR_KINDS.filter(({ kind }) => data[kind]).map(({ label }) => label.toLowerCase())
	const listed =
		kinds.length <= 1 ? (kinds[0] ?? "") : `${kinds.slice(0, -1).join(", ")} and ${kinds.at(-1) ?? ""}`
	const range =
		data.range === "AllTime" ? "from all time" : `from the ${clearRangeLabel(data.range).toLowerCase()}`
	return data.range === "Today" ? `Clear ${listed} from today?` : `Clear ${listed} ${range}?`
}

/**
 * Settings ▸ Privacy's Clear Browsing Data: for the active profile, a time range and what to forget, then
 * Clear, which asks once more before the shell forgets it (`ClearBrowsingData`).
 */
const BrowsingDataGroup = (h: H, browser: BrowserState, model: PrivacyModel) => {
	const profile = activeProfileOf(browser)
	const { clearing } = model
	const foot =
		model.clearStep === "Confirming"
			? h.stack
					.style(settingsStyles.groupFoot())
					.axis("horizontal")
					.align("center")
					.children(
						h.banner.tone("neutral").description(clearSummary(clearing)),
						h.stack
							.axis("horizontal")
							.density("tight")
							.children(
								h.button
									.variant("danger")
									.label("Clear")
									.on("press", PrivacyMessage.ClickedConfirmClear()),
								h.button
									.variant("ghost")
									.label("Cancel")
									.on("press", PrivacyMessage.ClickedCancelClear()),
							),
					)
			: h.stack
					.style(settingsStyles.groupFoot())
					.axis("horizontal")
					.align("center")
					.children(
						model.clearStep === "Cleared" && h.badge.icon("check").label("Cleared"),
						h.button
							.variant("secondary")
							.destructive()
							.disabled(!clearsAnything(clearing))
							.label("Clear browsing data…")
							.on("press", PrivacyMessage.ClickedClear()),
					)
	return h.section
		.appearance("sidebar")
		.title("Clear browsing data")
		.ref(SettingRow.at("Clear browsing data"))
		.children(
			h.text
				.style(settingsStyles.intro())
				.tone("muted")
				.children(`Only data in ${profile?.name ?? "this profile"} will be cleared.`),
			h.frame.surface("card").children(
				TsRow(
					h,
					"Time range",
					null,
					TsSegmented(
						h,
						"Time range",
						CLEAR_RANGES.map((range) => ({ value: range, label: clearRangeLabel(range) })),
						clearing.range,
						(range) => PrivacyMessage.ClickedClearRange({ range }),
					),
				),
				...CLEAR_KINDS.map(({ kind, label, detail }) =>
					TsRow(
						h,
						label,
						detail(clearing.range),
						TsSwitch(h, label, clearing[kind], () => PrivacyMessage.ClickedClearKind({ kind })),
					),
				),
			),
			foot,
		)
}

const numberFormat = new Intl.NumberFormat("en-US")

/** What a downloaded list's row says of it. */
const blockingListDetail = (list: BlockingSubscription, updating: boolean): string =>
	!list.enabled
		? "Off. Downloaded from its publisher when turned on."
		: list.failed
			? list.rules === null
				? "Could not be downloaded. Bark tries again later."
				: `${numberFormat.format(list.rules)} rules. The last update failed, so Bark uses the copy it has.`
			: list.rules === null
				? updating
					? "Downloading…"
					: "Waiting to download."
				: `${numberFormat.format(list.rules)} rules.`

/** The global switch and the lists Bark downloads from their publishers. */
const BlockingGroup = (h: H, browser: BrowserState) => {
	const { contentBlocking: blocking } = browser
	const anyList = blocking.subscriptions.some((list) => list.enabled)
	return TsGroup(h, "Ads and trackers", [
		TsRow(
			h,
			"Block ads and trackers",
			blocking.enabled
				? `Blocks requests to ad and tracker domains on every site, with ${numberFormat.format(blocking.rules)} rules. Pause it for a site in its site controls.`
				: "Pages load everything they ask for.",
			TsSwitch(h, "Block ads and trackers", blocking.enabled, (enabled) =>
				PrivacyMessage.ClickedContentBlocking({ enabled }),
			),
		),
		...(blocking.enabled
			? [
					...blocking.subscriptions.map((list) =>
						TsRow(
							h,
							list.name,
							blockingListDetail(list, blocking.updating),
							TsSwitch(h, list.name, list.enabled, (enabled) =>
								PrivacyMessage.ClickedBlockingList({ id: list.id, enabled }),
							),
						),
					),
					TsRow(
						h,
						"Update lists",
						"Bark updates enabled lists from their publishers when they’re a day old at launch or a week old while Bark runs.",
						h.button
							.variant("secondary")
							.disabled(!anyList || blocking.updating)
							.label(blocking.updating ? "Updating…" : "Update Now")
							.on("press", PrivacyMessage.ClickedUpdateBlockingLists()),
					),
				]
			: []),
	])
}

/** Whether usage is shared, and the policy that says what that means. */
const UsageGroup = (h: H, browser: BrowserState) =>
	TsGroup(h, "Usage data", [
		TsRow(
			h,
			"Share anonymous usage",
			"Bark reports feature use, tab counts and errors under a random ID. Reports exclude page addresses, file paths and what you type. When off, Bark only sends a daily open count with a new random ID.",
			TsSwitch(h, "Share anonymous usage", browser.usageSharing, (enabled) =>
				PrivacyMessage.ClickedUsageSharing({ enabled }),
			),
		),
		TsRow(
			h,
			"Privacy policy",
			"See what Bark shares and what stays on this computer.",
			h.button.variant("secondary").label("Read").on("press", PrivacyMessage.ClickedPrivacyPolicy()),
		),
	])

const storageNames = {
	LocalStorage: "Local storage",
	IndexedDB: "IndexedDB",
	ServiceWorker: "Service workers",
	CacheStorage: "Cache storage",
	FileSystem: "Private files",
}

const StorageGroup = (h: H, { websiteStorage: store }: BrowserState, shown: number) => {
	if (!store) return null
	return TsGroup(h, "Website storage", [
		TsRow(
			h,
			"Saved by Bark",
			"Encrypted copies of local storage for this profile.",
			h.text.tone("muted").children(`${bytes(store.mirrorBytes)} of ${bytes(store.budget)}`),
		),
		shown > 0 && !store.locations.length && TsRow(h, "No website storage observed", null),
		...store.locations
			.slice(0, shown)
			.map(({ origin, engine, kinds, usage, quota, partition, persisted }) =>
				TsRow(
					h,
					origin + " · " + engine,
					[
						...kinds.map((kind) => storageNames[kind]),
						...(partition !== null
							? [
									partition.startsWith("embedded:")
										? "Embedded on " + partition.slice(9)
										: "Partitioned",
								]
							: []),
						...(persisted ? ["Persistent"] : []),
					].join(" · ") || "Site data",
					usage !== undefined &&
						h.text
							.tone("muted")
							.children(`~${bytes(usage)}${quota !== undefined ? " of " + bytes(quota) : ""}`),
				),
			),
		(!shown || shown < store.locations.length) &&
			h.button
				.variant("secondary")
				.label(shown ? "Show more sites" : "Show site storage")
				.on("press", PrivacyMessage.ClickedStorage()),
	])
}

export const PrivacySettings = PrivacyDef.make({
	init: () => ({ storageShown: 0, clearing: DEFAULT_BROWSING_DATA, clearStep: "Choosing" as const }),
	update: {
		FoundSetting: ($, { title }) => $.run(scrolledTo(title)),
		Signaled: ($, { signal }) =>
			SheetSignal.match(signal, {
				// What to clear stays chosen; a Clear asked to confirm, or done, starts over.
				OpenedSheet: () => evolve($, { clearStep: "Choosing", storageShown: 0 }),
				ClosedSheet: () => $.model,
				// The question named the last profile's data, and Clear would forget this one's.
				SwitchedProfile: () => evolve($, { clearStep: "Choosing", storageShown: 0 }),
				ReceivedExtensions: () => $.model,
				PressedEscape: ({ page }) =>
					page === "Privacy" ? evolve($, { clearStep: "Choosing" }) : $.model,
			}),
		ClickedUsageSharing: ($, { enabled }) =>
			$.run(send(ShellCommand.cases.SetUsageSharing.make({ enabled }))),
		ClickedPrivacyPolicy: ($) => $.run(send(ShellCommand.cases.ShowPrivacyPolicy.make({}))),
		ClickedContentBlocking: ($, { enabled }) =>
			$.run(send(ShellCommand.cases.SetContentBlocking.make({ enabled }))),
		ClickedBlockingList: ($, { id, enabled }) =>
			$.run(send(ShellCommand.cases.SetBlockingList.make({ id, enabled }))),
		ClickedUpdateBlockingLists: ($) => $.run(send(ShellCommand.cases.UpdateBlockingLists.make({}))),
		ClickedClearRange: ($, { range }) =>
			evolve($, { clearing: { ...$.model.clearing, range }, clearStep: "Choosing" }),
		ClickedClearKind: ($, { kind }) =>
			evolve($, {
				clearing: { ...$.model.clearing, [kind]: !$.model.clearing[kind] },
				clearStep: "Choosing",
			}),
		ClickedClear: ($) =>
			clearsAnything($.model.clearing) ? evolve($, { clearStep: "Confirming" }) : $.model,
		ClickedConfirmClear: ($) =>
			$.model.clearStep !== "Confirming"
				? $.model
				: evolve($, { clearStep: "Cleared" }).run(
						send(ShellCommand.cases.ClearBrowsingData.make({ data: $.model.clearing })),
					),
		ClickedStorage: ($) => {
			const next = $.evolve({ storageShown: $.model.storageShown + 10 })
			return $.model.storageShown
				? next
				: next.run(send(ShellCommand.cases.RefreshWebsiteStorage.make({})))
		},
		ClickedCancelClear: ($) => evolve($, { clearStep: "Choosing" }),
	},
	subscriptions: () => [
		sheetSignals((signal) => PrivacyMessage.Signaled({ signal })),
		foundSetting((title) => PrivacyMessage.FoundSetting({ title })),
	],
	view: (h, model) =>
		TsPage(h).children(
			BlockingGroup(h, h.props),
			UsageGroup(h, h.props),
			BrowsingDataGroup(h, h.props, model),
			StorageGroup(h, h.props, model.storageShown),
		),
}).pipe(Component.provide(SendShellCommand.layer))
