import { Channel } from "@bark/protocol/channels"
import { Effect } from "effect"
import { expect, it } from "vitest"
import { runeFlow, waitForPatch } from "./flow.ts"

const anchor = { x: 1120, y: 12, width: 28, height: 28 }

// The whole handoff as the Rune host draws it: the film's page in Chromium, its Widevine failing and the
// tab asking whether to open it in WebKit, the page in WebKit once answered Always, and Site Controls'
// WebKit row taking the site back. Each picture waits for what it shows to be drawn.
it("asks to open a site whose Widevine fails in WebKit, and takes it back from Site Controls", () =>
	runeFlow(
		({ browser, chromium, shell, capture, click, control }) =>
			Effect.gen(function* () {
				const tab = browser.openTab("https://films.example/watch/1", true, "Today")
				yield* waitForPatch(() => expect(browser.contentsOf(tab)).toBeDefined())
				expect(browser.state().engineTrial?.current).toBe("Chromium")
				// Each picture once the shell has drawn the tab's address bar.
				const drawn = waitForPatch(() =>
					expect([...shell.nodes.values()].some((n) => n.attrs.label === "Site Controls")).toBe(
						true,
					),
				)
				yield* drawn
				capture("widevine-1-chromium")
				const page = browser.contentsOf(tab)
				if (page === undefined) throw new Error("The film's tab has no page")
				chromium.emit({
					_tag: "Message",
					id: page.id,
					channel: Channel.widevine,
					payload: { reason: "Refused", origin: "https://films.example" },
				})
				yield* waitForPatch(() => expect(browser.state().overlay?._tag).toBe("EnginePrompt"))
				expect(browser.state().engineTrial?.current).toBe("Chromium")
				yield* control("Always for films.example")
				// Its buttons answer once the card has been up long enough to be read.
				yield* Effect.sleep("600 millis")
				capture("widevine-2-asked")
				yield* click("Always for films.example")
				yield* waitForPatch(() => {
					expect(browser.state().engineTrial?.current).toBe("WebKit")
					expect(browser.state().overlay).toBeNull()
				})
				yield* drawn
				capture("widevine-3-webkit")
				browser.run({ _tag: "OpenSiteControls", anchor })
				yield* waitForPatch(() => expect(browser.state().overlay?._tag).toBe("SiteControls"))
				yield* control("WebKit On")
				capture("widevine-4-site-controls-on")
				yield* click("WebKit On")
				yield* waitForPatch(() => expect(browser.state().engineTrial?.current).toBe("Chromium"))
				yield* control("WebKit Off")
				capture("widevine-5-site-controls-off")
			}),
		{ engines: ["Chromium", "WebKit"] },
	))
