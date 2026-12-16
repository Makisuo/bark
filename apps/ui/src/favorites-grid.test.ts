import { describe, expect, it } from "vitest"
import { favoritesColumns, sidebarFavoritesColumns } from "./favorites-grid.ts"

// Arc's widths are the sidebar's (Cra's `FavoritesLayoutTests`, from Arc's accessibility frames). The grid
// is 16 narrower.
describe("the Favorites grid's columns, as Arc measures", () => {
	// Arc 1.170, 29 Oct 2026: four favorites at each sidebar width.
	it.each([
		[347, 4],
		[300, 4],
		[260, 4],
		[230, 4],
		[227, 2],
		[225, 2],
		[220, 2],
		[212, 2],
		[205, 2],
		[200, 2],
		[170, 2],
		[140, 2],
		[100, 1],
	])("puts four favorites in a %i wide sidebar in %i columns", (width, columns) => {
		expect(sidebarFavoritesColumns(4, width)).toBe(columns)
	})

	// Arc 1.171, 31 Oct 2026: one to nine favorites at five widths.
	it.each([
		[347, [1, 2, 3, 4, 3, 3, 4, 4, 3]],
		[230, [1, 2, 3, 4, 3, 3, 4, 4, 3]],
		[200, [1, 2, 3, 2, 3, 3, 3, 3, 3]],
		[140, [1, 2, 2, 2, 2, 2, 2, 2, 2]],
		[100, [1, 1, 1, 1, 1, 1, 1, 1, 1]],
	])("evens out the rows in a %i wide sidebar", (width, byCount) => {
		expect(byCount.map((_, i) => sidebarFavoritesColumns(i + 1, width))).toEqual(byCount)
	})

	it("never goes past four columns, however wide", () => {
		expect(sidebarFavoritesColumns(12, 500)).toBe(4)
	})

	it("gives an empty grid the most columns that fit, for a tile dragged in", () => {
		expect(favoritesColumns(0, 331)).toBe(4)
		expect(favoritesColumns(0, 20)).toBe(1)
	})
})
