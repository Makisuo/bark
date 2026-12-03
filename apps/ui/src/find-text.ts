/**
 * What the find bar says of a search: `3 of 12` once Chromium has selected a match, the count alone
 * before it has, `No matches`, and nothing while the field is empty or the page has not answered yet.
 */
export const findCount = (query: string, searched: boolean, matches: number, active: number): string => {
	if (query === "" || !searched) return ""
	if (matches === 0) return "No matches"
	if (active === 0) return matches === 1 ? "1 match" : `${matches} matches`
	return `${active} of ${matches}`
}
