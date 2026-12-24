/**
 * What the browser UI draws in and behind the page's place (`App.ts`): the shell lays the tabs' own views
 * over it, so this shows only where they leave room. That is the window's themed backdrop, a blank page
 * with no tab, the dividers and ring of a split, and a tab's page that could not load or is waking.
 */
import {
	BrowserState,
	hasOverlay,
	roomForDrop,
	type SidePanel,
	shortcutOf,
	splitOf,
	TabId,
} from "@bark/protocol"
import { isMac, shortcutKeys } from "../keys.ts"
import { problemText } from "../page-problem.ts"
import { EmptyStartPage, SidePanelFrame, SplitPagePanes } from "../tessera/chrome-page.ts"
import { barkThemes } from "../design/index.ts"
import { AppMessage, type H } from "./def.ts"

/**
 * The page's place with no tab on screen, as a blank tab: the mark, the way to open a page (the palette,
 * as ⌘T), and, when there is one to bring back, the last tab closed.
 */
export const EmptyPage = (h: H, browser: BrowserState) => {
	const mac = isMac(browser)
	return h
		.extension(EmptyStartPage, {
			newTabKeys: shortcutKeys(shortcutOf("NewTab", browser.keyBindings) ?? "", mac),
			reopenKeys:
				browser.closedTabs > 0
					? shortcutKeys(shortcutOf("ReopenClosedTab", browser.keyBindings) ?? "", mac)
					: null,
		})
		.theme(barkThemes.topBar)
		.key("empty-page")
		.on("newTab", () => AppMessage.ClickedNewTab())
		.on("reopenClosedTab", () => AppMessage.ClickedReopenClosedTab())
}

/**
 * The page's place, laid out as the shell lays the tabs over it (`paneSpans`): the active tab, or its
 * split's panes, side by side or stacked top to bottom, with resize dividers and problem/waking overlays.
 * While a tab dragged over a split would open a pane in it, the panes make room for it here as the shell's do.
 */
export const PagePanes = (h: H, browser: BrowserState) => {
	const split = splitOf(browser.splits, browser.activeTabId)
	const shown = split?.tabs ?? (browser.activeTabId === null ? [] : [browser.activeTabId])
	if (shown.length === 0) return null
	const room =
		split !== undefined && hasOverlay(browser, "SplitDrop")
			? roomForDrop(split, browser.overlay.tab, browser.overlay.target)
			: undefined
	const sizes = room?.sizes ?? split?.sizes
	const places: ReadonlyArray<TabId | null> =
		room === undefined ? shown : [...shown.slice(0, room.index), null, ...shown.slice(room.index)]
	return h
		.extension(SplitPagePanes, {
			orientation: split?.orientation ?? "Horizontal",
			isSplit: split !== undefined,
			panes: places.map((id, index) => {
				const tab = browser.tabs.find((each) => each.id === id)
				const content =
					tab === undefined
						? ({ _tag: "None" } as const)
						: tab.problem !== null
							? ({ _tag: "Problem", ...problemText(tab.problem) } as const)
							: tab.waking
								? ({ _tag: "Waking", snapshot: tab.snapshot } as const)
								: ({ _tag: "None" } as const)
				return {
					id: id ?? "drop",
					grow: sizes === undefined ? undefined : (sizes[index] ?? 1) * sizes.length,
					focused: split !== undefined && id === browser.activeTabId,
					content,
				}
			}),
		})
		.key("page-panes")
		.on("resetSplit", () =>
			split === undefined ? undefined : AppMessage.DoubleClickedSplitDivider({ id: split.id }),
		)
		.on("reloadTab", ({ id }) => AppMessage.ClickedReloadTab({ id: TabId.make(id) }))
}

/** An extension's side panel (`chrome.sidePanel`), docked at the right of the page's place. */
export const SidePanelCard = (h: H, panel: SidePanel) =>
	h
		.extension(SidePanelFrame, { name: panel.name, icon: panel.icon })
		.key("side-panel")
		.on("close", () => AppMessage.ClickedCloseSidePanel())
