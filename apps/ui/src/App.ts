/**
 * The browser's own UI: a Dia-style top bar over an Arc-style sidebar. The top bar runs across the window:
 * the window controls with the sidebar toggle and navigation, the address, and at its right end the pinned
 * extensions and the site controls' button (`SiteControls.ts` draws their popover). The sidebar, from the
 * top: the Favorites grid, the Pinned tabs, a divider that clears Today, a New Tab row, the Today tabs, the
 * media player while a tab off screen plays, and the bottom bar with the profiles. Each profile's tabs are
 * a pane of their own, side by side, and a two-finger swipe slides between them as Arc's spaces do
 * (`SwipeProfiles`). The address and New Tab open the command palette (`Palette.ts`) rather than taking
 * text here. The active tab is not drawn here: the shell lays its view over the space right of the sidebar.
 * A split's panes are the shell's too; drawn here are only what shows between them, the dividers that
 * resize them and the ring round the focused one (`PagePanes`), and its one row in the sidebar.
 *
 * This file has the sidebar, `update` and `view`. Their parts are in `app/`: the messages, Model and refs
 * (`def.ts`), the tab rows (`TabRows.ts`) and Pinned's folders (`Folders.ts`),
 * the bars and the address (`Bars.ts`), the media players (`Media.ts`) and the page's place (`Page.ts`).
 */
import { endedSplitDrop, keptPinHover, renameStep, sameProfile, stillRenaming } from "./app/reconcile.ts"
import {
	BrowserState,
	hasOverlay,
	downloadProgress,
	FolderId,
	isActive,
	dragDivider,
	paneMinimum,
	evenSizes,
	paletteModeOf,
	splitOf,
	supports,
	clearedToday,
	FLOATING_EDGE_IDLE,
	floatingEdgeOut,
	type FloatingEdgeInput,
	type Profile,
	SIDEBAR_WIDTH,
	stepFloatingEdge,
	Rect,
	ShellCommand,
	SIDEBAR_NARROW_BELOW,
	type PinnedFolder,
	type Tab,
	type TabGroup,
	TabId,
	TabZone,
	type UpdatedCard,
	type UpdateState,
	updateShown,
} from "@bark/protocol"
import { Command, Component, Subscription } from "@effect/ui"
import { HtmlSubscription } from "@effect/ui/html"
import { TesseraCommand } from "@mapletechlabs/tessera"
import { Effect, Layer, Match, Result, Schema, Stream } from "effect"
import { CHECK_MS } from "./motion.ts"
import { silent } from "./overlay-exit.ts"
import {
	Dragged,
	DropSlot,
	type DropTarget,
	slotOnPinnedTab,
	pinnedIndex,
	pinnedPlaceOf,
	type PinnedRow,
	pinnedTree,
	sameSlot,
	shownTabs,
} from "./pinned.ts"
import { PREVIEW } from "./folder-preview.ts"
import { keptPicks, NO_PICKS, pick, type PickMode, pickedWith } from "./picks.ts"
import { EDGE_HOLD_MS, edgeStep, type SidebarEdge, steppedIndex } from "./space-switch.ts"
import { runAction, send, SendShellCommand } from "./SendShellCommand.ts"
import { startResize, stepResize } from "./sidebar-resize.ts"
import { ShellBridge } from "./ShellBridge.ts"
import { SELECTING_MS, selectsAhead, stillSelecting, withActive } from "./selection.ts"
import { sharedGrid, sharesGrid } from "./favorites-grid.ts"
import { activeTab, titleOf } from "./tabs.ts"
import {
	AllMenusButton,
	AppDef,
	appMenuButton,
	AppMessage,
	AppModel,
	BucketButton,
	HoveredFolderHeader,
	FolderNameInput,
	type H,
	NewMenuButton,
	profileHeaderButton,
	pinnedExtensionButton,
	SiteControlsButton,
	TabNameInput,
} from "./app/def.ts"
import {
	DragGhost,
	droppedOn,
	FavoriteGap,
	FavoriteTile,
	carriedAs,
	type Pane,
	SharedFavoriteTile,
	TabNameField,
	TodayRows,
} from "./app/TabRows.ts"
import { SidebarMods } from "./app/Mods.ts"
import { LiveFolderView, OpenPinnedRow, PinnedRows } from "./app/Folders.ts"
import { NarrowNavButtons, NavButtons, ReloadButton, SidebarAddress, TopBar, UnifiedBar } from "./app/Bars.ts"
import { MediaPlayers } from "./app/Media.ts"
import { EmptyPage, PagePanes, SidePanelCard } from "./app/Page.ts"
import {
	AgentStatusBar,
	BrowserWindow,
	DownloadsBucketButton,
	EdgeTriggerZone,
	FeedbackTrigger,
	FooterStartGroup,
	NewMenuTrigger,
	NewTabRow,
	PageStage,
	ProfileCarousel,
	ProfileHeaderBar,
	ProfilePaneView,
	ProfileSpaceButton,
	ProfileSpacesNav,
	SidebarFooter,
	SidebarResizeEdge,
	SidebarShell,
	SidebarTitlebar,
	TabScrollList,
	UpdatedNoticeCard,
	UpdateStatusBanner,
	ZoneDivider,
} from "./tessera/chrome-shell.ts"
import { FavoriteRenameRow, LiveFolderList, TabDropArea, TabList } from "./tessera/chrome-tabs.ts"

/** How long the copy button shows its check after copying (`CHECK_MS`). */
class WaitAfterCopy extends Command.Service<WaitAfterCopy>()("address/WaitAfterCopy", {
	args: {},
	success: AppMessage,
	// A second copy restarts the wait, so the check stays for the whole time after the last one.
	mode: "switch",
}) {
	static readonly layer = this.toLayer(
		Effect.succeed(() => Effect.sleep(CHECK_MS).pipe(Effect.as(AppMessage.CompletedWaitAfterCopy()))),
	)
}

/** How long a tab clicked ahead of the shell is drawn selected without the shell saying so. */
class ExpireSelecting extends Command.Service<ExpireSelecting>()("tabs/ExpireSelecting", {
	args: {},
	success: AppMessage,
	// Each click starts the wait again: it is the last one the shell has to answer.
	mode: "switch",
}) {
	static readonly layer = this.toLayer(
		Effect.succeed(() =>
			Effect.sleep(`${SELECTING_MS} millis`).pipe(Effect.as(AppMessage.ExpiredSelecting())),
		),
	)
}

/**
 * How long the pointer rests on the bucket before the downloads peek out, so passing over it on the way to
 * somewhere else shows nothing.
 */
const HOVER_INTENT_MS = 140

/** Waits out the pointer's rest on the bucket (`HOVER_INTENT_MS`). */
class WaitForHoverIntent extends Command.Service<WaitForHoverIntent>()("bucket/WaitForHoverIntent", {
	args: {},
	success: AppMessage,
	mode: "switch",
}) {
	static readonly layer = this.toLayer(
		Effect.succeed(() =>
			Effect.sleep(HOVER_INTENT_MS).pipe(Effect.as(AppMessage.CompletedHoverIntent())),
		),
	)
}

/** Waits out the pointer's rest on a collapsed folder's header (`PREVIEW.hoverMs`) before previewing it. */
class WaitForFolderPreview extends Command.Service<WaitForFolderPreview>()("folders/WaitForFolderPreview", {
	args: {},
	success: AppMessage,
	mode: "switch",
}) {
	static readonly layer = this.toLayer(
		Effect.succeed(() =>
			Effect.sleep(PREVIEW.hoverMs).pipe(Effect.as(AppMessage.CompletedFolderHoverIntent())),
		),
	)
}

/** How long a dragged tab stays at the sidebar's side edge before the profile beside it comes in. */
class WaitAtSidebarEdge extends Command.Service<WaitAtSidebarEdge>()("tabs/WaitAtSidebarEdge", {
	args: {},
	success: AppMessage,
	// Coming to an edge again starts the wait over.
	mode: "switch",
}) {
	static readonly layer = this.toLayer(
		Effect.succeed(() =>
			Effect.sleep(`${EDGE_HOLD_MS} millis`).pipe(Effect.as(AppMessage.CompletedWaitAtSidebarEdge())),
		),
	)
}

/**
 * How long a dropped tab's card waits at the pointer for the shell to answer with the moved tab, whose new
 * row or tile flies from it. Past it the card goes on its own, as one dropped where nothing changed.
 */
const LANDING_MS = 400

/** Waits out the shell's answer to a dropped tab's move (`LANDING_MS`). */
class WaitForLanding extends Command.Service<WaitForLanding>()("tabs/WaitForLanding", {
	args: {},
	success: AppMessage,
	// Each drop waits for its own answer.
	mode: "switch",
}) {
	static readonly layer = this.toLayer(
		Effect.succeed(() =>
			Effect.sleep(`${LANDING_MS} millis`).pipe(Effect.as(AppMessage.CompletedWaitForLanding())),
		),
	)
}

/** Waits out the pointer's rest at the hidden sidebar's edge (`floating-sidebar.ts`). */
class WaitAtHiddenEdge extends Command.Service<WaitAtHiddenEdge>()("sidebar/WaitAtHiddenEdge", {
	args: { ms: Schema.Finite },
	success: AppMessage,
	// Coming back to the edge starts the wait again.
	mode: "switch",
}) {
	static readonly layer = this.toLayer(
		Effect.succeed(({ ms }) =>
			Effect.sleep(`${ms} millis`).pipe(Effect.as(AppMessage.CompletedWaitAtHiddenEdge())),
		),
	)
}

/**
 * What keeps the floating sidebar out with the pointer gone: a tab or folder dragged from it, its edge
 * pressed, a name typed in it, or a menu, the palette or a sheet over the window.
 */
const holdsSidebarOut = (model: AppModel) =>
	model.dragging !== null ||
	model.resize !== null ||
	model.renaming !== null ||
	model.renamingTab !== null ||
	coversWindow(model)

/**
 * Whether a surface over the window has the pointer: a menu, the palette, a sheet, or an extension's popup.
 * Rune's view hears the pointer leave as it takes it, and nothing more until it moves after the surface closed.
 */
const coversWindow = (model: AppModel) =>
	(model.browser?.overlay ?? null) !== null || model.browser?.extensionPopupShown === true

const showFloatingSidebar = send(ShellCommand.cases.ShowFloatingSidebar.make({}))
const hideFloatingSidebar = send(ShellCommand.cases.HideFloatingSidebar.make({}))

/**
 * The edge's step for `input` (`stepFloatingEdge`): the Model with the edge it leaves, and what it asks for,
 * in order.
 */
const edgeStepped = <M extends AppModel>(model: M, input: FloatingEdgeInput) => {
	// The pointer counts only while the edge listens: its zones are gone otherwise, but an enter or a leave
	// can be on its way as the sidebar comes back, or a page takes the screen.
	const pointer =
		input._tag !== "Docked" &&
		input._tag !== "Released" &&
		input._tag !== "Waited" &&
		input._tag !== "Blurred"
	if (pointer && !edgeListens(model.browser)) return { edge: model.edge, commands: [] }
	const step = stepFloatingEdge(model.edge, input, {
		sidebarWidth: model.browser?.sidebarWidth ?? SIDEBAR_WIDTH,
		held: holdsSidebarOut(model),
		covered: coversWindow(model),
		key: model.browser?.windowKey !== false,
	})
	const commands = Match.value(step.effect).pipe(
		Match.tagsExhaustive({
			Wait: ({ ms }) => [WaitAtHiddenEdge.make({ ms })],
			Show: ({ wait }) =>
				wait === undefined
					? [showFloatingSidebar]
					: [showFloatingSidebar, WaitAtHiddenEdge.make({ ms: wait })],
			Hide: () => [hideFloatingSidebar],
			None: () => [],
		}),
	)
	return { edge: step.edge, commands }
}

/**
 * What ending a hold does to the edge: `after` is the Model once a menu closed, a drag or a rename ended. If
 * that let the floating sidebar go, the edge hears it was released (`Released`); otherwise nothing changes.
 */
const releasedEdge = (before: AppModel, after: AppModel) =>
	holdsSidebarOut(before) && !holdsSidebarOut(after)
		? edgeStepped(after, { _tag: "Released" })
		: { edge: before.edge, commands: [] }

// Selection, width and paint updates share an immutable tab list. Keep the three
// partitions and the transition key together for as long as that list lives.
type TabLists = Record<TabZone, Tab[]>
const tabLists = new WeakMap<ReadonlyArray<Tab>, TabLists & { arrangement: string }>()
const rowsOf = (tabs: ReadonlyArray<Tab>) => {
	const cached = tabLists.get(tabs)
	if (cached) return cached
	const zones = { Favorite: new Array<Tab>(), Pinned: new Array<Tab>(), Today: new Array<Tab>() }
	const arrangement = tabs
		.map((tab) => {
			zones[tab.zone].push(tab)
			return `${tab.zone}:${tab.folder ?? ""}:${tab.id}`
		})
		.join(" ")
	const result = { ...zones, arrangement }
	tabLists.set(tabs, result)
	return result
}

/**
 * Which tabs there are, in what order and where: a change to it (pinning, a drop, a close) animates; a new
 * title or a page loading doesn't, so those commit at once.
 */
const arrangementOf = (browser: BrowserState) =>
	[
		...(browser.sharedFavoriteOrder ?? []),
		rowsOf(browser.tabs).arrangement,
		// A folder collapsing or expanding is not a change of arrangement: its rows fold away in place
		// (`.pinned-folder-body`), with the rows below following them down or up, rather than gliding.
		...browser.folders.map((folder) => `${folder.id}:${folder.parent ?? ""}:${folder.at}`),
	].join(" ")

const inZone = (browser: BrowserState | null, zone: TabZone) =>
	browser === null ? [] : rowsOf(browser.tabs)[zone]

// Drag events, the pane and the drop command all use the same tree until the next browser state.
const pinnedByState = new WeakMap<BrowserState, ReadonlyArray<PinnedRow>>()
const activePinned = (browser: BrowserState | null): ReadonlyArray<PinnedRow> => {
	if (!browser) return []
	const cached = pinnedByState.get(browser)
	if (cached) return cached
	const rows = pinnedTree(
		inZone(browser, "Pinned"),
		browser.folders.filter((folder) => folder.profile === browser.activeProfileId),
	)
	pinnedByState.set(browser, rows)
	return rows
}

/**
 * The Today tabs as the sidebar draws them: each group's tabs together where its first one is, and none of a
 * collapsed group's.
 */
const shownToday = (browser: BrowserState): ReadonlyArray<Tab> => {
	const today = inZone(browser, "Today")
	const groupOf = new Map<TabId, TabGroup>()
	for (const group of browser.groups)
		for (const id of group.tabs) if (!groupOf.has(id)) groupOf.set(id, group)
	const drawn = new Set<TabGroup>()
	return today.flatMap((tab) => {
		const group = groupOf.get(tab.id)
		if (group === undefined) return [tab]
		if (drawn.has(group)) return []
		drawn.add(group)
		return group.collapsed ? [] : today.filter((each) => groupOf.get(each.id) === group)
	})
}

/**
 * The rows ⌘/⇧-click can pick, in the sidebar's order: the shown Pinned and Today tabs of the profile on
 * screen, without a split's (a split's row draws no picks).
 */
const pickOrder = (browser: BrowserState | null): ReadonlyArray<TabId> => {
	if (browser === null) return []
	const split = new Set(browser.splits.flatMap((each) => each.tabs))
	return [...shownTabs(activePinned(browser)), ...shownToday(browser)].flatMap((tab) =>
		split.has(tab.id) ? [] : [tab.id],
	)
}

/** The Favorites the active profile's grid shows: its own, or every regular profile's while they are shared. */
const gridShown = (browser: BrowserState): ReadonlyArray<Tab> => {
	const active = browser.profiles.find((each) => each.id === browser.activeProfileId)
	return active !== undefined && sharesGrid(browser, active)
		? sharedGrid(browser).map(({ tab }) => tab)
		: inZone(browser, "Favorite").filter((tab) => !tab.sharedFrom)
}

/**
 * Where the active profile's Favorites make room for the tab a drag carries: its place among them while it
 * is over them, when it is not one of them already (a Favorite moved among the others shows a line).
 */
const roomFor = (model: AppModel, active: boolean, favorites: ReadonlyArray<Tab>) => {
	const carried = carriedOf(model)
	const slot = carried?.slot
	if (!active || carried === null || slot?._tag !== "Zone" || slot.zone !== "Favorite") return null
	if (favorites.length === 0 || favorites.some((each) => each.id === carried.id)) return null
	return Math.min(Math.max(0, slot.index), favorites.length)
}

/**
 * The tab on the pointer's card, where it would land and the tabs it carries: the one dragged, or, once
 * dropped, the one whose move the shell has yet to answer (`landing`).
 */
const carriedOf = (model: AppModel) => {
	const id = model.dragging?._tag === "Tab" ? model.dragging.id : model.draggingShared
	if (id !== null)
		return { id, slot: model.dropSlot, lifted: model.dragPicks.length > 1 ? model.dragPicks : [id] }
	return model.dragging === null ? model.landing : null
}

/** The tabs a drag carries: the picks it took along, or the one tab. */
const liftedOf = (model: AppModel): ReadonlyArray<TabId> => carriedOf(model)?.lifted ?? []

/**
 * The tab a drag carries, drawn under the pointer (`DragGhost`). A tab carried over to another profile is
 * that profile's by now, so every profile's tabs are looked in.
 */
const CarriedTab = (h: H, model: AppModel) => {
	const carried = carriedOf(model)
	if (carried === null) return null
	const id = carried.id
	const browser = model.browser
	const tab =
		browser?.tabs.find((each) => each.id === id) ??
		browser?.profiles.flatMap((profile) => profile.tabs).find((each) => each.id === id)
	if (tab === undefined) return null
	// Its tile is as wide as the active profile's grid would make it with the tab among its Favorites.
	const shown = browser === null ? [] : gridShown(browser)
	return DragGhost(
		h,
		tab,
		carriedAs(carried.slot, tab.zone),
		carried.lifted.length,
		shown.some((each) => each.id === id) ? shown.length : shown.length + 1,
	)
}

/** The picks a drag of `id` carries, when it started from one of two or more. */
const carried = (model: AppModel, id: TabId): ReadonlyArray<TabId> | undefined =>
	model.dragPicks.length > 1 && model.dragPicks.includes(id) ? model.dragPicks : undefined

/** The profile `step` away from the one on screen, none past either end. */
const profileStepped = (browser: BrowserState | null, step: number) => {
	const profiles = browser?.profiles ?? []
	const index = steppedIndex(
		profiles.findIndex((each) => each.id === browser?.activeProfileId),
		profiles.length,
		step,
	)
	return index === null ? undefined : profiles[index]
}

/**
 * Whether a tab held at `edge` goes over to a profile: there is one beside the profile on screen that way, and
 * neither is the Private one, which keeps its tabs to itself.
 */
const pagesTo = (browser: BrowserState | null, edge: SidebarEdge) => {
	const here = browser?.profiles.find((each) => each.id === browser.activeProfileId)
	const next = profileStepped(browser, edgeStep(edge))
	return here !== undefined && next !== undefined && !here.private && !next.private
}

/** A ⌘- or ⇧-click on a tab: it picks the row, or, on a row that cannot be picked, selects it as a click. */
const pickedTab = (mode: PickMode) =>
	AppDef.update(
		Match.value(mode).pipe(
			Match.when("Toggle", () => "CommandClickedTab" as const),
			Match.when("Range", () => "ShiftClickedTab" as const),
			Match.exhaustive,
		),
		($, { id }) => {
			const order = pickOrder($.model.browser)
			// A Favorite or a split's tab goes on screen as a click would, and the picks end as they do then.
			if (!order.includes(id))
				return $.evolve({ picks: NO_PICKS }).run(send(ShellCommand.cases.SelectTab.make({ id })))
			return $.evolve({
				picks: pick($.model.picks, order, $.model.browser?.activeTabId ?? null, id, mode),
			})
		},
	)

// A move changes the indices of every row it passes. Keep indices out of their handlers so those
// rows can stay mounted unchanged, even if the list moves between dragover and drop.
const resolveDrop = (model: AppModel, target: DropTarget): DropSlot | undefined => {
	if (target._tag !== "Row") return target
	const { id, fraction } = target
	const browser = model.browser
	if (!browser) return undefined
	const tab = browser.tabs.find((each) => each.id === id)
	if (tab?.zone === "Today") {
		const index = rowsOf(browser.tabs).Today.indexOf(tab)
		return DropSlot.cases.Zone.make({ zone: "Today", index: fraction < 0.5 ? index : index + 1 })
	}
	if (tab?.zone !== "Pinned") return undefined
	const place = pinnedPlaceOf(activePinned(browser), id)
	if (!place) return undefined
	// Only a single tab dragged within its own profile folds onto another.
	const folds = model.dragPicks.length < 2 && model.dragFrom === browser.activeProfileId
	return slotOnPinnedTab(tab, place.folder, place.index, fraction, model.dragging, folds)
}

/**
 * A dropped tab lands before the tab at `slot.index` in its zone or folder. The shell counts that index
 * among the other children there, so one moved down its own zone or folder lands one earlier. In Pinned
 * a tab dropped on a tab makes a folder of the two, and one dropped on a folder's header goes in first.
 */
const dropped = AppDef.update("Dropped", ($, { item, slot: target }) => {
	const released = releasedEdge($.model, { ...$.model, dragging: null })
	const ended = {
		dragging: null,
		draggingShared: null,
		dropSlot: null,
		dragPicks: [],
		dragFrom: null,
		edgeHold: null,
		dropProfile: null,
		edge: released.edge,
	}
	const cleared = $.evolve(ended).run(...released.commands)
	const slot = resolveDrop($.model, target)
	if (!slot) return cleared
	// A tab sent to move keeps its card where it was let go until the shell answers (`landing`).
	const landing = item._tag === "Tab" ? { id: item.id, slot, lifted: liftedOf($.model) } : null
	const sent = (command: ReturnType<typeof send>) =>
		landing === null
			? cleared.run(command)
			: $.evolve({ ...ended, landing })
					.run(...released.commands)
					.run(command, WaitForLanding.make({}))
	const splits = $.model.browser?.splits ?? []
	// A picked tab takes every pick along, each with its split, in the sidebar's order: those it started with,
	// which are another profile's once the drag has gone over to this one.
	const picks = item._tag === "Tab" ? carried($.model, item.id) : undefined
	const withSplits = (ids: ReadonlyArray<TabId>) => [
		...new Set(ids.flatMap((id) => splitOf(splits, id)?.tabs ?? [id])),
	]
	const moveTo = (folder: FolderId | null, index: number) =>
		item._tag === "Tab"
			? send(
					picks === undefined
						? ShellCommand.cases.MovePinnedTab.make({ id: item.id, folder, index })
						: ShellCommand.cases.MovePinnedTab.make({ id: item.id, folder, index, picks }),
				)
			: send(ShellCommand.cases.MoveFolder.make({ id: item.id, parent: folder, index }))
	const toPinned = (folder: FolderId | null, index: number) => {
		// A split's tab moves the split, as one.
		const moving = item._tag === "Tab" ? withSplits(picks ?? [item.id]) : [item.id]
		const at = pinnedIndex(activePinned($.model.browser), folder, index, moving)
		return at === null ? cleared : sent(moveTo(folder, at))
	}
	return Match.valueTags(slot, {
		Zone: ({ zone, index }) => {
			if (item._tag === "Folder") return cleared
			const browser = $.model.browser
			const owner = browser?.profiles.find((each) => each.id === browser.activeProfileId)
			if (zone === "Favorite" && browser && owner && sharesGrid(browser, owner)) {
				const shown = gridShown(browser).map((tab) => tab.id)
				const moving = picks ?? [item.id]
				const stays = (id: TabId) => !moving.includes(id)
				const landed = [
					...shown.slice(0, index).filter(stays),
					...moving,
					...shown.slice(index).filter(stays),
				]
				// Let go where it was, nothing answers, so no card waits for it.
				if (landed.length === shown.length && landed.every((id, i) => id === shown[i])) return cleared
				return sent(
					send(
						picks === undefined
							? ShellCommand.cases.MoveSharedFavorite.make({ id: item.id, index })
							: ShellCommand.cases.MoveSharedFavorite.make({ id: item.id, index, picks }),
					),
				)
			}
			const tabs = inZone($.model.browser, zone)
			// A tab in a split takes the split along, except into Favorites, where it goes alone. The shell
			// counts the index among the zone's tabs that are not moving.
			const lone = zone === "Favorite" ? [item.id] : withSplits([item.id])
			const moving: ReadonlyArray<TabId> =
				picks === undefined ? lone : zone === "Favorite" ? picks : withSplits(picks)
			const from = tabs.findIndex((tab) => moving.includes(tab.id))
			const at = tabs.slice(0, index).filter((tab) => !moving.includes(tab.id)).length
			const there = tabs.slice(from, from + moving.length)
			const inPlace = there.length === moving.length && there.every((tab, i) => tab.id === moving[i])
			if (from === at && from !== -1 && inPlace) return cleared
			const moved = { id: item.id, zone, index: at }
			return sent(
				send(
					picks === undefined
						? ShellCommand.cases.MoveTab.make(moved)
						: ShellCommand.cases.MoveTab.make({ ...moved, picks }),
				),
			)
		},
		Pinned: ({ folder, index }) => toPinned(folder, index),
		Onto: ({ tab }) => {
			if (item._tag !== "Tab" || item.id === tab) return cleared
			// A tab brought over from another profile cannot fold in with this one's: it moves (after asking).
			const here = $.model.browser?.tabs.some((each) => each.id === item.id) === true
			if (picks === undefined && here)
				return sent(send(ShellCommand.cases.CreateFolder.make({ at: tab, add: item.id })))
			// Picks dropped on a tab go where it is, together; on one of their own they stay.
			if (picks?.includes(tab) === true) return cleared
			const place = pinnedPlaceOf(activePinned($.model.browser), tab)
			return place === undefined ? cleared : toPinned(place.folder, place.index)
		},
		Into: ({ folder }) => (item.id === folder ? cleared : sent(moveTo(folder, 0))),
	})
})

/** Ends the folder's editing, if one is edited, and sends the shell `nameOf` it as its name. */
const endFolderRename = (nameOf: (model: AppModel, folder: PinnedFolder | undefined) => string) =>
	AppDef.update(($) => {
		const id = $.model.renaming
		if (id === null) return $.model
		const folder = $.model.browser?.folders.find((each) => each.id === id)
		const { edge, commands } = releasedEdge($.model, { ...$.model, renaming: null })
		const ended = $.evolve({ renaming: null, folderName: null, renamed: id, edge }).run(
			send(ShellCommand.cases.RenameFolder.make({ id, name: nameOf($.model, folder) })),
		)
		return ended.run(...commands)
	})

/** Enter, or the field losing the keyboard, keeps what was typed. */
const keptFolderName = endFolderRename((model, folder) => model.folderName ?? folder?.name ?? "")

/** Escape keeps the name it had. */
const escapedFolderName = endFolderRename((_model, folder) => folder?.name ?? "")

/** Ends the tab's editing, if one is edited, and sends the shell `nameOf` it as its name. */
const endTabRename = (nameOf: (model: AppModel, tab: Tab | undefined) => string) =>
	AppDef.update(($) => {
		const id = $.model.renamingTab
		if (id === null) return $.model
		const tab = $.model.browser?.tabs.find((each) => each.id === id)
		const { edge, commands } = releasedEdge($.model, { ...$.model, renamingTab: null })
		const ended = $.evolve({ renamingTab: null, tabName: null, renamedTab: id, edge }).run(
			send(ShellCommand.cases.RenameTab.make({ id, name: nameOf($.model, tab) })),
		)
		return ended.run(...commands)
	})

/** Enter, or the field losing the keyboard, keeps what was typed, or the name it showed. */
const keptTabName = endTabRename((model, tab) => model.tabName ?? (tab === undefined ? "" : titleOf(tab)))

/** Escape keeps the name it had: the one it was given, or none. */
const escapedTabName = endTabRename((_model, tab) => tab?.name ?? "")

/** The bottom bar's plus, which turns into a cross while its menu (`NewMenu.ts`) is open. */
const NewButton = (h: H, open: boolean) =>
	h
		.extension(NewMenuTrigger, { open })
		.ref(NewMenuButton)
		.on("press", () => AppMessage.ClickedNew())

/** Local and remote tiles use the same positions, including drop targets. */
const sharedTiles = (
	h: H,
	grid: ReturnType<typeof sharedGrid>,
	profile: Profile,
	favorites: ReadonlyArray<Tab>,
	pane: Pane,
) =>
	grid.map(({ tab, owner }, index) => {
		if (owner.id === profile.id) return FavoriteTile(h, tab, index, grid.length, pane)
		const local = favorites.find((each) => each.sharedFrom && each.sharedFrom === tab.favoriteKey)
		return SharedFavoriteTile(h, tab, index, grid.length, pane, owner.name, local)
	})

/**
 * One profile's tabs: Favorites, the profile's name, Pinned, the divider, New Tab and Today. Only the
 * active profile's pane takes the pointer and drops; its neighbours are drawn so a swipe shows them coming in.
 */
const ProfilePane = (h: H, model: AppModel, profile: Profile, offset: number) => {
	const active = offset === 0
	// The active profile's tabs are the state's own.
	const tabs = active && model.browser !== null ? model.browser.tabs : profile.tabs
	const { Favorite: allFavorites, Pinned: pinned, Today: today } = rowsOf(tabs)
	const favorites = allFavorites.filter((tab) => !tab.sharedFrom)
	const mods = active ? (model.browser?.mods ?? []) : []
	const folders = (model.browser?.liveFolders ?? []).filter((each) => each.profile === profile.id)
	const pinnedRows =
		active && model.browser !== null
			? activePinned(model.browser)
			: pinnedTree(
					pinned,
					(model.browser?.folders ?? []).filter((each) => each.profile === profile.id),
				)
	const dragging = active && model.dragging !== null
	const palette = active && model.browser !== null ? paletteModeOf(model.browser) : null
	// While ⌘T's bar is open its New Tab row is the open one, and the tab on screen loses its fill.
	const activeTabId = palette === "NewTab" ? null : profile.activeTabId
	const activeUrl = tabs.find((tab) => tab.id === activeTabId)?.url ?? null
	const pane: Pane = {
		activeTabId,
		shownTabId: profile.activeTabId,
		dropSlot: active ? model.dropSlot : null,
		renaming: active ? model.renaming : null,
		folderName: model.folderName,
		renamingTab: active ? model.renamingTab : null,
		tabName: model.tabName,
		pinHover: active ? model.pinHover : null,
		driving: model.browser?.agent.driving ?? [],
		splits: model.browser?.splits ?? [],
		picks: active ? model.picks.ids : [],
		lifted: active ? liftedOf(model) : [],
		hoveredFolder: active ? model.hoveredFolder : null,
		openedBehind: active ? (model.browser?.openedBehind ?? null) : null,
	}
	// The profile's name, just above Pinned, takes a drop as the top of Pinned: a tab carried up past the
	// first row, a folder's header above all, still lands first.
	const topOfPinned = DropSlot.cases.Pinned.make({ folder: null, index: 0 })
	// Collapsed under the name, Pinned shows only its open tab, and the name takes a dropped tab as the
	// last of Pinned, as Arc's collapsed space name does.
	const collapsed = profile.pinnedCollapsed && pinnedRows.length > 0
	const pinOnHeader = DropSlot.cases.Pinned.make({ folder: null, index: pinnedRows.length })
	const headerSlot = collapsed ? pinOnHeader : topOfPinned
	// A tab already pinned has nothing to gain there: carried over the folded name it lands nowhere.
	const carried = model.dragging?._tag === "Tab" ? model.dragging.id : null
	const takesPin = !(collapsed && carried !== null && pinned.some((tab) => tab.id === carried))
	// Collapsed Pinned is one place to drop: its open tab takes a drop as its header does, and shows no
	// line for it.
	const openPinned = collapsed
		? OpenPinnedRow(h, pinnedRows, { ...pane, dropSlot: null }, takesPin ? pinOnHeader : undefined)
		: undefined
	// The line parts Pinned from Today, and carries Clear: with nothing pinned it stays while Clear has work.
	const parted =
		pinnedRows.length > 0 ||
		folders.length > 0 ||
		mods.some(
			(mod) =>
				mod.enabled &&
				!mod.hidden?.includes("sidebar") &&
				(mod.manifest.sidebar || mod.manifest.ui?.sidebar || mod.manifest.provider),
		) ||
		dragging
	const clearable = clearedToday(today, model.browser?.splits ?? [], profile.activeTabId).length > 0
	// A tab carried over Favorites from elsewhere has room made for it where it would land: the tiles
	// spring aside for an empty one, and show no line.
	const grid =
		Math.abs(offset) <= 1 && model.browser !== null && sharesGrid(model.browser, profile)
			? sharedGrid(model.browser)
			: null
	const shownFavorites = grid?.map(({ tab }) => tab) ?? favorites
	const room = roomFor(model, active, shownFavorites)
	const tilePane = room === null ? pane : { ...pane, dropSlot: null }
	const tiles =
		grid === null
			? favorites.map((each, index) => FavoriteTile(h, each, index, favorites.length, tilePane))
			: sharedTiles(h, grid, profile, allFavorites, tilePane)
	const tileCount = tiles.length
	if (room !== null)
		tiles.splice(room, 0, FavoriteGap(h, DropSlot.cases.Zone.make({ zone: "Favorite", index: room })))
	const favoritesEnd = DropSlot.cases.Zone.make({ zone: "Favorite", index: tileCount })
	const pinnedEnd = DropSlot.cases.Pinned.make({ folder: null, index: pinnedRows.length })
	const todayEnd = DropSlot.cases.Zone.make({ zone: "Today", index: today.length })
	const header = h
		.extension(ProfileHeaderBar, {
			name: profile.name,
			icon: profile.icon,
			private: profile.private,
			collapsed,
			hasPinned: pinnedRows.length > 0,
			takesPin,
			dropHighlight: collapsed && takesPin && dragging && sameSlot(model.dropSlot, pinOnHeader),
		})
		.key(profile.private ? "header-private" : "header")
		.on("dragOver", () =>
			profile.private
				? AppMessage.DraggedOver({ slot: topOfPinned })
				: takesPin
					? AppMessage.DraggedOver({ slot: headerSlot })
					: undefined,
		)
		.on("drop", ({ data }) =>
			profile.private
				? droppedOn(data, topOfPinned)
				: takesPin
					? droppedOn(data, headerSlot)
					: undefined,
		)
		.on("toggle", () => AppMessage.ClickedProfileHeader({ id: profile.id }))
		.on("renameByKey", () => AppMessage.PressedRenameOnProfileHeader({ id: profile.id }))
		.on("renameByPointer", ({ x, y }) => AppMessage.DoubleClickedProfileName({ id: profile.id, x, y }))
		.on("contextMenu", ({ x, y }) => AppMessage.RightClickedProfile({ id: profile.id, x, y }))
	// A drag adds the empty zones. Every sibling is keyed, so the rows that follow keep their
	// elements: a row rebuilt under the pointer would lose the drag it started.
	return h
		.extension(ProfilePaneView, {
			name: profile.name,
			active,
			private: profile.private,
		})
		.key(profile.id)
		.children(
			(tiles.length > 0 || dragging) &&
				h
					.extension(TabDropArea, { zone: "favorites", empty: tiles.length === 0 })
					.key("favorites")
					.on("dragOver", () => AppMessage.DraggedOver({ slot: favoritesEnd }))
					.on("drop", ({ data }) => droppedOn(data, favoritesEnd))
					.children(
						tiles.length > 0 &&
							h
								.extension(TabList, {
									kind: "favorites",
									settle: room !== null,
									columnsAt:
										active && model.resize !== null ? model.resize.start : undefined,
								})
								.key("list")
								.children(tiles),
					),
			// A Favorite is an icon alone, so its name is typed under the grid, beside its icon.
			shownFavorites
				.filter((each) => each.id === pane.renamingTab)
				.map((each) =>
					h
						.extension(FavoriteRenameRow, { title: titleOf(each), favicon: each.favicon })
						.key("rename")
						.children(TabNameField(h, each, pane.tabName)),
				),
			profile.private ? header : header.ref(profileHeaderButton(profile.id)),
			h
				.extension(TabScrollList, {})
				.key("tabs")
				.children(
					SidebarMods(h, profile.id, mods, "abovePins"),
					folders.length > 0 &&
						h
							.extension(LiveFolderList, {})
							.key("live")
							.children(folders.map((folder) => LiveFolderView(h, folder, activeUrl))),
					openPinned !== undefined &&
						h
							.extension(TabDropArea, { zone: "pinned", empty: false, collapsed: true })
							.key("pinned-collapsed")
							.children(h.extension(TabList, { kind: "tabs" }).children(openPinned)),
					!collapsed &&
						(pinnedRows.length > 0 || dragging) &&
						h
							.extension(TabDropArea, { zone: "pinned", empty: pinnedRows.length === 0 })
							.key("pinned")
							.on("dragOver", () => AppMessage.DraggedOver({ slot: pinnedEnd }))
							.on("drop", ({ data }) => droppedOn(data, pinnedEnd))
							.children(
								pinnedRows.length > 0 &&
									h
										.extension(TabList, { kind: "tabs" })
										.key("list")
										.children(PinnedRows(h, pinnedRows, null, pane)),
							),
					SidebarMods(h, profile.id, mods, "belowPins"),
					(parted || clearable) &&
						h
							.extension(ZoneDivider, { clearable })
							.key("divider")
							.on("clear", () => AppMessage.ClickedClearToday()),
					h
						.extension(NewTabRow, { opening: palette === "NewTab" })
						.key("new-tab")
						.on("press", () => AppMessage.ClickedNewTab()),
					h
						.extension(TabDropArea, { zone: "today", empty: false })
						.key("today")
						.on("dragOver", () => AppMessage.DraggedOver({ slot: todayEnd }))
						.on("drop", ({ data }) => droppedOn(data, todayEnd))
						.children(
							h
								.extension(TabList, { kind: "tabs", virtual: true })
								.children(TodayRows(h, today, model.browser?.groups ?? [], pane)),
						),
				),
		)
}

/** A profile's icon in the bottom bar, as Arc's spaces. */
const ProfileButton = (
	h: H,
	profile: Profile,
	active: boolean,
	editing: boolean,
	dropping: boolean,
	accepts: boolean,
) =>
	h
		.extension(ProfileSpaceButton, {
			id: profile.id,
			name: profile.name,
			icon: profile.icon,
			private: profile.private,
			active,
			editing,
			dropping,
			acceptsDrop: accepts,
		})
		.key(profile.id)
		.on("editTheme", () => AppMessage.ClickedSpace())
		.on("contextMenu", ({ x, y }) => AppMessage.RightClickedProfile({ id: profile.id, x, y }))
		.on("dragOver", () => AppMessage.DraggedOverProfile({ id: profile.id }))
		.on("dragOverRejected", () => AppMessage.DraggedOverNothing())
		.on("dropTab", ({ tab }) => AppMessage.DroppedOnProfile({ id: profile.id, tab: TabId.make(tab) }))

/** How much of the bucket's ring shows while a download's size is not known: it spins rather than fills. */
const UNKNOWN_PROGRESS = 0.25

/** The bucket: an inbox, with a ring round it filling up while something downloads. */
const Bucket = (h: H, browser: BrowserState | null) => {
	const active = browser?.downloads.filter(isActive) ?? []
	const total = active.reduce((sum, each) => sum + each.totalBytes, 0)
	const received = active.reduce((sum, each) => sum + each.receivedBytes, 0)
	const known = total > 0 && active.every((each) => downloadProgress(each) !== null)
	const open = hasOverlay(browser, "Downloads")
	const share = known ? received / total : UNKNOWN_PROGRESS
	return h
		.extension(DownloadsBucketButton, {
			busy: active.length > 0,
			known,
			progressPercent: Math.round(share * 100),
			open,
		})
		.ref(BucketButton)
		.on("enter", () => AppMessage.EnteredBucket())
		.on("leave", () => AppMessage.LeftBucket())
		.on("press", () => AppMessage.ClickedBucket())
}

/** The speech bubble beside the bucket: opens the feedback sheet (`Feedback.ts`), as ⌥⌘F does. */
const FeedbackButton = (h: H, open: boolean) =>
	h.extension(FeedbackTrigger, { open }).on("press", () => AppMessage.ClickedFeedback())

/** Whether the pointer at the window's edge can bring the hidden sidebar out now (`EdgeZones`). */
const edgeListens = (browser: BrowserState | null): browser is BrowserState =>
	browser !== null && !browser.sidebarVisible && browser.sidebarFloats && !browser.pageFullScreen

/** Where the pointer brings the hidden sidebar out, and keeps it out (`floating-sidebar.ts`). */
const EdgeZones = (h: H, model: AppModel) => {
	const browser = model.browser
	if (!edgeListens(browser)) return null
	return [
		(browser.sidebarFloating || floatingEdgeOut(model.edge)) &&
			h
				.extension(EdgeTriggerZone, { zone: "slack" })
				.key("edge-slack")
				.on("enter", () => AppMessage.EnteredFloatingSidebar())
				.on("leave", ({ x, y }) => AppMessage.LeftFloatingSidebar({ x, y })),
		h
			.extension(EdgeTriggerZone, { zone: "strip" })
			.key("edge-strip")
			.on("enter", () => AppMessage.EnteredSidebarStrip())
			.on("leave", ({ x, y }) => AppMessage.LeftSidebarStrip({ x, y })),
	]
}

const Sidebar = (h: H, model: AppModel) => {
	const browser = model.browser
	const profiles = browser?.profiles ?? []
	const activeIndex = Math.max(
		0,
		profiles.findIndex((each) => each.id === browser?.activeProfileId),
	)
	const dragging = model.dragging !== null
	const dragsTab = model.dragging?._tag === "Tab"
	const addressInSidebar = browser?.addressBar === "Sidebar"
	const narrow = addressInSidebar && browser !== null && browser.sidebarWidth < SIDEBAR_NARROW_BELOW
	// Its top row holds the window's buttons and navigation. The unified bar carries both; with the bar on the
	// page and Windows drawing the buttons, there is nothing to put in it.
	const topRow =
		browser?.addressBar !== "Unified" &&
		!(browser?.addressBar === "TopBar" && browser.windowButtons === "Caption")
	const floating = browser?.sidebarFloating === true
	const edgeDrops = dragsTab
		? (["Previous", "Next"] as const).flatMap((edge) =>
				pagesTo(browser, edge)
					? [
							{
								edge,
								held: model.edgeHold === edge,
								away: model.dragFrom !== null && model.dragFrom !== browser?.activeProfileId,
							},
						]
					: [],
			)
		: []
	return h
		.extension(SidebarShell, {
			dragging,
			floating,
			narrow: browser !== null && browser.sidebarWidth < SIDEBAR_NARROW_BELOW,
			hidden: browser?.sidebarVisible === false,
		})
		.key("sidebar")
		.on("enterFloating", () => AppMessage.EnteredFloatingSidebar())
		.on("leaveFloating", ({ x, y }) => AppMessage.LeftFloatingSidebar({ x, y }))
		.children(
			topRow &&
				h
					.extension(SidebarTitlebar, {
						narrow,
						windowButtons: browser?.windowButtons ?? "System",
						hasNav: addressInSidebar,
					})
					.key("titlebar")
					.on("windowButton", ({ button }) => AppMessage.ClickedWindowButton({ button }))
					.children(
						addressInSidebar &&
							(narrow
								? NarrowNavButtons(h, browser)
								: [...NavButtons(h, browser), ReloadButton(h, model, "icon")]),
					),
			addressInSidebar && SidebarAddress(h, model),
			h
				.extension(ProfileCarousel, { dragging, edgeDrops })
				.key("profile-viewport")
				.on("dragOverEdge", ({ edge }) => AppMessage.DraggedToSidebarEdge({ edge }))
				.on("dropEdge", ({ data }) =>
					droppedOn(
						data,
						DropSlot.cases.Zone.make({ zone: "Today", index: Number.MAX_SAFE_INTEGER }),
					),
				)
				.children(profiles.map((each, index) => ProfilePane(h, model, each, index - activeIndex))),
			AgentBar(h, model),
			browser !== null && (UpdateBar(h, browser.update) ?? UpdatedCardView(h, browser.updatedCard)),
			browser !== null &&
				browser.nowPlaying.length > 0 &&
				MediaPlayers(h, {
					key: "media-players",
					props: {
						players: browser.nowPlaying,
						pictureInPicture:
							supports(browser, "PictureInPicture") &&
							browser.sidebarWidth >= SIDEBAR_NARROW_BELOW,
					},
				}),
			h
				.extension(SidebarFooter, {})
				.key("bottom-bar")
				.children(
					h
						.extension(FooterStartGroup, {})
						.children(Bucket(h, browser), FeedbackButton(h, hasOverlay(browser, "Feedback"))),
					h
						.extension(ProfileSpacesNav, {})
						.children(
							profiles.map((each, index) =>
								ProfileButton(
									h,
									each,
									index === activeIndex,
									hasOverlay(browser, "ThemeEditor"),
									model.dropProfile === each.id,
									dragsTab &&
										each.id !== model.dragFrom &&
										!each.private &&
										profiles.find((from) => from.id === model.dragFrom)?.private !== true,
								),
							),
						),
					NewButton(h, hasOverlay(browser, "NewMenu")),
				),
			// Last, so the parts before it keep their elements as it comes and goes with a drag.
			CarriedTab(h, model),
		)
}

/** A measured element's box, as the shell takes an anchor: `null` when there was none to measure. */
const anchorOf = (rect: TesseraCommand.CommandResult<Rect>): Rect | null =>
	Result.match(rect, {
		onFailure: () => null,
		onSuccess: ({ x, y, width, height }) => ({ x, y, width, height }),
	})

/** Where the bucket is, for the downloads' card and its stand-in in the overlay's view. */
const measureBucket = (expanded: boolean) =>
	TesseraCommand.measure(BucketButton, (rect) =>
		AppMessage.CompletedMeasureBucket({
			anchor: anchorOf(rect),
			expanded,
		}),
	)

/** Shows while an agent is connected or still has tabs it acts on, with Stop. */
const AgentBar = (h: H, model: AppModel) => {
	const agent = model.browser?.agent
	if (agent === undefined || (agent.clients === 0 && agent.driving.length === 0)) return null
	return h
		.extension(AgentStatusBar, { connected: agent.clients > 0, tabCount: agent.driving.length })
		.key("agent-bar")
		.on("stop", () => AppMessage.ClickedStopAgents())
}

/** Bark's update banner or ready-to-restart card at the sidebar's foot. */
const UpdateBar = (h: H, update: UpdateState) => {
	const shown = updateShown(update)
	if (shown === null) return null
	return Match.value(shown).pipe(
		Match.tagsExhaustive({
			Idle: () => null,
			Checking: () =>
				h
					.extension(UpdateStatusBanner, { kind: "Checking", version: update.version })
					.key("update-bar"),
			Downloading: () =>
				h
					.extension(UpdateStatusBanner, { kind: "Downloading", version: update.version })
					.key("update-bar"),
			UpToDate: () =>
				h
					.extension(UpdateStatusBanner, { kind: "UpToDate", version: update.version })
					.key("update-bar"),
			Failed: ({ message }) =>
				h
					.extension(UpdateStatusBanner, { kind: "Failed", version: update.version, message })
					.key("update-bar"),
			Ready: ({ version }) =>
				h
					.extension(UpdateStatusBanner, { kind: "Ready", version })
					.key("update-ready")
					.on("restart", () => AppMessage.ClickedRestartToUpdate()),
		}),
	)
}

/** Arc's "Bark updated!" card after relaunching into a newer version. */
const UpdatedCardView = (h: H, card: UpdatedCard | null) =>
	card === null
		? null
		: h
				.extension(UpdatedNoticeCard, { version: card.version, rows: card.rows })
				.key("updated-card")
				.on("dismiss", () => AppMessage.ClickedDismissUpdatedCard())
				.on("selectRow", ({ row }) => AppMessage.ClickedUpdatedCardRow({ row }))

/**
 * The pointer at the hidden sidebar's edge (`floating-sidebar.ts`). Bark's sidebar is on the left, so where
 * the pointer is from the window's left edge is where it is from the sidebar's (`fromSidebarEdge`).
 */
const pointerAtEdge = <Tag extends AppMessage["_tag"]>(
	tag: Tag,
	input: (message: Extract<AppMessage, { readonly _tag: Tag }>) => FloatingEdgeInput,
) =>
	AppDef.update(tag, ($, message) => {
		const { edge, commands } = edgeStepped($.model, input(message))
		return $.evolve({ edge }).run(...commands)
	})
const steppedEdge = pointerAtEdge("CompletedWaitAtHiddenEdge", () => ({ _tag: "Waited" }))
const enteredSidebarStrip = pointerAtEdge("EnteredSidebarStrip", () => ({ _tag: "EnteredStrip" }))
const leftSidebarStrip = pointerAtEdge("LeftSidebarStrip", ({ x, y }) => ({ _tag: "LeftStrip", edge: x, y }))
const enteredWindow = pointerAtEdge("EnteredWindow", ({ x, y }) => ({ _tag: "EnteredWindow", edge: x, y }))
const leftWindow = pointerAtEdge("LeftWindow", ({ x, y }) => ({ _tag: "LeftWindow", edge: x, y }))
const enteredFloatingSidebar = pointerAtEdge("EnteredFloatingSidebar", () => ({ _tag: "EnteredKeep" }))
const leftFloatingSidebar = pointerAtEdge("LeftFloatingSidebar", ({ x, y }) => ({
	_tag: "LeftKeep",
	edge: x,
	y,
}))

const AppNoDeps = AppDef.make({
	init: () => ({
		browser: null,
		dragging: null,
		draggingShared: null,
		dropSlot: null,
		resize: null,
		splitResize: null,
		copiedLink: false,
		reloads: 0,
		hoveringBucket: false,
		hoveredFolder: null,
		folderIntent: null,
		selecting: null,
		renaming: null,
		folderName: null,
		renamed: null,
		renamingTab: null,
		tabName: null,
		renamedTab: null,
		pinHover: null,
		picks: NO_PICKS,
		dragPicks: [],
		dragFrom: null,
		edgeHold: null,
		dropProfile: null,
		landing: null,
		edge: FLOATING_EDGE_IDLE,
	}),
	update: {
		// A new profile on screen slides in with its pane instead.
		ChangedBrowserState: ($, { state: sent }) => {
			const before = $.model.browser
			// A tab clicked a moment ago stays drawn selected while the states sent before the click arrive.
			const selecting = stillSelecting($.model.selecting, sent)
			const state = selecting === null ? sent : withActive(sent, selecting.id)
			const dropped = endedSplitDrop(before, state)
			const pinHover = keptPinHover($.model.pinHover, state)
			// Picks belong to the profile on screen, and let go of tabs that left its list (`picks.ts`).
			const sameSpace = before !== null && sameProfile(before, state)
			const picks =
				$.model.picks.ids.length > 0 && sameSpace
					? keptPicks($.model.picks, pickOrder(state))
					: NO_PICKS
			// Shown beside the page, nothing floats; and a menu or a name typed in the floating sidebar that is
			// over lets it go, if the pointer went away meanwhile.
			const after = {
				...$.model,
				browser: state,
				dragging: dropped ? null : $.model.dragging,
				renaming: stillRenaming(state.renamingFolder, $.model.renamed),
				renamingTab: stillRenaming(state.renamingTab, $.model.renamedTab),
			}
			// Docked, or a page took the screen: nothing floats. The window no longer key lets it go.
			const released = edgeListens(state)
				? releasedEdge($.model, after)
				: edgeStepped(after, { _tag: "Docked" })
			const blurred = before?.windowKey !== false && !state.windowKey
			const left = blurred ? edgeStepped({ ...after, edge: released.edge }, { _tag: "Blurred" }) : null
			const edge = left?.edge ?? released.edge
			// A dropped tab's card goes once the tabs are arranged anew, as its row or tile comes in to fly from it.
			const moved = sameSpace && arrangementOf(before) !== arrangementOf(state)
			const landing = sameSpace && !moved ? $.model.landing : null
			const browsing = dropped
				? $.evolve({
						landing,
						browser: state,
						selecting,
						pinHover,
						picks,
						dragging: null,
						dropSlot: null,
						dragPicks: [],
						dragFrom: null,
						edgeHold: null,
						dropProfile: null,
						edge,
					})
				: $.evolve({ browser: state, selecting, pinHover, picks, edge, landing })
			const evolved = browsing.run(...released.commands, ...(left?.commands ?? []))
			// Rows rearranged in the profile on screen glide to their places.
			const arranged = moved ? evolved.viewTransition(["tabs"]) : evolved
			// A tab chosen to rename (Rename Tab…, or a double-click), or a new folder or one chosen to rename:
			// its name is selected, to type over.
			const renamedTab = Match.value(
				renameStep(state.renamingTab, $.model.renamingTab, $.model.renamedTab),
			).pipe(
				Match.tagsExhaustive({
					Unchanged: () => arranged,
					Cleared: () => arranged.evolve({ renamingTab: null, tabName: null, renamedTab: null }),
					Started: ({ id }) => {
						const tab = state.tabs.find((each) => each.id === id)
						const end = tab === undefined ? 0 : titleOf(tab).length
						return arranged
							.evolve({ renamingTab: id, tabName: null, renamedTab: null })
							.run(TesseraCommand.focus(TabNameInput, silent))
							.run(TesseraCommand.select(TabNameInput, { start: 0, end }, silent))
					},
				}),
			)
			return Match.value(renameStep(state.renamingFolder, $.model.renaming, $.model.renamed)).pipe(
				Match.tagsExhaustive({
					Unchanged: () => renamedTab,
					Cleared: () => renamedTab.evolve({ renaming: null, folderName: null, renamed: null }),
					Started: ({ id }) => {
						const folder = state.folders.find((each) => each.id === id)
						const end = folder?.name.length ?? 0
						return renamedTab
							.evolve({ renaming: id, folderName: null, renamed: null })
							.run(TesseraCommand.focus(FolderNameInput, silent))
							.run(TesseraCommand.select(FolderNameInput, { start: 0, end }, silent))
					},
				}),
			)
		},
		ClickedCopyLink: ($) =>
			$.evolve({ copiedLink: true }).run(runAction("CopyUrl")).run(WaitAfterCopy.make({})),
		CompletedWaitAfterCopy: ($) => $.evolve({ copiedLink: false }),
		// The popover's arrow points at the button, so the shell is told where the button is.
		ClickedSiteControls: ($) =>
			$.run(
				TesseraCommand.measure(SiteControlsButton, (rect) =>
					AppMessage.CompletedMeasureSiteControls({
						anchor: anchorOf(rect),
					}),
				),
			),
		CompletedMeasureSiteControls: ($, { anchor }) =>
			anchor === null ? $.model : $.run(send(ShellCommand.cases.OpenSiteControls.make({ anchor }))),
		// An extension's popup hangs from its button, so the shell is told where the button is.
		ClickedPinnedExtension: ($, { id, menu }) =>
			$.run(
				TesseraCommand.measure(pinnedExtensionButton(id), (rect) =>
					AppMessage.CompletedMeasurePinnedExtension({ id, menu, anchor: anchorOf(rect) }),
				),
			),
		CompletedMeasurePinnedExtension: ($, { id, menu, anchor }) =>
			anchor === null || $.model.browser === null
				? $.model
				: $.run(
						send(
							ShellCommand.cases.ActivateExtension.make({
								id,
								profile: $.model.browser.activeProfileId,
								menu,
								anchor,
								alignment:
									$.model.browser.addressBar === "Sidebar" ? "bottom right" : "bottom left",
							}),
						),
					),
		// With no tab on screen there is no address to edit: the palette opens a new one.
		ClickedAddress: ($) =>
			$.run(
				send(
					ShellCommand.cases.OpenPalette.make({
						mode: activeTab($.model.browser) === undefined ? "NewTab" : "CurrentTab",
					}),
				),
			),
		// `SelectAtOnce` has sent the shell `SelectTab` already, from the click's own task.
		// A plain click lets the picks go.
		ClickedTab: ($, { id }) => {
			const browser = $.model.browser
			if (browser === null || !selectsAhead(browser, id)) return $.evolve({ picks: NO_PICKS })
			// A click before the shell got to the last one is still ahead of the tab the shell has selected.
			const from = $.model.selecting?.from ?? browser.activeTabId
			return $.evolve({
				browser: withActive(browser, id),
				selecting: { id, from },
				picks: NO_PICKS,
			}).run(ExpireSelecting.make({}))
		},
		ClickedSharedFavorite: ($, { id }) =>
			$.evolve({ picks: NO_PICKS }).run(send(ShellCommand.cases.OpenSharedFavorite.make({ id }))),
		// The press that began the drag opened its page; the shell takes that back.
		StartedDraggingSharedFavorite: ($, { id }) =>
			$.evolve({ draggingShared: id, landing: null }).run(
				send(ShellCommand.cases.BeganTabDrag.make({ id })),
			),
		CommandClickedTab: pickedTab("Toggle"),
		ShiftClickedTab: pickedTab("Range"),
		PressedEscapeWithPicks: ($) => $.evolve({ picks: NO_PICKS }),
		// The shell never said: what it last said stands (it went A and back before sending anything).
		ExpiredSelecting: ($) => {
			const { browser, selecting } = $.model
			if (browser === null || selecting === null) return $.model
			return $.evolve({ browser: withActive(browser, selecting.from), selecting: null })
		},
		ClickedCloseTab: ($, { id }) => $.run(send(ShellCommand.cases.CloseTab.make({ id }))),
		ClickedRemoveTab: ($, { id }) => $.run(send(ShellCommand.cases.RemoveTab.make({ id }))),
		// Back home, the icon is no longer a way back: its row stops showing one.
		ClickedPinHome: ($, { id }) =>
			$.evolve({ pinHover: null }).run(send(ShellCommand.cases.GoToPinnedPage.make({ id }))),
		EnteredPinHome: ($, { id }) => $.evolve({ pinHover: id }),
		LeftPinHome: ($, { id }) => ($.model.pinHover === id ? $.evolve({ pinHover: null }) : $.model),
		ClickedTabSound: ($, { id }) => $.run(send(ShellCommand.cases.ToggleTabMuted.make({ id }))),
		MiddleClickedTab: ($, { id }) => $.run(send(ShellCommand.cases.CloseTab.make({ id }))),
		// On one of several picks, the menu acts on them all; on any other row, on it alone, and the picks go.
		RightClickedTab: ($, { id, x, y }) => {
			const picks = pickedWith($.model.picks, pickOrder($.model.browser), id)
			const at = { id, x: Math.round(x), y: Math.round(y) }
			return picks === undefined
				? $.evolve({ picks: NO_PICKS }).run(send(ShellCommand.cases.ShowTabMenu.make(at)))
				: $.run(send(ShellCommand.cases.ShowTabMenu.make({ ...at, picks })))
		},
		ClickedNewTab: ($) => $.run(send(ShellCommand.cases.OpenPalette.make({ mode: "NewTab" }))),
		ClickedReopenClosedTab: ($) => $.run(runAction("ReopenClosedTab")),
		// The menu stands over the plus, so the shell is told where the plus is.
		ClickedNew: ($) =>
			$.run(
				TesseraCommand.measure(NewMenuButton, (rect) =>
					AppMessage.CompletedMeasureNew({
						anchor: anchorOf(rect),
					}),
				),
			),
		CompletedMeasureNew: ($, { anchor }) =>
			anchor === null ? $.model : $.run(send(ShellCommand.cases.ShowNewMenu.make({ anchor }))),
		// Rune sends both clicks before dblclick. Toggle immediately on each so the second restores
		// the original state before the name editor opens.
		ClickedProfileHeader: ($, { id }) =>
			$.run(send(ShellCommand.cases.TogglePinnedCollapsed.make({ id }))),
		DoubleClickedProfileName: ($, { id, x, y }) =>
			$.run(send(ShellCommand.cases.EditProfile.make({ id, x: Math.round(x), y: Math.round(y) }))),
		// The editor stands beside the name, so the shell is told where the name is.
		PressedRenameOnProfileHeader: ($, { id }) =>
			$.run(
				TesseraCommand.measure(profileHeaderButton(id), (rect) =>
					AppMessage.CompletedMeasureProfileHeader({ id, anchor: anchorOf(rect) }),
				),
			),
		CompletedMeasureProfileHeader: ($, { id, anchor }) =>
			$.run(
				send(
					ShellCommand.cases.EditProfile.make({
						id,
						x: Math.round(anchor === null ? 0 : anchor.x + anchor.width / 2),
						y: Math.round(anchor === null ? 0 : anchor.y + anchor.height),
					}),
				),
			),
		RightClickedProfile: ($, { id, x, y }) =>
			$.run(send(ShellCommand.cases.ShowProfileMenu.make({ id, x: Math.round(x), y: Math.round(y) }))),
		SwipedToProfile: ($, { id }) => $.run(send(ShellCommand.cases.SelectProfile.make({ id }))),
		TurnedWheelToProfile: ($, { id }) => $.run(send(ShellCommand.cases.SelectProfile.make({ id }))),
		// The wait starts when the tab comes to an edge, and goes on while it stays there.
		DraggedToSidebarEdge: ($, { edge }) =>
			$.model.edgeHold === edge
				? $.model
				: $.evolve({ edgeHold: edge, dropSlot: null, dropProfile: null }).run(
						WaitAtSidebarEdge.make({}),
					),
		CompletedWaitForLanding: ($) => $.evolve({ landing: null }),
		CompletedWaitAtSidebarEdge: ($) => {
			const edge = $.model.edgeHold
			const next =
				edge === null || $.model.dragging === null || !pagesTo($.model.browser, edge)
					? undefined
					: profileStepped($.model.browser, edgeStep(edge))
			// Past the first or last profile there is nowhere to go, as for a swipe, nor to or from Private: the
			// hold ends, so the edge is not lit when the drag comes back to a profile it pages from.
			if (next === undefined) return edge === null ? $.model : $.evolve({ edgeHold: null })
			return $.run(send(ShellCommand.cases.SelectProfile.make({ id: next.id }))).run(
				WaitAtSidebarEdge.make({}),
			)
		},
		DraggedOverNothing: ($) =>
			$.model.edgeHold === null && $.model.dropProfile === null && $.model.dropSlot === null
				? $.model
				: $.evolve({ edgeHold: null, dropProfile: null, dropSlot: null }),
		DraggedOverProfile: ($, { id }) =>
			$.model.dropProfile === id
				? $.model
				: $.evolve({ dropProfile: id, edgeHold: null, dropSlot: null }),
		DroppedOnProfile: ($, { id, tab }) =>
			$.evolve({
				dragging: null,
				dropSlot: null,
				dragPicks: [],
				dragFrom: null,
				edgeHold: null,
				dropProfile: null,
			}).run(
				send(
					ShellCommand.cases.MoveTabsToProfile.make({
						ids: carried($.model, tab) ?? [tab],
						profile: id,
					}),
				),
			),
		ClickedClearToday: ($) => $.run(runAction("ClearToday")),
		ClickedToggleSidebar: ($) => $.run(runAction("ToggleSidebar")),
		PressedSidebarEdge: ($, { at }) =>
			$.model.browser === null
				? $.model
				: $.evolve({ resize: startResize($.model.browser.sidebarWidth, at) }).run(
						send(ShellCommand.cases.BeginSidebarResize.make({})),
					),
		// Arc's drag (`sidebar-resize.ts`): it snaps to 228 with a tick, and under 82 hides the sidebar.
		DraggedSidebarEdge: ($, { dx, at }) => {
			const from = $.model.resize
			if (from === null) return $.model
			const { resize, outcome } = stepResize(from, dx, at)
			const moved = $.evolve({ resize })
			if (outcome._tag === "Hidden")
				return from.hidden
					? moved
					: moved.run(send(ShellCommand.cases.HideSidebarByDrag.make({ width: from.start })))
			const sized =
				outcome.width === $.model.browser?.sidebarWidth && !from.hidden
					? moved
					: moved.run(send(ShellCommand.cases.ResizeSidebar.make({ width: outcome.width })))
			return resize.snapped && !from.snapped
				? sized.run(send(ShellCommand.cases.PlayHaptic.make({ pattern: "Alignment" })))
				: sized
		},
		ReleasedSidebarEdge: ($) =>
			$.evolve({ resize: null }).run(send(ShellCommand.cases.EndSidebarResize.make({}))),
		DoubleClickedSidebarEdge: ($) => $.run(runAction("ResetSidebarWidth")),
		ClickedBack: ($) => $.run(runAction("GoBack")),
		ClickedForward: ($) => $.run(runAction("GoForward")),
		ClickedNavigationMore: ($, { x, y }) =>
			$.run(send(ShellCommand.cases.ShowNavigationMenu.make({ x: Math.round(x), y: Math.round(y) }))),
		ClickedReload: ($) => $.evolve({ reloads: $.model.reloads + 1 }).run(runAction("Reload")),
		ClickedWindowButton: ($, { button }) =>
			$.run(send(ShellCommand.cases.PressWindowButton.make({ button }))),
		// The menu drops from under its button, so the shell is told where the button is.
		ClickedAppMenu: ($, { menu }) =>
			$.run(
				TesseraCommand.measure(menu === null ? AllMenusButton : appMenuButton(menu), (rect) =>
					AppMessage.CompletedMeasureAppMenu({
						menu,
						anchor: anchorOf(rect),
					}),
				),
			),
		CompletedMeasureAppMenu: ($, { menu, anchor }) =>
			anchor === null
				? $.model
				: $.run(
						send(
							ShellCommand.cases.ShowAppMenu.make({
								menu,
								x: Math.round(anchor.x),
								y: Math.round(anchor.y + anchor.height),
							}),
						),
					),
		ClickedStopAgents: ($) => $.run(send(ShellCommand.cases.StopAgents.make({}))),
		ClickedRestartToUpdate: ($) => $.run(runAction("RestartToUpdate")),
		ClickedDismissUpdatedCard: ($) => $.run(send(ShellCommand.cases.DismissUpdatedCard.make({}))),
		ClickedUpdatedCardRow: ($, { row }) =>
			$.run(send(ShellCommand.cases.OpenUpdatedCardRow.make({ row }))),
		ClickedModCommand: ($, { profile, id, command }) =>
			$.run(send(ShellCommand.cases.OpenModCommand.make({ profile, id, command, detach: false }))),
		ClickedModProvider: ($, { profile, id, action }) =>
			$.run(send(ShellCommand.cases.UseModProvider.make({ profile, id, action }))),
		ClickedModRefresh: ($, { profile, id }) =>
			$.run(send(ShellCommand.cases.RefreshMod.make({ profile, id }))),
		ClickedModLink: ($, { profile, id, url }) =>
			$.run(send(ShellCommand.cases.OpenModLink.make({ profile, id, url }))),
		ClickedLiveFolderHeader: ($, { id }) =>
			$.run(send(ShellCommand.cases.ToggleLiveFolderCollapsed.make({ id }))),
		ClickedLiveFolderItem: ($, { id, url }) =>
			$.run(send(ShellCommand.cases.OpenLiveFolderItem.make({ id, url }))),
		ClickedLiveFolderKey: ($, { id }) => $.run(send(ShellCommand.cases.ConnectLiveFolder.make({ id }))),
		RightClickedLiveFolder: ($, { id, x, y }) =>
			$.run(
				send(ShellCommand.cases.ShowLiveFolderMenu.make({ id, x: Math.round(x), y: Math.round(y) })),
			),
		ClickedGroupHeader: ($, { id }) => $.run(send(ShellCommand.cases.ToggleGroupCollapsed.make({ id }))),
		ClickedCloseGroup: ($, { id }) => $.run(send(ShellCommand.cases.CloseGroup.make({ id }))),
		// While a tab is dragged, the page's edges take it too, into Split View (`SplitDrop.ts`).
		StartedDraggingTab: ($, { id }) =>
			$.evolve({
				dragging: Dragged.cases.Tab.make({ id }),
				landing: null,
				dragPicks: pickedWith($.model.picks, pickOrder($.model.browser), id) ?? [],
				dragFrom: $.model.browser?.activeProfileId ?? null,
			}).run(send(ShellCommand.cases.BeganTabDrag.make({ id }))),
		// Dragged from under its preview (the overlay lets the header's presses through), the card goes.
		StartedDraggingFolder: ($, { id }) =>
			hasOverlay($.model.browser, "FolderPreview")
				? $.evolve({ dragging: Dragged.cases.Folder.make({ id }), folderIntent: null }).run(
						send(ShellCommand.cases.CloseOverlay.make({})),
					)
				: $.evolve({ dragging: Dragged.cases.Folder.make({ id }), folderIntent: null }),
		DroppedOnPage: ($, { point }) => {
			const drag = $.model.dragging
			return drag?._tag === "Tab"
				? $.run(send(ShellCommand.cases.DropTabOnPage.make({ id: drag.id, point })))
				: $.model
		},
		EndedDragging: ($) => {
			// A drag from the floating sidebar that ended with the pointer away from it lets it go.
			const { edge, commands } = releasedEdge($.model, { ...$.model, dragging: null })
			return $.evolve({
				dragging: null,
				draggingShared: null,
				dropSlot: null,
				dragPicks: [],
				dragFrom: null,
				edgeHold: null,
				dropProfile: null,
				edge,
			})
				.run(send(ShellCommand.cases.EndedTabDrag.make({})))
				.run(...commands)
		},
		PressedSplitDivider: ($, { id, index }) => {
			const split = $.model.browser?.splits.find((each) => each.id === id)
			return split === undefined ? $.model : $.evolve({ splitResize: { id, index, from: split.sizes } })
		},
		DraggedSplitDivider: ($, { dx, room }) => {
			const resizing = $.model.splitResize
			if (resizing === null) return $.model
			const min = paneMinimum(room, resizing.from.length)
			const sizes = dragDivider(resizing.from, resizing.index, dx / room, min / room)
			return $.run(send(ShellCommand.cases.ResizeSplit.make({ id: resizing.id, sizes })))
		},
		ReleasedSplitDivider: ($) => $.evolve({ splitResize: null }),
		ClickedReloadTab: ($, { id }) => $.run(send(ShellCommand.cases.ReloadTab.make({ id }))),
		ClickedCloseSidePanel: ($) => $.run(send(ShellCommand.cases.CloseSidePanel.make({}))),
		EnteredSidebarStrip: enteredSidebarStrip,
		LeftSidebarStrip: leftSidebarStrip,
		EnteredWindow: enteredWindow,
		LeftWindow: leftWindow,
		EnteredFloatingSidebar: enteredFloatingSidebar,
		LeftFloatingSidebar: leftFloatingSidebar,
		CompletedWaitAtHiddenEdge: steppedEdge,
		DoubleClickedSplitDivider: ($, { id }) => {
			const split = $.model.browser?.splits.find((each) => each.id === id)
			return split === undefined
				? $.model
				: $.run(
						send(
							ShellCommand.cases.ResizeSplit.make({ id, sizes: evenSizes(split.tabs.length) }),
						),
					)
		},
		// Anywhere else in the sidebar, the edge and the profile icons let go. Each new place a drag would drop
		// at ticks, as Arc's does; the first, where the drag began, does not.
		DraggedOver: ($, { slot: target }) => {
			const slot = resolveDrop($.model, target)
			if (!slot) return $.model
			const same = sameSlot($.model.dropSlot, slot)
			if (same && $.model.edgeHold === null && $.model.dropProfile === null) return $.model
			const next = $.evolve({ dropSlot: slot, edgeHold: null, dropProfile: null })
			return same || $.model.dropSlot === null
				? next
				: next.run(send(ShellCommand.cases.PlayHaptic.make({ pattern: "Generic" })))
		},
		Dropped: dropped,
		ClickedFolderHeader: ($, { id }) =>
			$.evolve({ folderIntent: null }).run(send(ShellCommand.cases.ToggleFolderCollapsed.make({ id }))),
		RightClickedFolder: ($, { id, x, y }) =>
			$.run(send(ShellCommand.cases.ShowFolderMenu.make({ id, x: Math.round(x), y: Math.round(y) }))),
		// The shell starts the edit, as it does from the menu, so the next state keeps it going.
		DoubleClickedFolderName: ($, { id }) => $.run(send(ShellCommand.cases.EditFolderName.make({ id }))),
		TypedFolderName: ($, { value }) => $.evolve({ folderName: value }),
		PressedEnterInFolderName: keptFolderName,
		PressedEscapeInFolderName: escapedFolderName,
		BlurredFolderName: keptFolderName,
		// The shell starts the edit, as Rename Tab… in the tab's menu does.
		DoubleClickedTab: ($, { id }) => $.run(send(ShellCommand.cases.EditTabName.make({ id }))),
		TypedTabName: ($, { value }) => $.evolve({ tabName: value }),
		PressedEnterInTabName: keptTabName,
		PressedEscapeInTabName: escapedTabName,
		BlurredTabName: keptTabName,
		ClickedSpace: ($) => $.run(runAction("EditTheme")),
		EnteredBucket: ($) => $.evolve({ hoveringBucket: true }).run(WaitForHoverIntent.make({})),
		LeftBucket: ($) => $.evolve({ hoveringBucket: false }),
		CompletedHoverIntent: ($) =>
			$.model.hoveringBucket && $.model.browser?.overlay === null
				? $.run(measureBucket(false))
				: $.model,
		ClickedBucket: ($) => $.evolve({ hoveringBucket: false }).run(measureBucket(true)),
		ClickedFeedback: ($) => $.run(runAction("SendFeedback")),
		CompletedMeasureBucket: ($, { anchor, expanded }) =>
			$.run(send(ShellCommand.cases.OpenDownloads.make({ anchor, expanded }))),
		EnteredFolderHeader: ($, { id }) =>
			$.model.browser?.folders.find((each) => each.id === id)?.collapsed === true
				? $.evolve({ hoveredFolder: id, folderIntent: id }).run(WaitForFolderPreview.make({}))
				: $.evolve({ hoveredFolder: id, folderIntent: null }),
		// Only the header the pointer is on: leaving another one, after coming onto this, changes nothing.
		LeftFolderHeader: ($, { id }) =>
			$.model.hoveredFolder === id ? $.evolve({ hoveredFolder: null }) : $.model,
		// Only a collapsed folder previews, and not while something is dragged or over the page.
		CompletedFolderHoverIntent: ($) => {
			const id = $.model.hoveredFolder
			const folder = $.model.browser?.folders.find((each) => each.id === id)
			return id !== null &&
				$.model.folderIntent === id &&
				folder?.collapsed === true &&
				$.model.dragging === null &&
				$.model.renaming === null &&
				$.model.renamingTab === null &&
				$.model.browser?.overlay === null &&
				// Hidden while the pointer rested (⌘S), the sidebar has no header to show it beside.
				$.model.browser.sidebarVisible
				? $.run(
						TesseraCommand.measure(HoveredFolderHeader, (rect) =>
							AppMessage.CompletedMeasureFolderHeader({ id, anchor: anchorOf(rect) }),
						),
					)
				: $.model
		},
		CompletedMeasureFolderHeader: ($, { id, anchor }) =>
			anchor === null || $.model.hoveredFolder !== id
				? $.model
				: $.run(send(ShellCommand.cases.OpenFolderPreview.make({ id, anchor }))),
	},
	subscriptions: ({ model }) => [
		// Escape lets the picks go, wherever the keyboard is in the sidebar.
		model.picks.ids.length > 0 &&
			HtmlSubscription.onDocument("keydown", ({ key }) =>
				key === "Escape" ? AppMessage.PressedEscapeWithPicks() : undefined,
			),
		Subscription.make(
			"browserState",
			Stream.unwrap(ShellBridge.useSync((bridge) => bridge.states)).pipe(
				Stream.map((state) => AppMessage.ChangedBrowserState({ state })),
			),
		),
	],
	view: (h, model) => {
		const hidden = edgeListens(model.browser)
		return h
			.extension(BrowserWindow, { edgeListens: hidden })
			.on("enterWindow", ({ x, y }) => AppMessage.EnteredWindow({ x, y }))
			.on("leaveWindow", ({ x, y }) => AppMessage.LeftWindow({ x, y }))
			.children(
				model.browser?.addressBar === "TopBar" && TopBar(h, model),
				model.browser?.addressBar === "Unified" && UnifiedBar(h, model),
				Sidebar(h, model),
				h
					.extension(SidebarResizeEdge, {})
					.key("sidebar-edge")
					.on("reset", () => AppMessage.DoubleClickedSidebarEdge()),
				h
					.extension(PageStage, {})
					.key("content")
					.children(
						model.browser !== null && PagePanes(h, model.browser),
						model.browser !== null &&
							activeTab(model.browser) === undefined &&
							EmptyPage(h, model.browser),
						model.browser?.sidePanel != null && SidePanelCard(h, model.browser.sidePanel),
					),
				EdgeZones(h, model),
			)
	},
})

export const App = AppNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(
			WaitAfterCopy.layer,
			WaitForHoverIntent.layer,
			WaitForFolderPreview.layer,
			WaitAtSidebarEdge.layer,
			WaitForLanding.layer,
			WaitAtHiddenEdge.layer,
			ExpireSelecting.layer,
			SendShellCommand.layer,
		),
	),
)
