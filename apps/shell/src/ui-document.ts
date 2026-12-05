/**
 * Which addresses are the browser UI's own document, the only page its views may show and the only one
 * whose messages speak for it (`ElectronEngine.ts`). Pure, so it is tested without Electron.
 */
import { pathToFileURL } from "node:url"

/**
 * Whether a URL is the UI's document: the built file `uiFile` with any query (which says which of the
 * UI's pages a view shows), or, while the UI is worked on from a dev server at `devUrl`, any page of that
 * server, which reloads it.
 */
export const makeIsUiDocument = (devUrl: string | undefined, uiFile: string) => {
	const document = new URL(
		devUrl !== undefined && URL.canParse(devUrl) ? devUrl : pathToFileURL(uiFile).href,
	)
	const fromDevServer = devUrl !== undefined && URL.canParse(devUrl)
	return (url: string): boolean => {
		if (!URL.canParse(url)) return false
		const parsed = new URL(url)
		return fromDevServer
			? parsed.origin === document.origin
			: parsed.protocol === "file:" && parsed.pathname === document.pathname
	}
}
