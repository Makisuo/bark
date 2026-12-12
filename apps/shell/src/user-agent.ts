/** Keep Bark's identity and Chrome compatibility while omitting the Electron runtime. */
export const chromeUserAgent = (electronUserAgent: string): string =>
	electronUserAgent
		.split(" ")
		.filter((token) => !token.startsWith("Electron/"))
		.join(" ")
