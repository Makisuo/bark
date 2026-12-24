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
import { activeWithin, DropSlot, type PinnedRow, slotOnFolder } from "../pinned.ts"
import {
	InlineNameField,
	LiveFolderCard,
	PinnedFolderBody,
	PinnedFolderHeader,
	PinnedFolderItem,
	TabDropArea,
	TabList,
} from "../tessera/chrome-tabs.ts"
import { AppMessage, FolderNameInput, type H, HoveredFolderHeader } from "./def.ts"
import {
	type Box,
	droppedOn,
	fractionOf,
	type Pane,
	pinnedDropState,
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
				pinnedDropState(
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

/** A folder in Pinned: its draggable/droppable header, its collapsible body, and its collapsed active tab. */
function FolderView(
	h: H,
	folder: PinnedFolder,
	children: ReadonlyArray<PinnedRow>,
	index: number,
	count: number,
	pane: Pane,
): Row {
	const into = pane.dropSlot?._tag === "Into" && pane.dropSlot.folder === folder.id
	const renaming = pane.renaming === folder.id
	const slotAt = (box: Box) => slotOnFolder(folder, index, fractionOf(box))
	const header = h
		.extension(PinnedFolderHeader, {
			folderId: folder.id,
			name: folder.name,
			collapsed: folder.collapsed,
			dropInto: into,
			renaming,
		})
		.key("header")
		.on("toggle", () => AppMessage.ClickedFolderHeader({ id: folder.id }))
		.on("rename", () => AppMessage.DoubleClickedFolderName({ id: folder.id }))
		.on("contextMenu", ({ x, y }) => AppMessage.RightClickedFolder({ id: folder.id, x, y }))
		.on("enter", () => AppMessage.EnteredFolderHeader({ id: folder.id }))
		.on("leave", () => AppMessage.LeftFolderHeader({ id: folder.id }))
		.on("dragStart", () => AppMessage.StartedDraggingFolder({ id: folder.id }))
		.on("dragEnd", () => AppMessage.EndedDragging())
		.on("dragOver", (box) => AppMessage.DraggedOver({ slot: slotAt(box) }))
		.on("drop", (box) => droppedOn(box.data, slotAt(box)))
		.children(
			renaming &&
				h
					.extension(InlineNameField, {
						kind: "folder",
						placeholder: "Folder Name",
						maxLength: FOLDER_NAME_MAX,
						value: pane.folderName ?? folder.name,
					})
					.key("input")
					.ref(FolderNameInput)
					.on("change", ({ value }) => AppMessage.TypedFolderName({ value }))
					.on("submit", () => AppMessage.PressedEnterInFolderName())
					.on("escape", () => AppMessage.PressedEscapeInFolderName())
					.on("blur", () => AppMessage.BlurredFolderName()),
		)
	const emptySlot = DropSlot.cases.Into.make({ folder: folder.id })
	return h
		.extension(PinnedFolderItem, {
			collapsed: folder.collapsed,
			dropState: pinnedDropState(pane.dropSlot, folder.parent, index, index === count - 1, folder.id),
		})
		.key(`folder:${folder.id}`)
		.children(
			pane.hoveredFolder === folder.id ? header.ref(HoveredFolderHeader) : header,
			h
				.extension(PinnedFolderBody, { collapsed: folder.collapsed })
				.key("body")
				.children(
					children.length === 0
						? h
								.extension(TabDropArea, { zone: "folderEmpty", empty: true })
								.key("empty")
								.on("dragOver", () => AppMessage.DraggedOver({ slot: emptySlot }))
								.on("drop", ({ data }) => droppedOn(data, emptySlot))
						: PinnedRows(h, children, folder.id, folder.collapsed ? foldedPane(pane) : pane),
				),
			folder.collapsed && CollapsedActiveTab(h, children, pane),
		)
}

const foldedPane = (pane: Pane): Pane => ({
	...pane,
	dropSlot: null,
	renaming: null,
	renamingTab: null,
	folded: true,
})

const CollapsedActiveTab = (h: H, children: ReadonlyArray<PinnedRow>, pane: Pane) => {
	const row = OpenPinnedRow(h, children, pane)
	return (
		row !== undefined &&
		h.extension(TabList, { kind: "folderChildren" }).key("collapsed-active").children(row)
	)
}

/** The row of the active tab among `children`, folders and all, as a collapsed folder or collapsed Pinned shows it. */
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
				"none",
				() => onto ?? DropSlot.cases.Pinned.make({ folder: active.folder, index: active.index }),
			)
}

const tabsIn = (rows: ReadonlyArray<PinnedRow>): Array<Tab> =>
	rows.flatMap((row) => (row._tag === "Tab" ? [row.tab] : tabsIn(row.children)))

const liveFolderEmpty = (folder: LiveFolder): string | null =>
	Match.value(folder.status).pipe(
		Match.when("SignedOut", () => "Click the key to sign in to GitHub"),
		Match.when("Ready", () => (folder.items.length === 0 ? "No open pull requests" : null)),
		Match.whenOr("Loading", "Failed", () => null),
		Match.exhaustive,
	)

/** A live folder above Pinned (e.g. GitHub Pull Requests). */
export const LiveFolderView = (h: H, folder: LiveFolder, activeUrl: string | null) =>
	h
		.extension(LiveFolderCard, {
			name: folder.name,
			collapsed: folder.collapsed,
			status: folder.status,
			error: folder.error,
			emptyText: liveFolderEmpty(folder),
			items: folder.items.map((item) => ({
				url: item.url,
				title: item.title,
				repository: item.repository,
				number: item.number,
				role: item.role,
				draft: item.draft,
				failing: item.failing,
				active: activeUrl !== null && isItemTab(item.url, activeUrl),
			})),
		})
		.key(folder.id)
		.on("toggle", () => AppMessage.ClickedLiveFolderHeader({ id: folder.id }))
		.on("connect", () => AppMessage.ClickedLiveFolderKey({ id: folder.id }))
		.on("openItem", ({ url }) => AppMessage.ClickedLiveFolderItem({ id: folder.id, url }))
		.on("contextMenu", ({ x, y }) => AppMessage.RightClickedLiveFolder({ id: folder.id, x, y }))
