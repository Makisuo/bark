import { describe, expect, it } from "vitest"
import { makeScrubText, scrubPayload } from "./scrub.ts"

const scrubText = makeScrubText({
	userData: "/Users/ada/Library/Application Support/Bark",
	app: "/Applications/Bark.app/Contents/Resources",
	home: "/Users/ada",
})

describe("scrubText", () => {
	it("names Bark's own folders, and keeps the file in them", () => {
		expect(scrubText("Could not write /Users/ada/Library/Application Support/Bark/sidebar.json")).toBe(
			"Could not write <userData>/sidebar.json",
		)
		expect(
			scrubText("at run (/Applications/Bark.app/Contents/Resources/app.asar/dist/main.js:1:2)"),
		).toBe("at run (<app>/app.asar/dist/main.js:1:2)")
	})

	it("hides the user's name and their files", () => {
		expect(scrubText("Could not trash /Users/ada/Downloads/Tax return 2026.pdf")).toBe(
			"Could not trash ~/[REDACTED:path]",
		)
		expect(scrubText("ENOENT: open '/Users/ada/Documents/diary.txt'")).toBe(
			"ENOENT: open '~/[REDACTED:path]'",
		)
		expect(scrubText("at /Users/grace/x.js and C:\\Users\\grace\\y.js")).not.toContain("grace")
	})

	it("keeps a host only when it is Bark's own, and marks the path and query it hides", () => {
		expect(scrubText("GET https://api.github.com/search/issues?q=secret failed")).toBe(
			"GET https://api.github.com/[REDACTED] failed",
		)
		expect(scrubText("GET https://api.github.com failed")).toBe("GET https://api.github.com failed")
		expect(scrubText("could not load https://bank.example/account/42?id=7")).toBe(
			"could not load https://[REDACTED]",
		)
		expect(scrubText("file:///Users/ada/notes.md and data:image/png;base64,AAAA")).toBe(
			"file://[REDACTED] and data:[REDACTED]",
		)
		expect(scrubText("https://user:pass@github.com/x")).toBe("https://github.com/[REDACTED]")
	})

	it("hides a whole file name, however it is spelled, and any user's folder", () => {
		expect(scrubText("Could not trash /Users/ada/Downloads/Smith, John - contract (final).pdf")).toBe(
			"Could not trash ~/[REDACTED:path]",
		)
		expect(scrubText("open '/Users/John Smith/Library/x'")).toBe("open '[REDACTED:path]'")
		expect(scrubText("at /Users/ada2/y")).toBe("at [REDACTED:path]")
		expect(scrubText("copy to /Volumes/Work Disk/Clients/plan.pdf")).toBe("copy to [REDACTED:path]")
		expect(scrubText("open '/private/var/folders/xy/T/a.txt'")).toBe("open '[REDACTED:path]'")
	})

	it("keeps no part of an address with brackets or quotes in it", () => {
		expect(scrubText("load https://en.wikipedia.org/wiki/Foo_(bar) failed")).toBe(
			"load https://[REDACTED] failed",
		)
	})

	it("hides IP addresses and the hosts a connection failed to reach", () => {
		expect(scrubText("getaddrinfo ENOTFOUND intranet.corp.example.com")).toBe(
			"getaddrinfo ENOTFOUND [REDACTED:host]",
		)
		expect(scrubText("connect ECONNREFUSED 10.0.0.5:8443")).toBe("connect ECONNREFUSED [REDACTED:host]")
		expect(scrubText("from 192.168.1.20 to intranet.acme.com/payroll?id=7")).toBe(
			"from [REDACTED:ip] to [REDACTED:url]",
		)
	})

	it("hides a host written on its own, without taking a file or an attribute for one", () => {
		expect(scrubText("getaddrinfo failed for intranet.acme.com")).toBe(
			"getaddrinfo failed for [REDACTED:host]",
		)
		expect(scrubText("could not reach bank.example.co.uk:8443.")).toBe("could not reach [REDACTED:host].")
		expect(scrubText("opened 'mail.corp' in a tab")).toBe("opened '[REDACTED:host]' in a tab")
		expect(scrubText("checked barkbrowser.com")).toBe("checked barkbrowser.com")
		for (const text of [
			"Could not read sidebar.json",
			"at main.js:12:4",
			"compiled foo.ts and README.md",
			"Bark.app quit",
			"Browser.startProfile",
			"service.name",
			"telemetry.sdk.name",
			"version 1.2.3",
			"electron-updater.zip",
		])
			expect(scrubText(text)).toBe(text)
	})

	it("hides an extension's id", () => {
		expect(scrubText("Could not load cjpalhdlnbpafiamejdnhcphjbkeiagm: gone")).toBe(
			"Could not load [REDACTED:extension]: gone",
		)
	})

	it("hides emails", () => {
		expect(scrubText("signed in as ada.lovelace+bark@example.co.uk")).toBe(
			"signed in as [REDACTED:email]",
		)
	})

	it("cuts very long text", () => {
		expect(scrubText("x".repeat(20_000)).length).toBeLessThan(8200)
	})
})

describe("scrubPayload", () => {
	it("scrubs every string, leaves out what describes the machine, and lists the keys it left out", () => {
		const payload = {
			resourceSpans: [
				{
					resource: {
						attributes: [
							{ key: "service.name", value: { stringValue: "bark" } },
							{ key: "host.name", value: { stringValue: "Ada's MacBook" } },
							{ key: "process.command_args", value: { arrayValue: { values: [] } } },
							{ key: "url.query", value: { stringValue: "q=my secret search" } },
							{ key: "http.request.header.cookie", value: { stringValue: "session=1" } },
						],
					},
					scopeSpans: [{ spans: [{ name: "Browser.startProfile", startTimeUnixNano: "1" }] }],
				},
			],
			message: "Could not write /Users/ada/secret.txt",
			count: 3,
		}
		expect(scrubPayload(payload, scrubText)).toEqual({
			resourceSpans: [
				{
					resource: {
						attributes: [
							{ key: "service.name", value: { stringValue: "bark" } },
							{
								key: "maple.redacted.keys",
								value: {
									arrayValue: {
										values: [
											{ stringValue: "host.name" },
											{ stringValue: "process.command_args" },
											{ stringValue: "url.query" },
											{ stringValue: "http.request.header.cookie" },
										],
									},
								},
							},
						],
					},
					scopeSpans: [{ spans: [{ name: "Browser.startProfile", startTimeUnixNano: "1" }] }],
				},
			],
			message: "Could not write ~/[REDACTED:path]",
			count: 3,
		})
	})
})
