/**
 * What the find bar says of a search: `3 of 12` once Chromium has selected a match, the count alone
 * before it has, `No matches`, and nothing while the field is empty.
 */
export const findCount = (query: string, matches: number, active: number): string => {
	if (query === "") return ""
	if (matches === 0) return "No matches"
	if (active === 0) return matches === 1 ? "1 match" : `${matches} matches`
	return `${active} of ${matches}`
}
