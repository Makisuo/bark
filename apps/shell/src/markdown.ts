/**
 * A page as a Markdown link, for Copy URL as Markdown (⌥⇧⌘C), as Arc copies it: `[title](url)`. Brackets
 * and backslashes in the title are escaped, and parentheses and spaces in the URL, so the link survives
 * any title and any address. A page with no title is named by its address.
 */
export const markdownLink = (title: string, url: string): string => {
	const text = (title.trim() === "" ? url : title.trim()).replace(/[\\[\]]/g, "\\$&")
	const target = url.replaceAll(" ", "%20").replaceAll("(", "%28").replaceAll(")", "%29")
	return `[${text}](${target})`
}
