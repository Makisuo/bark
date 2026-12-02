/**
 * Electron's user agent names the app and Electron next to Chrome. Google's sign-in, and other sites
 * that refuse embedded browsers, read those tokens and turn the browser away, so tabs send Chrome's
 * own user agent: the same string without them.
 */
export const chromeUserAgent = (electronUserAgent: string): string =>
	electronUserAgent
		.split(" ")
		.filter((token) => !/^(Electron|bark|Bark)\//.test(token))
		.join(" ")
