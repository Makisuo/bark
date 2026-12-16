/**
 * Where a Little Arc's links and page go, as in Arc: the links that load in its own window, the "Open in"
 * menu (⇧⌘O) that moves its page into a profile of the main window, and the address a profile other than
 * its own loads. Pure, so the shell and the toolbar agree, and tested without a window.
 */

/** The "Open in" menu, as Arc 1.172 draws it: a search header over a row a profile. */
export const LITTLE_MOVE_MENU_WIDTH = 244
export const LITTLE_MOVE_MENU_HEADER = 46
export const LITTLE_MOVE_MENU_ROW = 46
/** The rows scroll past this. */
export const LITTLE_MOVE_MENU_LIST_MAX = 350
/** "No results", when the search matches no profile. */
export const LITTLE_MOVE_MENU_EMPTY = 64
/** From the window's top edge to the menu's, and from the menu's right edge to the window's. */
export const LITTLE_MOVE_MENU_INSET = 4

/** How tall the list under the search is for `rows` matches: up to 350, then it scrolls. */
export const littleMoveListHeight = (rows: number) =>
	rows <= 0 ? LITTLE_MOVE_MENU_EMPTY : Math.min(rows * LITTLE_MOVE_MENU_ROW, LITTLE_MOVE_MENU_LIST_MAX)

/**
 * The menu's rows: the profile the Little Arc is in first, then the rest in the sidebar's order, those
 * whose name has the search in it, whatever its case.
 */
export const littleMoveRows = <P extends { readonly id: string; readonly name: string }>(
	profiles: ReadonlyArray<P>,
	current: string,
	search: string,
): ReadonlyArray<P> => {
	const wanted = search.trim().toLowerCase()
	const ordered = [
		...profiles.filter((each) => each.id === current),
		...profiles.filter((each) => each.id !== current),
	]
	return wanted === "" ? ordered : ordered.filter((each) => each.name.toLowerCase().includes(wanted))
}

const isPage = (url: string | null) => url !== null && url !== "" && url !== "about:blank"

/**
 * The address another profile loads when the Little Arc's page moves there. A page cannot change profiles,
 * so the other one loads the link anew: the link the Little Arc opened, not where its redirects ended,
 * which answered the first profile's cookies (a sign-in only that session can finish). Once the page has
 * gone on from that link (`wentOn`: it can go back), the page shown is the one to keep.
 */
export const littleMoveAddress = ({
	opened,
	shown,
	wentOn,
}: {
	readonly opened: string | null
	readonly shown: string
	readonly wentOn: boolean
}) => (!wentOn && opened !== null && isPage(opened) ? opened : isPage(shown) ? shown : "about:blank")

/**
 * Whether a link the Little Arc's page opens loads in the Little Arc itself: one that asks for a tab in
 * front (`newTab`: target=_blank, `window.open` without features), as a web page or a file. A Little Arc
 * has no tabs, and one window more for each would pile up. A blank page a script fills keeps its opener
 * as a tab of its own; a ⌘-click (a tab behind) opens in the main window.
 */
export const littleLoadsInPlace = (target: string, newTab: boolean) =>
	newTab && /^(https?|file):/i.test(target)
