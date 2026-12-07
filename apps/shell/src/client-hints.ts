/**
 * Chrome sends its low-entropy client hints (`Sec-CH-UA`, `Sec-CH-UA-Mobile`, `Sec-CH-UA-Platform`) with
 * every request to a secure origin. Electron leaves Chromium's client hints delegate out, so the
 * browser process adds none to navigations: a page's own fetches carry them, but the document and its
 * frames arrive without. Cloudflare's challenge, and its Turnstile widget in a frame, read a Chrome user
 * agent with no hints as a bot and refuse the browser. The tabs' session adds them back to navigations,
 * with the same values the page reads from `navigator.userAgentData`.
 */

/**
 * The brands Chromium lists for itself with no browser brand of its own, as Electron does: a greased
 * brand and `Chromium`, each ordered and spelled by the major version (`GenerateBrandVersionList`).
 */
const brands = (major: number): ReadonlyArray<{ readonly brand: string; readonly version: string }> => {
	const chars = [" ", "(", ":", "-", ".", "/", ")", ";", "=", "?", "_"]
	const versions = ["8", "99", "24"]
	const greased = {
		brand: `Not${chars[major % chars.length]}A${chars[(major + 1) % chars.length]}Brand`,
		version: versions[major % versions.length] ?? "99",
	}
	const chromium = { brand: "Chromium", version: String(major) }
	return major % 2 === 0 ? [greased, chromium] : [chromium, greased]
}

/** `Sec-CH-UA`, as Chromium writes the brand list. */
export const secChUa = (major: number): string =>
	brands(major)
		.map(({ brand, version }) => `"${brand}";v="${version}"`)
		.join(", ")

/** `navigator.userAgentData.platform` for the OS Bark runs on. */
const platformName = (platform: NodeJS.Platform): string =>
	platform === "darwin" ? "macOS" : platform === "win32" ? "Windows" : "Linux"

/** Origins Chromium sends hints to: https, and http only on this machine. */
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"])
const trustworthy = (url: string): boolean => {
	if (!URL.canParse(url)) return false
	const { protocol, hostname } = new URL(url)
	return protocol === "https:" || (protocol === "http:" && LOOPBACK.has(hostname))
}

/** The navigations Electron sends without hints. */
export const NAVIGATIONS = {
	urls: ["https://*/*", "http://localhost/*", "http://127.0.0.1/*", "http://[::1]/*"],
	types: ["mainFrame", "subFrame"] as Array<"mainFrame" | "subFrame">,
}

/**
 * The request's headers with Chrome's low-entropy hints added, when it goes to a secure origin and
 * carries none yet. Hints a request already has (from the renderer, or an extension) are kept, and
 * non-Chrome user agents (such as mobile Safari device emulation) are left untouched.
 */
export const withClientHints = (
	url: string,
	headers: Record<string, string>,
	major: number,
	platform: NodeJS.Platform,
): Record<string, string> => {
	if (!trustworthy(url)) return headers
	if (Object.keys(headers).some((name) => name.toLowerCase() === "sec-ch-ua")) return headers
	const uaKey = Object.keys(headers).find((name) => name.toLowerCase() === "user-agent")
	const ua = uaKey === undefined ? undefined : headers[uaKey]
	if (ua !== undefined && !ua.includes("Chrome/")) return headers
	const mobile = ua !== undefined && /\bMobile\b/i.test(ua)
	const chPlatform = ua !== undefined && /\bAndroid\b/i.test(ua) ? "Android" : platformName(platform)
	return {
		...headers,
		"sec-ch-ua": secChUa(major),
		"sec-ch-ua-mobile": mobile ? "?1" : "?0",
		"sec-ch-ua-platform": `"${chPlatform}"`,
	}
}
