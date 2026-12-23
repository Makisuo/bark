/** What search engines read of the site without running its script. */
import { SOURCE_URL } from "@bark/protocol"
import { HtmlServer } from "@effect/ui/html"
import { Effect, Schema } from "effect"
import { describe, expect, it } from "vitest"
import { macDownloads } from "./downloads.ts"
import { NotFound } from "./NotFound.ts"
import { Page } from "./Page.ts"
import { Privacy } from "./Privacy.ts"
import { ASSET_NAMES } from "./release.ts"
import { releasePage } from "./Releases.ts"
import { releases, stable } from "./releases.json"

const decodeStructuredData = Schema.decodeUnknownSync(
	Schema.fromJsonString(
		Schema.Struct({ "@graph": Schema.Array(Schema.Record(Schema.String, Schema.Unknown)) }),
	),
)

const render = {
	home: () => Effect.runPromise(HtmlServer.renderToHtml(Page, {}, { static: true })),
	privacy: () => Effect.runPromise(HtmlServer.renderToHtml(Privacy, {}, { static: true })),
	releases: () => Effect.runPromise(HtmlServer.renderToHtml(releasePage(), {}, { static: true })),
	notes: () => Effect.runPromise(HtmlServer.renderToHtml(releasePage(releases[0]), {}, { static: true })),
	missing: () => Effect.runPromise(HtmlServer.renderToHtml(NotFound, {}, { static: true })),
}

describe("What search engines read", () => {
	it("names Bark as people search for it, and says it blocks ads, in the page as served", async () => {
		const { head, html } = await render.home()
		expect(head).toMatch(/<title[^>]*>Bark Browser · /)
		expect(html).toContain("Ad and tracker blocking is on from the start")
	})

	it("describes the site and the app at the latest stable release", async () => {
		const { head } = await render.home()
		const json = /<script type="application\/ld\+json"[^>]*>(.*?)<\/script>/s.exec(head)?.[1]
		const nodes = decodeStructuredData(json)["@graph"]
		expect(nodes.find((node) => node["@type"] === "WebSite")).toMatchObject({
			name: "Bark",
			alternateName: ["Bark Browser", "barkbrowser.com"],
			url: "https://barkbrowser.com/",
		})
		expect(nodes.find((node) => node["@type"] === "SoftwareApplication")).toMatchObject({
			name: "Bark",
			applicationCategory: "BrowserApplication",
			softwareVersion: stable,
			downloadUrl: macDownloads(ASSET_NAMES).primary.href,
			sameAs: SOURCE_URL,
			offers: { price: "0" },
		})
	})

	it.each([
		["home", "https://barkbrowser.com/"],
		["privacy", "https://barkbrowser.com/privacy"],
		["releases", "https://barkbrowser.com/releases"],
		["notes", `https://barkbrowser.com/releases/${releases[0]!.version}`],
	] as const)(
		"gives %s one address, a description and a sharing card, and lets it be listed",
		async (page, url) => {
			const { head } = await render[page]()
			expect(head).toContain(`<link rel="canonical" href="${url}"`)
			expect(head).toContain(`<meta property="og:url" content="${url}"`)
			expect(head).toMatch(/<meta name="description" content="[^"]{20,}"/)
			expect(head).toContain('<meta property="og:site_name" content="Bark"')
			expect(head).toContain('<meta name="twitter:card" content="summary_large_image"')
			expect(head).not.toContain("noindex")
		},
	)

	it("keeps a missing address out of the results", async () => {
		expect((await render.missing()).head).toContain('<meta name="robots" content="noindex"')
	})
})
