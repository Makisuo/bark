/**
 * Icons that come as `data:` URLs (a site's inline favicon, Arc's favicon cache, an extension's icon) are
 * kilobytes each. The UI gets the browser's whole state on every change, so instead of the icon it gets a
 * short `bark-icon:` URL that the shell serves the icon at, and its `<img>` loads it once. Pure but for
 * the serving, which `browser.ts` sets up, so it is tested without Electron.
 *
 * The icons are kept up to a count and a size, the least recently shown going first, but never one the
 * state last sent shows: each state is built by asking for its icons' URLs, and `settle` after it marks
 * those as in use. An icon let go and seen again gets the same URL, which is made from the icon itself.
 */
import { createHash } from "node:crypto"

export const ICON_SCHEME = "bark-icon"

/** How many icons are kept, and how many characters of `data:` URL, before the least recently shown go. */
const MAX_ICONS = 1000
const MAX_ICON_CHARS = 8 * 1024 * 1024

export interface Icons {
	/** The URL the UI shows `src` with: a `bark-icon:` URL for a `data:` URL, any other as it is. */
	readonly url: (src: string) => string
	/** The `data:` URL a `bark-icon:` URL stands for, or `undefined` for one it never gave or let go. */
	readonly source: (url: string) => string | undefined
	/**
	 * Says the state that asked for icons since the last call has been sent: those it showed are kept, and
	 * past the limits the least recently shown of the others are let go.
	 */
	readonly settle: () => void
}

interface Kept {
	readonly url: string
	/** The round of `settle` it was last asked for in. */
	round: number
}

export const makeIcons = (limits = { icons: MAX_ICONS, chars: MAX_ICON_CHARS }): Icons => {
	/** By `data:` URL, the short URL it is served at, least recently asked for first. */
	const kept = new Map<string, Kept>()
	const sources = new Map<string, string>()
	let chars = 0
	let round = 0
	return {
		url: (src) => {
			if (!src.startsWith("data:")) return src
			const known = kept.get(src)
			if (known !== undefined) {
				known.round = round
				// To the end, as the most recently asked for.
				kept.delete(src)
				kept.set(src, known)
				return known.url
			}
			const url = `${ICON_SCHEME}://${createHash("sha1").update(src).digest("hex").slice(0, 20)}`
			kept.set(src, { url, round })
			sources.set(url, src)
			chars += src.length
			return url
		},
		source: (url) => sources.get(url.replace(/\/$/, "")),
		settle: () => {
			for (const [src, each] of kept) {
				if (kept.size <= limits.icons && chars <= limits.chars) break
				// The rest were asked for in this round, by the state just sent.
				if (each.round === round) break
				kept.delete(src)
				sources.delete(each.url)
				chars -= src.length
			}
			round++
		},
	}
}
