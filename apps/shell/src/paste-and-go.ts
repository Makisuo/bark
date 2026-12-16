/**
 * Paste and Go (⌥⌘V), Arc's "paste clipboard as new tab": a copied link opens in a new tab, other text is
 * searched. Pure, so it is tested without a clipboard.
 */

/** As long as an address bar takes. */
const MAX_LINE = 2048

/** The clipboard's text on one line, as the palette would read it, or `null` when there is none to open. */
export const pasteLine = (text: string | undefined): string | null => {
	if (text === undefined) return null
	const line = text
		.split(/\s+/)
		.filter((word) => word !== "")
		.join(" ")
	return line === "" || line.length > MAX_LINE ? null : line
}
