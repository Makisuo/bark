/**
 * Back on a tab a link opened, as in Arc: once its page has nothing behind it, Back closes the tab and
 * shows the one the link was clicked in, its referrer. Only a Today tab, on its own: closing a Favorite or a
 * Pinned tab, or a pane of a split, is not what Back means there. Pure, so the toolbar's Back and the
 * action agree.
 */

/** What Back does: the page's own history, the referrer, or nothing. */
export type BackStep = "History" | "Referrer" | "None"

export const backStep = ({
	canGoBack,
	hasReferrer,
	today,
	inSplit,
}: {
	/** The page has an entry behind the one it shows. */
	readonly canGoBack: boolean
	/**
	 * The tab a link opened this one from is still open, in the same profile: never another profile's, so a
	 * Private tab's Back never shows a tab outside Private, nor another's a Private one.
	 */
	readonly hasReferrer: boolean
	readonly today: boolean
	readonly inSplit: boolean
}): BackStep => (canGoBack ? "History" : hasReferrer && today && !inSplit ? "Referrer" : "None")
