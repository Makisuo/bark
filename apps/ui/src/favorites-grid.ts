/**
 * How many Favorites sit side by side, as Arc lays them out (Arc 1.170–1.171, measured by Cra from Arc's
 * accessibility frames: 1–9 favorites at sidebar widths 100–347).
 *
 * The grid takes the most columns, up to four, that keep a tile at least 47 wide. Then it takes the fewest
 * columns that need no more rows than that, so the rows come out even: five go 3 + 2, seven 4 + 3, nine
 * 3 × 3, and four in a 200 wide sidebar 2 × 2. A short last row keeps the tile width and starts at the left.
 */

/** The narrowest a tile gets: as wide as Arc's tile is tall. */
const FAVORITE_LEAST_WIDTH = 47
/** The room between two tiles, across and down. */
const FAVORITE_GAP = 8
/** Arc never puts more than four side by side, however wide the sidebar. */
const FAVORITES_PER_ROW = 4
/** The grid is the sidebar less 8 each side. */
const FAVORITES_INSET = 16

/** The columns of a grid `width` wide that holds `count` favorites. */
export const favoritesColumns = (count: number, width: number) => {
	let widest = 1
	for (let n = FAVORITES_PER_ROW; n > 1; n--)
		if ((width - (n - 1) * FAVORITE_GAP) / n >= FAVORITE_LEAST_WIDTH) {
			widest = n
			break
		}
	if (count <= 0) return widest
	const rows = Math.ceil(count / widest)
	return Math.ceil(count / rows)
}

/** The columns of the Favorites grid in a sidebar `sidebarWidth` wide. */
export const sidebarFavoritesColumns = (count: number, sidebarWidth: number) =>
	favoritesColumns(count, sidebarWidth - FAVORITES_INSET)
