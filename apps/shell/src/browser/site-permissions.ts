/**
 * Site permissions as the browser has them: what each profile decided for each origin (Settings and the
 * site controls), a site's requests answered at once from that or held for the permission prompt where
 * its page is, a tab or a Little Arc (`prompts.ts`), the person's answers, and the engine's checks.
 */
import type { Page, PermissionRequest } from "@bark/engine"
import type {
	LittleArcId,
	PermissionPrompt,
	PermissionSetting,
	PromptAnswer,
	PromptId,
	SitePermission,
	TabId,
} from "@bark/protocol"
import { Effect, Match } from "effect"
import { type LittleArcWindow, live, type OpenTab, type Profile } from "../browser-model.ts"
import {
	appNameOf,
	appSchemeOf,
	type Decision,
	notificationSites,
	originOf,
	undecided,
	verdictFor,
	withAnswer,
	withSetting,
} from "../permissions.ts"
import { makePrompts } from "../prompts.ts"
import type { CommandHandlers } from "./commands.ts"

/** A Little Arc as a place a prompt asks in, kept apart from tab ids, which are numbered the same way. */
type LittlePlace = `little:${LittleArcId}`
/** Where a page that asks is, whose prompt asks it: a tab, or a Little Arc. */
type Place = TabId | LittlePlace

const littlePlace = (id: LittleArcId): LittlePlace => `little:${id}`
const isLittle = (place: Place): place is LittlePlace => place.startsWith("little:")

export interface SitePermissionsOptions {
	/** The profile on screen. */
	readonly profile: () => Profile
	readonly tabs: ReadonlyMap<TabId, OpenTab>
	readonly tabIdOf: (contents: Page) => TabId | undefined
	/** The Little Arcs open now, each of which prompts over its own page. */
	readonly littleArcs: ReadonlyMap<LittleArcId, LittleArcWindow>
	/** The tab on screen, which shows its prompt. */
	readonly shownTab: () => OpenTab | undefined
	readonly active: () => Page | undefined
	/** The profile a page belongs to. */
	readonly ownerOf: (contents: Page) => Profile
	readonly tearingDown: () => boolean
	/** Writes `owner`'s decisions. */
	readonly save: (owner: Profile, next: ReadonlyArray<Decision>) => void
	/** Shows the prompt the tab on screen waits on, or closes it (`syncPrompt` in `browser.ts`). */
	readonly syncPrompt: () => void
	/** Shows each Little Arc's prompt while it waits on one, and takes it away once it does not. */
	readonly syncLittlePrompts: () => void
	readonly publish: () => void
}

export const makeSitePermissions = (options: SitePermissionsOptions) => {
	const { tabs, littleArcs } = options
	const prompts = makePrompts<Place>()

	/** Where `contents` is: its tab, or the Little Arc it is the page of. */
	const placeOf = (contents: Page): Place | undefined => {
		const tab = options.tabIdOf(contents)
		if (tab !== undefined) return tab
		const little = [...littleArcs.values()].find((each) => each.view.page === contents)
		return little === undefined ? undefined : littlePlace(little.id)
	}

	/** The tab or Little Arc a place names, while it is still open. */
	const at = (place: Place) =>
		isLittle(place)
			? { little: [...littleArcs.values()].find((each) => littlePlace(each.id) === place) }
			: { open: tabs.get(place) }

	/** The page at a place, while it is there. */
	const pageAt = (place: Place): Page | undefined => {
		const { little, open } = at(place)
		if (little !== undefined) return little.view.page.isDestroyed() ? undefined : little.view.page
		return open === undefined ? undefined : live(open)
	}

	/** The profile whose decisions answer a place's requests: its tab's, or its Little Arc's. */
	const ownerAt = (place: Place): Profile | undefined => {
		const { little, open } = at(place)
		return little?.owner ?? open?.profile
	}

	/** Shows the prompts that are waiting where they can be answered, and takes away those that are not. */
	const syncPrompts = () => {
		options.syncPrompt()
		options.syncLittlePrompts()
	}

	/** What the page at the place was allowed once, for `verdictFor` and `undecided`. */
	const grantedOnceIn =
		(place: Place | undefined, origin: string | null) =>
		(permission: SitePermission): boolean =>
			place !== undefined && origin !== null && prompts.grantedOnce(place, origin, permission)

	/** What the place's first request still asks, for its prompt; `null` when it waits for nothing. */
	const promptAt = (place: Place, owner: Profile): PermissionPrompt | null => {
		const request = prompts.first(place)
		if (request === undefined) return null
		const { id, origin, embedder, link } = request
		const permissions = undecided(
			owner.decisions,
			origin,
			request.permissions,
			grantedOnceIn(place, origin),
		)
		return { id, origin, embedder, permissions, link }
	}

	/** What the shown tab's first request still asks, for the prompt; `null` when it waits for nothing. */
	const shown = (): PermissionPrompt | null => {
		const tab = options.shownTab()
		return tab === undefined ? null : promptAt(tab.id, options.profile())
	}

	/** What the Little Arc's first request still asks, for the prompt over its page; `null` for none. */
	const shownIn = (id: LittleArcId): PermissionPrompt | null => {
		const little = littleArcs.get(id)
		return little === undefined ? null : promptAt(littlePlace(id), little.owner)
	}

	/**
	 * Answers every waiting request that no longer needs anyone: an answer remembered for its origin, a
	 * page allowed once, or the site controls deciding it while it waited.
	 */
	const settle = () => {
		prompts.settle((request) => {
			const owner = ownerAt(request.place)
			if (owner === undefined) return false
			return Match.value(
				verdictFor(
					owner.decisions,
					request.origin,
					request.permissions,
					grantedOnceIn(request.place, request.origin),
				),
			).pipe(
				Match.when("Allow", () => true),
				Match.when("Block", () => false),
				Match.when("Ask", () => undefined),
				Match.exhaustive,
			)
		})
		syncPrompts()
	}

	const save = (next: ReadonlyArray<Decision>, owner = options.profile()) => {
		const told = JSON.stringify(notificationSites(owner.decisions))
		owner.decisions = next
		// Said before the site has its answer, which it may show a notification on at once.
		const sites = notificationSites(next)
		if (JSON.stringify(sites) !== told) owner.session.setNotificationSites?.(sites)
		// The Private profile's last only as long as it does.
		if (!owner.private) options.save(owner, next)
		// A request waiting on what was just decided has its answer.
		settle()
		options.publish()
	}

	/** Whether the place's page, or a frame still in it, is on `origin`: who asked is still there to answer. */
	const onPage = (place: Place, origin: string) => {
		const contents = pageAt(place)
		return contents !== undefined && contents.frames().some((frame) => originOf(frame.url()) === origin)
	}

	/** Refuses the place's requests from frames that have left the page (removed, or gone elsewhere). */
	const dropLeftFrames = (place: Place) => {
		prompts.settle((request) =>
			request.place === place && !onPage(place, request.origin) ? false : undefined,
		)
		syncPrompts()
	}

	/**
	 * The person answered the prompt. Allow and Block are remembered for the origin, which settles this
	 * request and any other waiting on the same; Allow Once grants this page; Dismiss refuses this request.
	 */
	const answer = (id: PromptId, given: PromptAnswer) => {
		const request = prompts.get(id)
		const owner = request === undefined ? undefined : ownerAt(request.place)
		if (request === undefined || owner === undefined) return
		const { place, origin } = request
		// A frame that left the page meanwhile is not given anything, least of all for good.
		if (!onPage(place, origin)) return dropLeftFrames(place)
		const asking = undecided(owner.decisions, origin, request.permissions, grantedOnceIn(place, origin))
		Match.value(given).pipe(
			Match.whenOr("Allow", "Block", (setting) =>
				save(withAnswer(owner.decisions, origin, asking, setting), owner),
			),
			Match.when("AllowOnce", () => prompts.grantOnce(place, origin, asking)),
			Match.when("Dismiss", () => prompts.dismiss(id)),
			Match.exhaustive,
		)
		settle()
	}

	const ask = (
		owner: Profile,
		{ page: contents, requestingUrl, mainFrame, permissions, link: external }: PermissionRequest,
		respond: (granted: boolean) => void,
	) => {
		// Check the original address before consulting any saved grant, for every engine.
		const scheme = appSchemeOf(external?.url)
		if (permissions.includes("Apps") && scheme === null) return respond(false)
		const link = scheme === null ? null : { scheme, app: appNameOf(external?.app ?? "") }
		const place = placeOf(contents)
		const origin = originOf(requestingUrl)
		const verdict = verdictFor(owner.decisions, origin, permissions, grantedOnceIn(place, origin))
		// Asked again for what this page was refused by a dismissed prompt, it is refused without asking.
		const dismissed =
			place !== undefined &&
			origin !== null &&
			undecided(owner.decisions, origin, permissions, grantedOnceIn(place, origin)).every(
				(permission) => prompts.dismissed(place, origin, permission),
			)
		const immediate = Match.value(verdict).pipe(
			Match.when("Allow", () => true),
			Match.when("Block", () => false),
			// Without a tab or Little Arc to prompt in, or an origin to remember, there is nobody to ask.
			Match.when("Ask", () =>
				place === undefined || origin === null || dismissed || options.tearingDown()
					? false
					: undefined,
			),
			Match.exhaustive,
		)
		if (immediate !== undefined || place === undefined || origin === null)
			return respond(immediate === true)
		const page = originOf(contents.url())
		const embedder = !mainFrame && page !== origin ? page : null
		prompts.add({ place, origin, embedder, permissions, link }, respond)
		syncPrompts()
	}

	/**
	 * A site, or a frame in it, asked for permissions. Blocked or allowed, it has its answer at once;
	 * otherwise it waits for the prompt where its page is: in its tab, shown when the tab is, or over a
	 * Little Arc's page. Only a tab or a Little Arc can show a prompt and only an origin can be remembered,
	 * so a page that is neither (a popup window, a `file:` page) is refused what is still Ask.
	 */
	const request = (owner: Profile, asked: PermissionRequest) =>
		Effect.callback<boolean>((resume) => {
			ask(owner, asked, (granted) => resume(Effect.succeed(granted)))
		})

	/**
	 * A check only reads a permission, and can be answered only yes or no, not "would ask": so a
	 * permission still at Ask reads as not granted until the site requests it and is allowed.
	 */
	const check = (
		owner: Profile,
		{
			page,
			requestingOrigin,
			permissions,
		}: {
			readonly page: Page | undefined
			readonly requestingOrigin: string
			readonly permissions: ReadonlyArray<SitePermission>
		},
	) => {
		const origin = originOf(requestingOrigin)
		const place = page === undefined ? undefined : placeOf(page)
		return verdictFor(owner.decisions, origin, permissions, grantedOnceIn(place, origin)) === "Allow"
	}

	/** Sets the permission for the site of `contents`, the active tab's unless said, in its profile. */
	const set = (permission: SitePermission, setting: PermissionSetting, contents = options.active()) => {
		const origin = contents === undefined ? null : originOf(contents.url())
		if (contents === undefined || origin === null) return
		const owner = options.ownerOf(contents)
		save(withSetting(owner.decisions, origin, permission, setting), owner)
	}

	/** Escape in the page while its prompt shows: dismisses the prompt; whether there was one. */
	const dismissShown = (place: Place) => {
		const first = prompts.first(place)
		if (first === undefined) return false
		answer(first.id, "Dismiss")
		return true
	}

	const commands: CommandHandlers<"SetSitePermission" | "AnswerPermissionPrompt"> = {
		SetSitePermission: ({ permission, setting }) => set(permission, setting),
		AnswerPermissionPrompt: ({ id, answer: given }) => answer(id, given),
	}

	return {
		/** Whether the tab has a request waiting on its prompt. */
		waiting: (tab: TabId) => prompts.first(tab) !== undefined,
		/** Whether the Little Arc has a request waiting on the prompt over its page. */
		waitingIn: (id: LittleArcId) => prompts.first(littlePlace(id)) !== undefined,
		/** The tab's page went (it closed, slept or navigated): its requests are refused, its grants end. */
		forget: (tab: TabId) => prompts.forget(tab),
		/** The Little Arc's page went (it closed or navigated): its requests are refused, its grants end. */
		forgetIn: (id: LittleArcId) => {
			prompts.forget(littlePlace(id))
			syncPrompts()
		},
		/**
		 * The Little Arc's page became the tab's, as it is (Open in Bark): what it waits on is asked in the
		 * tab now, and what it was allowed once or refused stays with it.
		 */
		moveToTab: (id: LittleArcId, tab: TabId) => {
			prompts.move(littlePlace(id), tab)
			syncPrompts()
		},
		shown,
		shownIn,
		save,
		settle,
		dropLeftFrames: (tab: TabId) => dropLeftFrames(tab),
		/** A frame left the Little Arc's page: what it asked is refused. */
		dropLeftFramesIn: (id: LittleArcId) => dropLeftFrames(littlePlace(id)),
		request,
		check,
		set,
		dismissShown: (tab: TabId) => dismissShown(tab),
		/** Escape in the Little Arc's page while its prompt shows; whether there was one. */
		dismissShownIn: (id: LittleArcId) => dismissShown(littlePlace(id)),
		commands,
	}
}
