/**
 * Chrome sends its low-entropy client hints (`Sec-CH-UA`, `Sec-CH-UA-Mobile`, `Sec-CH-UA-Platform`) with
 * every request to a secure origin. Electron leaves Chromium's client hints delegate out, so the
 * browser process adds none to navigations: a page's own fetches carry them, but the document and its
 * frames arrive without. Cloudflare's challenge, and its Turnstile widget in a frame, read a Chrome user
 * agent with no hints as a bot and refuse the browser. Bark adds them back to navigations, with the same
 * values the page reads from `navigator.userAgentData`.
 *
 * A profile's session adds them with a `declarativeNetRequest` rule of a built-in extension
 * (`clientHintsExtension`), not with `session.webRequest`: in Electron, any `session.webRequest` listener
 * on a session turns off Chromium's extension request handling for it, so every extension's
 * `chrome.webRequest` events and `declarativeNetRequest` rules stop (Okta's plugin and uBlock Origin Lite
 * among them). A Private profile's session, in memory, where Electron loads no extensions at all, keeps
 * the listener (`withClientHints`).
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

/** The hints a desktop Chrome on `platform` sends: those `withClientHints` adds to a Chrome request. */
const desktopHints = (major: number, platform: NodeJS.Platform) => [
	{ header: "sec-ch-ua", value: secChUa(major) },
	{ header: "sec-ch-ua-mobile", value: "?0" },
	{ header: "sec-ch-ua-platform", value: `"${platformName(platform)}"` },
]

/** The origins `trustworthy` accepts, as an RE2 pattern for a rule's `regexFilter`. */
const TRUSTWORTHY_URL = String.raw`^(https://|http://(localhost|127\.0\.0\.1|\[::1\])(:[0-9]+)?/)`

/** The id of the one rule the built-in extension keeps. */
const CLIENT_HINTS_RULE_ID = 1

/**
 * The `declarativeNetRequest` rule that sets the hints on secure page and frame loads (`NAVIGATIONS`). A
 * rule cannot read the request's user agent, so unlike `withClientHints` it sets the desktop hints on
 * every such load, even one under an emulated phone's user agent (`control/devices.ts`), and over hints
 * the request already has.
 */
export const clientHintsRule = (major: number, platform: NodeJS.Platform) => ({
	id: CLIENT_HINTS_RULE_ID,
	priority: 1,
	action: {
		type: "modifyHeaders",
		requestHeaders: desktopHints(major, platform).map(({ header, value }) => ({
			header,
			operation: "set",
			value,
		})),
	},
	condition: { regexFilter: TRUSTWORTHY_URL, resourceTypes: ["main_frame", "sub_frame"] },
})

/**
 * The files of the built-in extension that keeps `clientHintsRule`. Electron reads no static rulesets
 * (`declarative_net_request.rule_resources`) from an unpacked extension, so its worker sets the rule as a
 * dynamic one: Chromium keeps those with the session and applies them as the extension loads, before the
 * worker runs again to bring them up to date.
 */
export const clientHintsExtension = (
	major: number,
	platform: NodeJS.Platform,
): Readonly<Record<"manifest.json" | "worker.js", string>> => ({
	"manifest.json": JSON.stringify(
		{
			name: "Bark Client Hints",
			description: "Sends Chrome's client hints with page loads.",
			version: "1",
			manifest_version: 3,
			permissions: ["declarativeNetRequest"],
			host_permissions: ["<all_urls>"],
			background: { service_worker: "worker.js" },
		},
		null,
		"\t",
	),
	"worker.js": `chrome.declarativeNetRequest.updateDynamicRules(${JSON.stringify({
		removeRuleIds: [CLIENT_HINTS_RULE_ID],
		addRules: [clientHintsRule(major, platform)],
	})})\n`,
})
