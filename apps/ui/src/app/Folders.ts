/**
 * Pinned's rows and its folders, which hold rows of their own (`TabRows.ts` draws the tabs among them),
 * and the live folders above Pinned, which fill themselves.
 */
import {
	FOLDER_NAME_MAX,
	FolderId,
	isItemTab,
	type LiveFolder,
	type PinnedFolder,
	SplitId,
	type Tab,
} from "@bark/protocol"
import { Match } from "effect"
import { Icon } from "../Icon.ts"
import { activeWithin, DropSlot, type PinnedRow, slotOnFolder } from "../pinned.ts"
import { TAB_DRAG } from "../SplitDrop.ts"
import { AppMessage, FOLDER_DRAG, FolderNameInput, type H, HoveredFolderHeader } from "./def.ts"
import {
	type Box,
	droppedOn,
	DropZone,
	fractionOf,
	nameKey,
	type Pane,
	pinnedDropClass,
	PinnedTabRow,
	type Row,
	splitAmong,
	SplitRow,
} from "./TabRows.ts"

/** The rows of a Pinned folder's children, or of the top of Pinned for `folder` `null`. */
export const PinnedRows = (
	h: H,
	rows: ReadonlyArray<PinnedRow>,
	folder: FolderId | null,
	pane: Pane,
): Array<Row> => {
	const listed = rows.flatMap((row) => (row._tag === "Tab" ? [row.tab] : []))
	// A split is one row, where its first tab is.
	const drawn = new Set<SplitId>()
	return rows.flatMap((row, index): Array<Row> => {
		if (row._tag === "Folder") return [FolderView(h, row.folder, row.children, index, rows.length, pane)]
		const found = splitAmong(pane, row.tab, listed)
		if (found === undefined) return [PinnedTabRow(h, row.tab, folder, index, rows.length, pane)]
		if (drawn.has(found.split.id)) return []
		drawn.add(found.split.id)
		const span = found.members.length
		return [
			SplitRow(
				h,
				found.first,
				found.members,
				pane,
				pinnedDropClass(
					pane.dropSlot,
					folder,
					index,
					index + span === rows.length,
					found.first.id,
					span,
				),
				(box) =>
					DropSlot.cases.Pinned.make({
						folder,
						index: box.y < box.height / 2 ? index : index + span,
					}),
			),
		]
	})
}

/**
 * The folder's header row: a button with its glyph and name that collapses or expands it (double-click
 * renames it), or, while it is being named, the glyph and the field the name is typed into.
 */
const FolderHeading = (h: H, folder: PinnedFolder, pane: Pane) => {
	const glyph = Icon(h, folder.collapsed ? "folder" : "folder-open")
	if (pane.renaming !== folder.id)
		return [
			h.button
				.class("pinned-folder-toggle")
				.attrs({ "aria-expanded": String(!folder.collapsed), title: folder.name })
				.on("click", AppMessage.ClickedFolderHeader({ id: folder.id }))
				.on("dblclick", AppMessage.DoubleClickedFolderName({ id: folder.id }))
				.children(glyph, h.span.class("pinned-folder-name").children(folder.name)),
		]
	return [
		h.span.class("pinned-folder-glyph").children(glyph),
		h.input
			.ref(FolderNameInput)
			.class("pinned-folder-input")
			.attrs({
				type: "text",
				"aria-label": "Folder Name",
				placeholder: "Folder Name",
				spellcheck: "false",
				autocomplete: "off",
				maxlength: String(FOLDER_NAME_MAX),
			})
			.value(pane.folderName ?? folder.name)
			.on("input", ({ value }) => AppMessage.TypedFolderName({ value }))
			.on(
				"keydown",
				nameKey(AppMessage.PressedEnterInFolderName(), AppMessage.PressedEscapeInFolderName()),
			)
			.on("blur", AppMessage.BlurredFolderName()),
	]
}

/**
 * A folder in Pinned, as Arc's: its header (click to collapse or expand, double-click the name to rename,
 * right-click for its menu) and, open, what it holds, a step in. The header is dragged to move the folder;
 * a drop on its top third lands before it, below that into it. Empty and open, it says so, and takes drops.
 */
function FolderView(
	h: H,
	folder: PinnedFolder,
	children: ReadonlyArray<PinnedRow>,
	index: number,
	count: number,
	pane: Pane,
): Row {
	const into = pane.dropSlot?._tag === "Into" && pane.dropSlot.folder === folder.id
	const slotAt = (box: Box) => slotOnFolder(folder, index, fractionOf(box))
	const header = h.div
		.class("pinned-folder-header", into && "drop-into")
		.attr("data-folder-header", folder.id)
		.draggable({ [FOLDER_DRAG]: folder.id }, { effectAllowed: "move" })
		.on("dragstart", AppMessage.StartedDraggingFolder({ id: folder.id }))
		.on("dragend", AppMessage.EndedDragging())
		.dropTarget({ accepts: [TAB_DRAG, FOLDER_DRAG], dropEffect: "move" })
		.on("dragover", (box) => AppMessage.DraggedOver({ slot: slotAt(box) }))
		.on("drop", (box) => droppedOn(box.data, slotAt(box)))
		.on("contextmenu", ({ x, y }) => AppMessage.RightClickedFolder({ id: folder.id, x, y }), {
			preventDefault: true,
		})
		// Resting on a collapsed folder previews what it holds (`FolderPreview.ts`).
		.on("mouseenter", AppMessage.EnteredFolderHeader({ id: folder.id }))
		.on("mouseleave", AppMessage.LeftFolderHeader({ id: folder.id }))
		.children(FolderHeading(h, folder, pane))
	return h.li
		.key(`folder:${folder.id}`)
		.class(
			"pinned-folder",
			folder.collapsed && "collapsed",
			pinnedDropClass(pane.dropSlot, folder.parent, index, index === count - 1, folder.id),
		)
		.children(
			pane.hoveredFolder === folder.id ? header.ref(HoveredFolderHeader) : header,
			// What it holds stays drawn while it is collapsed, folded to nothing, so it opens and closes
			// in place. Folded, it takes no pointer or keyboard, and none of it glides or takes a drop.
			h.div
				.class("pinned-folder-body", folder.collapsed && "folded")
				.prop("inert", folder.collapsed)
				.children(
					h.div
						.class("pinned-folder-clip")
						.children(
							h.ul
								.class("tabs pinned-folder-children")
								.children(
									children.length === 0
										? h.li
												.class("pinned-folder-empty-row")
												.children(
													DropZone(
														h.div.class("pinned-folder-empty"),
														DropSlot.cases.Into.make({ folder: folder.id }),
													).children("Empty"),
												)
										: PinnedRows(
												h,
												children,
												folder.id,
												folder.collapsed ? foldedPane(pane) : pane,
											),
								),
						),
				),
			folder.collapsed && CollapsedActiveTab(h, children, pane),
		)
}

/** What a collapsed folder's hidden rows are drawn with: none of them takes a drop or is renamed. */
const foldedPane = (pane: Pane): Pane => ({
	...pane,
	dropSlot: null,
	renaming: null,
	renamingTab: null,
})

/** A collapsed folder's active tab, which it still shows under its header, as Arc's does. */
const CollapsedActiveTab = (h: H, children: ReadonlyArray<PinnedRow>, pane: Pane) => {
	const row = OpenPinnedRow(h, children, pane)
	return row !== undefined && h.ul.class("tabs pinned-folder-children").children(row)
}

/**
 * The row of the active tab among `children`, folders and all, as a collapsed folder or collapsed Pinned
 * shows it: its split whole, as its row is when open. `onto`, when given, is where any drop on it lands.
 */
export const OpenPinnedRow = (h: H, children: ReadonlyArray<PinnedRow>, pane: Pane, onto?: DropSlot) => {
	const active = activeWithin(children, pane.shownTabId)
	if (active === undefined) return undefined
	const found = splitAmong(pane, active.tab, tabsIn(children))
	return found === undefined
		? PinnedTabRow(h, active.tab, active.folder, active.index, active.count, pane, onto)
		: SplitRow(
				h,
				found.first,
				found.members,
				pane,
				false,
				() => onto ?? DropSlot.cases.Pinned.make({ folder: active.folder, index: active.index }),
			)
}

/** Every tab in the rows, in folders too. */
const tabsIn = (rows: ReadonlyArray<PinnedRow>): Array<Tab> =>
	rows.flatMap((row) => (row._tag === "Tab" ? [row.tab] : tabsIn(row.children)))

/** What a live folder shows at the right of its header: its key, that it is reading, or how many it has. */
const LiveFolderStatusView = (h: H, folder: LiveFolder) =>
	Match.value(folder.status).pipe(
		Match.when("SignedOut", () =>
			h.button
				.class("live-folder-key")
				.attrs({ "aria-label": "Sign in to GitHub", title: "Sign in to GitHub" })
				.on("click", AppMessage.ClickedLiveFolderKey({ id: folder.id }))
				.children(Icon(h, "key")),
		),
		Match.when("Loading", () =>
			h.span.class("live-folder-spinner").attrs({ role: "status", "aria-label": "Loading" }),
		),
		Match.when("Failed", () =>
			h.span
				.class("live-folder-failed")
				.attrs({
					role: "img",
					title: folder.error ?? "Could not reach GitHub",
					"aria-label": "Could not reach GitHub",
				})
				.children("!"),
		),
		Match.when("Ready", () => h.span.class("live-folder-count").children(String(folder.items.length))),
		Match.exhaustive,
	)

/** The line a live folder shows in place of items it has none of. */
const liveFolderEmpty = (folder: LiveFolder): string | null =>
	Match.value(folder.status).pipe(
		Match.when("SignedOut", () => "Click the key to sign in to GitHub"),
		Match.when("Ready", () => (folder.items.length === 0 ? "No open pull requests" : null)),
		Match.whenOr("Loading", "Failed", () => null),
		Match.exhaustive,
	)

/**
 * A live folder, as Arc's: a folder above the Pinned tabs that fills itself. Its header collapses it,
 * right-clicked it has its menu (refresh, remove), and each item opens its tab, or the one already on it.
 */
export const LiveFolderView = (h: H, folder: LiveFolder, activeUrl: string | null) => {
	const empty = liveFolderEmpty(folder)
	return h.div
		.key(folder.id)
		.class("live-folder", folder.collapsed && "collapsed")
		.on("contextmenu", ({ x, y }) => AppMessage.RightClickedLiveFolder({ id: folder.id, x, y }), {
			preventDefault: true,
		})
		.children(
			h.div.class("live-folder-header").children(
				h.button
					.class("live-folder-toggle")
					.attrs({ "aria-expanded": String(!folder.collapsed), title: folder.name })
					.on("click", AppMessage.ClickedLiveFolderHeader({ id: folder.id }))
					.children(Icon(h, "folder"), h.span.class("live-folder-name").children(folder.name)),
				LiveFolderStatusView(h, folder),
			),
			!folder.collapsed &&
				h.ul.class("tabs live-folder-items").children(
					folder.items.map((item) => {
						const active = activeUrl !== null && isItemTab(item.url, activeUrl)
						return h.li
							.key(item.url)
							.class(
								"tab",
								"live-folder-item",
								item.role === "Reviewer" && "review",
								active && "active",
								item.draft && "draft",
							)
							.children(
								h.button
									.class("tab-select")
									.attrs({
										title: `${item.repository} #${item.number}${item.draft ? " (draft)" : ""}${item.role === "Reviewer" ? " · review requested" : ""}`,
										"aria-current": active ? "page" : undefined,
									})
									.on(
										"click",
										AppMessage.ClickedLiveFolderItem({ id: folder.id, url: item.url }),
									)
									.children(
										h.span
											.class("live-folder-item-glyph")
											.children(Icon(h, "pull-request")),
										h.span.class("tab-title").children(item.title),
									),
							)
					}),
					empty !== null && h.li.class("live-folder-empty").children(empty),
				),
		)
}
