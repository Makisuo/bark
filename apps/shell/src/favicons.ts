/**
 * Icons that come as `data:` URLs (a site's inline favicon, Arc's favicon cache, an extension's icon) are
 * kilobytes each. The UI gets the browser's whole state on every change, so instead of the icon it gets a
 * short `bark-icon:` URL that the shell serves the icon at, and its `<img>` loads it once. Pure but for
 * the serving, which `browser.ts` sets up, so it is tested without Electron.
 */
import { createHash } from "node:crypto"

export const ICON_SCHEME = "bark-icon"

export interface Icons {
	/** The URL the UI shows `src` with: a `bark-icon:` URL for a `data:` URL, any other as it is. */
	readonly url: (src: string) => string
	/** The `data:` URL a `bark-icon:` URL stands for, or `undefined` for one it never gave. */
	readonly source: (url: string) => string | undefined
}

export const makeIcons = (): Icons => {
	/** By `data:` URL, the short URL it is served at; a page's icon is asked for on every publish. */
	const urls = new Map<string, string>()
	const sources = new Map<string, string>()
	return {
		url: (src) => {
			if (!src.startsWith("data:")) return src
			const known = urls.get(src)
			if (known !== undefined) return known
			const url = `${ICON_SCHEME}://${createHash("sha1").update(src).digest("hex").slice(0, 20)}`
			urls.set(src, url)
			sources.set(url, src)
			return url
		},
		source: (url) => sources.get(url.replace(/\/$/, "")),
	}
}
