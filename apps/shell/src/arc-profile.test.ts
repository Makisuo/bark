import { createCipheriv, createHash } from "node:crypto"
import { describe, expect, it } from "vitest"
import {
	arcExtensions,
	cookieDetails,
	cookieKey,
	type CookieRow,
	decryptCookie,
	siteOf,
} from "./arc-profile.ts"

const key = cookieKey("hunter2")

/** Encrypts `value` the way Chromium on macOS does, with the domain hash a version 24 database adds. */
const encrypt = (value: string, domainHash: boolean) => {
	const cipher = createCipheriv("aes-128-cbc", key, Buffer.alloc(16, " "))
	const plain = Buffer.concat([
		domainHash ? createHash("sha256").update("example.com").digest() : Buffer.alloc(0),
		Buffer.from(value),
	])
	return Buffer.concat([Buffer.from("v10"), cipher.update(plain), cipher.final()])
}

describe("decryptCookie", () => {
	it("drops the domain hash a version 24 database puts before the value", () => {
		expect(decryptCookie(encrypt("session=abc", true), key, 24)).toBe("session=abc")
	})

	it("reads an older database's values as they are", () => {
		expect(decryptCookie(encrypt("session=abc", false), key, 23)).toBe("session=abc")
	})

	it.each([
		["another password's key", encrypt("x", true), cookieKey("wrong")],
		["a value without the v10 prefix", Buffer.from("plain"), key],
	])("gives no value for %s", (_name, bytes, withKey) => {
		expect(decryptCookie(bytes, withKey, 24)).toBeNull()
	})
})

const NOW = 1_800_000_000
const CHROMIUM_EPOCH_OFFSET = 11_644_473_600
const row = (overrides: Partial<CookieRow>): CookieRow => ({
	host_key: ".example.com",
	name: "sid",
	value: "",
	encrypted_value: new Uint8Array(),
	path: "/",
	expires: NOW + 3600 + CHROMIUM_EPOCH_OFFSET,
	is_secure: 1,
	is_httponly: 1,
	has_expires: 1,
	samesite: 1,
	...overrides,
})

describe("cookieDetails", () => {
	it("keeps a domain cookie's domain and expiry", () => {
		expect(cookieDetails(row({}), "v", NOW)).toEqual({
			url: "https://example.com/",
			name: "sid",
			value: "v",
			domain: ".example.com",
			path: "/",
			secure: true,
			httpOnly: true,
			expirationDate: NOW + 3600,
			sameSite: "lax",
		})
	})

	it("leaves a host cookie host-only and a session cookie without an expiry", () => {
		const details = cookieDetails(
			row({ host_key: "app.example.com", has_expires: 0, is_secure: 0, samesite: -1 }),
			"v",
			NOW,
		)
		expect(details).toEqual({
			url: "http://app.example.com/",
			name: "sid",
			value: "v",
			path: "/",
			secure: false,
			httpOnly: true,
			sameSite: "unspecified",
		})
	})

	it("drops a cookie that has expired", () => {
		expect(cookieDetails(row({ expires: NOW - 1 + CHROMIUM_EPOCH_OFFSET }), "v", NOW)).toBeNull()
	})
})

describe("siteOf", () => {
	it("counts a domain's subdomains as one site", () => {
		expect([".mail.example.com", "example.com", "www.example.com"].map(siteOf)).toEqual([
			"example.com",
			"example.com",
			"example.com",
		])
	})
})

describe("arcExtensions", () => {
	const preferences = JSON.stringify({
		extensions: {
			settings: {
				store: {
					location: 1,
					from_webstore: true,
					path: "store/1.0_0",
					manifest: {
						name: "__MSG_appName__",
						default_locale: "en",
						icons: { "16": "s.png", "128": "/l.png" },
					},
				},
				owned: { location: 1, from_webstore: true, manifest: { name: "Owned" } },
				unpacked: { location: 4, manifest: { name: "Dev" } },
				builtin: { location: 5, from_webstore: false, manifest: { name: "PDF" } },
			},
		},
	})
	const files = new Map([
		[
			"store/1.0_0/_locales/en/messages.json",
			Buffer.from(JSON.stringify({ appname: { message: "Store" } })),
		],
		["store/1.0_0/l.png", Buffer.from("png")],
	])

	it("lists only the Web Store extensions, named in their locale, with their largest icon", () => {
		expect(arcExtensions(preferences, (path) => files.get(path) ?? null, new Set(["owned"]))).toEqual([
			{
				id: "store",
				name: "Store",
				icon: `data:image/png;base64,${Buffer.from("png").toString("base64")}`,
				installed: false,
			},
			{ id: "owned", name: "Owned", icon: null, installed: true },
		])
	})

	it("finds none in preferences it cannot read", () => {
		expect(arcExtensions("{", () => null, new Set())).toEqual([])
	})
})
