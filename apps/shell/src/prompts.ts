/**
 * The permission requests waiting for the person to answer, and what pages were allowed once. Chromium
 * holds a request until its callback is called, so each one here keeps its callbacks and is answered
 * exactly once: by the prompt, by a decision that settles it, or refused when its page goes. Without
 * Electron, so it is tested on its own; `browser.ts` shows a tab's first request when the tab is shown.
 */
import { type AppLink, PromptId, type SitePermission, type TabId } from "@bark/protocol"

export interface PendingRequest {
	readonly id: PromptId
	readonly tab: TabId
	/** Who asks: the page, or a frame in it. */
	readonly origin: string
	/** The page's origin when a frame of another origin asks. */
	readonly embedder: string | null
	/** Everything the request asked for, decided or not. */
	readonly permissions: ReadonlyArray<SitePermission>
	/** The link to open, when it asks to open one in another app. */
	readonly link: AppLink | null
}

interface Held extends PendingRequest {
	/** Chromium's callbacks: one per request, more when the same thing was asked again meanwhile. */
	readonly respond: Array<(granted: boolean) => void>
}

const sameAsk = (a: ReadonlyArray<SitePermission>, b: ReadonlyArray<SitePermission>) =>
	a.length === b.length && a.every((permission) => b.includes(permission))

const grantKey = (origin: string, permission: SitePermission) => JSON.stringify([origin, permission])

export const makePrompts = () => {
	/** In the order they were asked, so a tab's prompts come one after another. */
	let held: Array<Held> = []
	/** Each tab's grants from Allow Once, by origin and permission. */
	const grants = new Map<TabId, Set<string>>()
	/** What each tab's page was refused by a dismissed prompt, which it is not asked again until it goes. */
	const dismissals = new Map<TabId, Set<string>>()
	let lastId = 0

	/** Takes the request out before answering it, so an answer never reaches Chromium twice. */
	const answer = (request: Held, granted: boolean) => {
		held = held.filter((each) => each !== request)
		for (const respond of request.respond) respond(granted)
	}

	return {
		/**
		 * Holds a request until it is answered. The same tab and origin asking the same again joins the
		 * request already waiting, so a page that asks twice is prompted once; a link of another kind is
		 * another request, as the prompt names the app it opens in.
		 */
		add: (request: Omit<PendingRequest, "id">, respond: (granted: boolean) => void): PendingRequest => {
			const waiting = held.find(
				(each) =>
					each.tab === request.tab &&
					each.origin === request.origin &&
					sameAsk(each.permissions, request.permissions) &&
					each.link?.scheme === request.link?.scheme,
			)
			if (waiting !== undefined) {
				waiting.respond.push(respond)
				return waiting
			}
			lastId += 1
			const added: Held = { ...request, id: PromptId.make(String(lastId)), respond: [respond] }
			held = [...held, added]
			return added
		},
		/** The tab's request to prompt for now: the first it made that is still waiting. */
		first: (tab: TabId): PendingRequest | undefined => held.find((each) => each.tab === tab),
		get: (id: PromptId): PendingRequest | undefined => held.find((each) => each.id === id),
		/** Refuses the request; one already answered is left alone. */
		refuse: (id: PromptId) => {
			const request = held.find((each) => each.id === id)
			if (request !== undefined) answer(request, false)
		},
		/**
		 * Answers every request `decide` can now: `true` grants, `false` refuses, and `undefined` leaves it
		 * waiting. Called after anything that could settle one: a remembered answer, a grant, the site controls.
		 */
		settle: (decide: (request: PendingRequest) => boolean | undefined) => {
			for (const request of held) {
				const granted = decide(request)
				if (granted !== undefined) answer(request, granted)
			}
		},
		/**
		 * Refuses the request, and the page is not asked for those permissions again: a page that asks again
		 * whenever it is refused would otherwise keep the prompt, and the window under it, from going.
		 */
		dismiss: (id: PromptId) => {
			const request = held.find((each) => each.id === id)
			if (request === undefined) return
			const dismissed = dismissals.get(request.tab) ?? new Set()
			for (const permission of request.permissions) dismissed.add(grantKey(request.origin, permission))
			dismissals.set(request.tab, dismissed)
			answer(request, false)
		},
		dismissed: (tab: TabId, origin: string, permission: SitePermission) =>
			dismissals.get(tab)?.has(grantKey(origin, permission)) ?? false,
		/** Allows the page in `tab` these permissions for `origin` until it navigates or closes. */
		grantOnce: (tab: TabId, origin: string, permissions: ReadonlyArray<SitePermission>) => {
			const granted = grants.get(tab) ?? new Set()
			for (const permission of permissions) granted.add(grantKey(origin, permission))
			grants.set(tab, granted)
		},
		grantedOnce: (tab: TabId, origin: string, permission: SitePermission) =>
			grants.get(tab)?.has(grantKey(origin, permission)) ?? false,
		/**
		 * The tab's page went (it closed, slept or navigated): its requests are refused, and its grants and
		 * dismissals end.
		 */
		forget: (tab: TabId) => {
			for (const request of held.filter((each) => each.tab === tab)) answer(request, false)
			grants.delete(tab)
			dismissals.delete(tab)
		},
	}
}
