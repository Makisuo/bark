/**
 * The UI never loads a site's icon itself. A `data:` icon (a site's inline favicon, Arc's favicon cache,
 * an extension's icon) is kilobytes, and the UI gets the browser's whole state on every change; a web icon
 * loaded by the UI's page would go without the cookies of the profile it belongs to, so a site behind a
 * sign-in would answer with its sign-in page instead. So the UI gets a short `bark-icon:` URL for either,
 * and the shell serves it: a `data:` URL as it is, a web one fetched in its owner's session, as Chromium's
 * and Firefox's tab strips show an icon their tab fetched. Pure but for the serving, which `browser.ts`
 * sets up, so it is tested without Electron.
 *
 * The icons are kept up to a count and a size, the least recently shown going first, but never one the
 * state last sent shows: each state is built by asking for its icons' URLs, and `settle` after it marks
 * those as in use. An icon let go and seen again gets the same URL, which is made from the icon (and, for
 * a web one, its owner's key) itself.
 */
import { createHash } from "node:crypto"

export const ICON_SCHEME = "bark-icon"

/** How many icons are kept, and how many characters of their URLs, before the least recently shown go. */
const MAX_ICONS = 1000
const MAX_ICON_CHARS = 8 * 1024 * 1024

/** What a `bark-icon:` URL stands for: the icon's own URL, and for a web one who fetches it. */
export interface IconSource<O> {
	readonly src: string
	/** The owner whose session fetches a web icon; `undefined` for a `data:` one. */
	readonly owner: O | undefined
}

export interface Icons<O> {
	/**
	 * The URL the UI shows `src` with: a `bark-icon:` URL for a `data:` URL, or for a web one when `owner`
	 * (with `key`, which tells owners apart) says whose session fetches it; any other as it is.
	 */
	readonly url: (src: string, owner?: { readonly key: string; readonly value: O }) => string
	/** What a `bark-icon:` URL stands for, or `undefined` for one it never gave or let go. */
	readonly source: (url: string) => IconSource<O> | undefined
	/**
	 * Says the state that asked for icons since the last call has been sent: those it showed are kept, and
	 * past the limits the least recently shown of the others are let go.
	 */
	readonly settle: () => void
}

interface Kept<O> {
	readonly url: string
	readonly source: IconSource<O>
	/** The round of `settle` it was last asked for in. */
	round: number
}

const isWeb = (src: string) => src.startsWith("https://") || src.startsWith("http://")

export const makeIcons = <O = never>(limits = { icons: MAX_ICONS, chars: MAX_ICON_CHARS }): Icons<O> => {
	/** By what the URL is made from, the icon kept, least recently asked for first. */
	const kept = new Map<string, Kept<O>>()
	const sources = new Map<string, IconSource<O>>()
	let chars = 0
	let round = 0
	return {
		url: (src, owner) => {
			const web = isWeb(src)
			if (!src.startsWith("data:") && !(web && owner !== undefined)) return src
			const key = web && owner !== undefined ? `${owner.key}\n${src}` : src
			const known = kept.get(key)
			if (known !== undefined) {
				known.round = round
				// To the end, as the most recently asked for.
				kept.delete(key)
				kept.set(key, known)
				return known.url
			}
			const url = `${ICON_SCHEME}://${createHash("sha1").update(key).digest("hex").slice(0, 20)}`
			const source: IconSource<O> = { src, owner: web ? owner?.value : undefined }
			kept.set(key, { url, source, round })
			sources.set(url, source)
			chars += key.length
			return url
		},
		source: (url) => sources.get(url.replace(/\/$/, "")),
		settle: () => {
			for (const [key, each] of kept) {
				if (kept.size <= limits.icons && chars <= limits.chars) break
				// The rest were asked for in this round, by the state just sent.
				if (each.round === round) break
				kept.delete(key)
				sources.delete(each.url)
				chars -= key.length
			}
			round++
		},
	}
}
