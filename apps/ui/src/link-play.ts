/**
 * Play test helpers for links: a tab whose page has loaded, and what that page says through its link
 * script (`link-page.ts` in the shell).
 */
import { type LinkKeys, NO_LINK_KEYS, type TabZone } from "@bark/protocol"
import { Channel } from "@bark/protocol/channels"
import { Effect } from "effect"
import type { Browser } from "../../shell/src/browser.ts"
import { publish, publishUntil, type withBrowserPlay } from "./test-browser-play.ts"

export type Views = Parameters<Parameters<typeof withBrowserPlay>[0]>[0]

/**
 * What a page's link script says (`link-page.ts`) with no press before it: a page's own script can say it.
 * `top`: from the page's top frame (the default), or an iframe's.
 */
export const forge =
	(views: Views, page: number) =>
	(_tag: "Hover" | "Click", url: string, keys: Partial<LinkKeys> = {}, top = true) =>
		Effect.gen(function* () {
			views.memory.emit({
				_tag: "Message",
				id: page,
				channel: Channel.link,
				payload: { _tag, url, keys: { ...NO_LINK_KEYS, ...keys }, top },
			})
			yield* publish
		})

/** A person's press on the page, with the keys they hold, which only the host says (`Pressed`). */
export const press =
	(views: Views, page: number) =>
	(keys: Partial<LinkKeys> = {}) =>
		Effect.sync(() => views.memory.emit({ _tag: "Pressed", id: page, ...NO_LINK_KEYS, ...keys }))

/**
 * What a page says through its link script (`link-page.ts`): a link under the pointer, or a click, which
 * a person's press on the page begins.
 */
export const say =
	(views: Views, page: number) =>
	(_tag: "Hover" | "Click", url: string, keys: Partial<LinkKeys> = {}) =>
		Effect.gen(function* () {
			if (_tag === "Click") yield* press(views, page)(keys)
			yield* forge(views, page)(_tag, url, keys)
		})

/**
 * Opens a tab and waits for its page to go to its address, the Private profile's too, which agents cannot
 * see: a page says nothing of its links before its document.
 */
export const loaded = (views: Views, browser: Browser["Service"], url: string, zone: TabZone = "Today") =>
	Effect.gen(function* () {
		const tab = browser.openTab(url, true, zone)
		const navigated = () =>
			views.memory.commands.findLast((cmd) => cmd.op === "navigate" && cmd.url === url)
		yield* publishUntil(url, () => navigated() !== undefined)
		yield* publish
		const navigation = navigated()
		if (navigation === undefined) return yield* Effect.die(`${url} never navigated`)
		const page = navigation.id
		return { tab, page, link: say(views, page), forged: forge(views, page), press: press(views, page) }
	})
