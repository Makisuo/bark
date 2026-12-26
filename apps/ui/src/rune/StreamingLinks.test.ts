import { Effect } from "effect"
import { expect, it } from "vitest"
import { runeFlow, waitForPatch } from "./flow.ts"

const anchor = { x: 1120, y: 12, width: 28, height: 28 }
const SHOP = "https://www.amazon.de/"
const STOREFRONT = "https://www.amazon.de/-/en/gp/video/storefront"

// A link in Amazon's shop that leads to Prime Video, as the Rune host draws it: the shop's tab in Chromium,
// then the same tab in WebKit, which Site Controls' WebKit row says.
it("takes a tab to WebKit as a link in Amazon's shop leads to Prime Video", () =>
	runeFlow(
		({ browser, chromium, shell, capture, control }) =>
			Effect.gen(function* () {
				const tab = browser.openTab(SHOP, true, "Today")
				yield* waitForPatch(() => expect(browser.contentsOf(tab)?.url()).toBe(SHOP))
				expect(browser.state().engineTrial?.current).toBe("Chromium")
				yield* waitForPatch(() =>
					expect([...shell.nodes.values()].some((n) => n.attrs.label === "Site Controls")).toBe(
						true,
					),
				)
				browser.run({ _tag: "OpenSiteControls", anchor })
				yield* control("WebKit Off")
				capture("streaming-1-shop")
				browser.run({ _tag: "CloseOverlay" })
				yield* waitForPatch(() => expect(browser.state().overlay).toBeNull())

				const page = browser.contentsOf(tab)
				if (page === undefined) throw new Error("The shop's tab has no page")
				chromium.emit({ _tag: "Start", id: page.id })
				chromium.emit({ _tag: "Commit", id: page.id, url: STOREFRONT, entry: "Push", post: false })
				chromium.emit({ _tag: "Title", id: page.id, title: "Prime Video" })
				chromium.emit({ _tag: "Finish", id: page.id })
				yield* waitForPatch(() => expect(browser.state().engineTrial?.current).toBe("WebKit"))
				expect(browser.state().tabs.find((each) => each.id === tab)?.url).toBe(STOREFRONT)
				capture("streaming-2-prime-video")
				browser.run({ _tag: "OpenSiteControls", anchor })
				yield* control("WebKit On")
				capture("streaming-3-site-controls")
			}),
		{ engines: ["Chromium", "WebKit"] },
	))
