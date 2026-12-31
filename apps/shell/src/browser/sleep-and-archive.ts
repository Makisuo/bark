/**
 * Letting tabs go: pages frozen, resumed and put to sleep as memory and disuse say (`tab-lifecycle.ts`),
 * idle Today tabs and Little Arcs sent to the Archive (`archive.ts`), each live page asked first what it is
 * in the middle of, and the Archive's own commands: restore, forget, and how long tabs and Little Arcs wait.
 */
import type { Page } from "@bark/engine"
import type { SystemMemory } from "@bark/engine/desktop"
import { shownAnywhereOf } from "@bark/browser-state"
import {
	type ArchiveReason,
	littleArcExpired,
	type MemorySaver,
	type PageUse,
	type TabId,
	type TabZone,
} from "@bark/protocol"
import { Effect, type Fiber, Option } from "effect"
import { archivable, ArchiveStore, type ArchivingTab } from "../archive.ts"
import {
	freezeTab,
	historyOf,
	isFrozen,
	type LittleArcWindow,
	live,
	type OpenTab,
	type Profile,
	thawTab,
	titleOf,
	urlOf,
} from "../browser-model.ts"
import { originOf, permissionsFor } from "../permissions.ts"
import {
	type AwakeReason,
	awakeReasons,
	holding,
	type LifecycleTab,
	lifecyclePolicy,
	planTabLifecycle,
	REFUSAL_BACKOFF,
	refusal,
} from "../tab-lifecycle.ts"
import type { CommandHandlers } from "./commands.ts"

/** What keeps a tab from the Archive: not what only keeps its page from sleeping for now (its load). */
const keepsFromArchive = (reason: AwakeReason) => reason !== "Loading" && reason !== "Waking"

/** A page that cannot be asked (its renderer went, or its script failed) holds nothing to lose. */
const inUseOf = (contents: Page) =>
	contents.inUse.pipe(
		Effect.catchTag("ScriptFailed", () => Effect.succeed<ReadonlyArray<PageUse>>([])),
		Effect.option,
	)

export interface SleepAndArchiveOptions {
	/** The profile on screen. */
	readonly profile: () => Profile
	readonly profiles: ReadonlyArray<Profile>
	readonly tabs: ReadonlyMap<TabId, OpenTab>
	readonly littleArcs: ReadonlyMap<string, LittleArcWindow>
	readonly now: () => number
	readonly tearingDown: () => boolean
	readonly memory: () => SystemMemory | undefined
	/** How much memory each renderer process holds, by its id, where the system says. */
	readonly processMemory: () => ReadonlyMap<number, number> | undefined
	readonly memorySaver: () => MemorySaver
	readonly isShown: (id: TabId) => boolean
	readonly isDriven: (id: TabId) => boolean
	/** Whether the tab is closing, or going as Bark quits. */
	readonly closing: (id: TabId) => boolean
	/** Whether the tab's video floated as it was left (Picture in Picture). */
	readonly pictured: (id: TabId) => boolean
	/** Whether the page plays media, as it said; the Little Arcs' only way to say so. */
	readonly playing: (contents: Page) => boolean
	/** The Little Arc with the keyboard, if one has focus. */
	readonly focusedLittleArc: () => LittleArcWindow | undefined
	/** Closes the tab's page; the tab stays. */
	readonly closePage: (open: OpenTab) => void
	readonly closeAll: (ids: ReadonlyArray<TabId>, reopenable: boolean) => void
	/** Closes the Archive, if it is open. */
	readonly closeArchive: () => void
	readonly select: (id: TabId) => void
	readonly addTab: (
		owner: Profile,
		zone: TabZone,
		page: { readonly url: string; readonly title: string; readonly favicon: string | null },
	) => OpenTab
	/** The tab's place or page changed: its profile's tabs are written. */
	readonly changed: (owner: Profile) => void
	readonly runFork: <A, E>(effect: Effect.Effect<A, E>) => Fiber.Fiber<A, E>
	readonly publish: () => void
	/** Sends the UI the state now: the Archive changed, which no publish sees coming. */
	readonly publishState: Effect.Effect<void>
}

export const makeSleepAndArchive = Effect.fn("Browser.makeSleepAndArchive")(function* (
	options: SleepAndArchiveOptions,
) {
	const archiveStore = yield* ArchiveStore
	const { profiles, tabs, now, runFork, publish, publishState } = options

	/** Puts the tab to sleep: its page closes, and it keeps its place, URL, title, icon and history. */
	const sleep = (open: OpenTab) => {
		const contents = live(open)
		if (contents === undefined) return
		open.url = urlOf(open)
		open.title = titleOf(open)
		open.history = historyOf(open)
		options.changed(open.profile)
		options.closePage(open)
	}

	/**
	 * Why the tab's page stays awake, by what the browser knows of it; both automatic sleep and the Archive
	 * spare such a page. What the page itself is in the middle of is asked just before (`askToLetGo`).
	 */
	const awakeOf = (open: OpenTab, page: Page): ReadonlyArray<AwakeReason> =>
		awakeReasons({
			driven: options.isDriven(open.id),
			closing: options.closing(open.id),
			loading: page.isLoading(),
			waking: open.waking !== null,
			playing: open.media?.playing === true || page.isAudible(),
			devTools: page.isDevToolsOpen() || Option.exists(page.devTools, (client) => client.isAttached()),
			pictured: options.pictured(open.id),
			// Slack and Gmail keep notifying while they are awake.
			notifications:
				permissionsFor(open.profile.decisions, originOf(page.url())).Notifications === "Allow",
		})

	/** What still holds the tab's page awake now: its soft reasons give way to pressure and disuse (`holding`). */
	const holdsFor =
		(open: OpenTab) =>
		<R extends AwakeReason | "NoReply">(reasons: ReadonlyArray<R>) =>
			holding(
				reasons,
				lifecyclePolicy(options.memory(), options.memorySaver()).pressed,
				now() - open.lastShown,
			)

	/** The tabs whose page is being asked what it is in the middle of (`askToLetGo`). */
	const askingToLetGo = new Set<TabId>()

	/**
	 * Asks the tab's page, just before it would sleep or go to the Archive, what it is in the middle of
	 * (`Page.inUse`): typed text, its own `onbeforeunload`, a call, capture, a device or
	 * Picture in Picture. A page in the middle of any, or that does not answer in time, is kept and not asked again
	 * for a while (`REFUSAL_BACKOFF`); any other is let go (`then`), unless it came on screen, or started
	 * to be in use as the browser knows it, while it answered.
	 */
	const askToLetGo = (
		open: OpenTab,
		then: () => void,
		keeps: (reason: AwakeReason) => boolean = () => true,
	) => {
		const contents = live(open)
		if (contents === undefined || askingToLetGo.has(open.id)) return
		const holds = holdsFor(open)
		const letGo = () => {
			if (
				live(open) !== contents ||
				options.isShown(open.id) ||
				holds(awakeOf(open, contents)).some(keeps)
			)
				return
			then()
		}
		askingToLetGo.add(open.id)
		void runFork(
			inUseOf(contents).pipe(
				Effect.map((answer) => {
					if (holds(refusal(Option.getOrUndefined(answer))).length === 0) return letGo()
					// A page that went meanwhile refused nothing.
					if (live(open) === contents) open.refusedAt = now()
				}),
				Effect.ensuring(Effect.sync(() => askingToLetGo.delete(open.id))),
				Effect.withSpan("Browser.askToLetGo"),
			),
		)
	}

	/** Freezes, resumes and puts to sleep what the memory and the time since each tab was shown say. */
	const manage = () => {
		if (options.tearingDown()) return
		const current = new Set(profiles.flatMap(shownAnywhereOf))
		const pages = [...tabs.values()].flatMap((open) => {
			const page = live(open)
			return page ? [{ open, page, pid: page.processId() }] : []
		})
		// Pages of one site can share a renderer: each is given an even share of its process's memory.
		const held = options.processMemory() ?? new Map<number, number>()
		const sharing = new Map<number, number>()
		for (const { pid } of pages) if (pid !== undefined) sharing.set(pid, (sharing.get(pid) ?? 0) + 1)
		const shareOf = (pid: number | undefined) => {
			const bytes = pid === undefined ? undefined : held.get(pid)
			return bytes === undefined || pid === undefined ? undefined : bytes / (sharing.get(pid) ?? 1)
		}
		const candidates: Array<LifecycleTab> = pages.map(({ open, page, pid }) => {
			const active = current.has(open.id) || options.isDriven(open.id)
			return {
				id: open.id,
				state: active ? "Active" : isFrozen(page) ? "Frozen" : "Background",
				lastShown: open.lastShown,
				awake: active ? [] : awakeOf(open, page),
				refusedAt: open.refusedAt ?? undefined,
				canFreeze: Option.isSome(page.freezing),
				memory: shareOf(pid),
			}
		})
		const plan = planTabLifecycle(candidates, now(), options.memory(), options.memorySaver())
		for (const id of plan.resume) thawTab(tabs.get(id))
		for (const id of plan.freeze) freezeTab(tabs.get(id))
		for (const id of plan.sleep) {
			const open = tabs.get(id)
			if (open)
				askToLetGo(open, () => {
					sleep(open)
					publish()
				})
		}
	}

	/** What the Archive keeps of a tab: where it was, and the title and icon it showed. */
	const archivingOf = (open: OpenTab): ArchivingTab => ({
		url: urlOf(open),
		title: titleOf(open),
		favicon: open.favicon,
	})

	/** Puts the tabs in their profile's Archive and closes them; `reopenable` as `close` has it. */
	const archive = (
		owner: Profile,
		ids: ReadonlyArray<TabId>,
		reason: ArchiveReason,
		reopenable: boolean,
	) => {
		const leaving = ids.flatMap((id) => {
			const open = tabs.get(id)
			return open === undefined ? [] : [archivingOf(open)]
		})
		options.closeAll(ids, reopenable)
		// The Private profile has no Archive: its tabs are let go.
		if (!owner.private)
			void runFork(archiveStore.add(owner.id, leaving, reason).pipe(Effect.andThen(publishState)))
	}

	/** A Little Arc's page that is heard, or plays media (a call), which the archive leaves open. */
	const littleArcBusy = (contents: Page) => contents.isAudible() || options.playing(contents)

	/**
	 * Closes each Little Arc left alone longer than its profile allows (Settings ▸ Archive Little Arcs
	 * after), as Arc does, its page kept at the top of the Archive. The one with the keyboard stays, and so
	 * does one whose page plays sound or media (a call), or that says it is in the middle of something
	 * when asked, as a Today tab's is (`askToLetGo`): typed text, its own `onbeforeunload`, a device.
	 */
	const archiveIdleLittleArcs = (at: number) => {
		const focused = options.focusedLittleArc()
		for (const little of Array.from(options.littleArcs.values())) {
			const { littleAfter } = archiveStore.of(little.owner.id)
			const alone = { lastUsed: little.lastUsed, focused: little === focused }
			if (little.growth !== undefined || little.asking === true) continue
			if (!littleArcExpired(alone, littleAfter, at)) continue
			if (little.refusedAt !== undefined && at - little.refusedAt < REFUSAL_BACKOFF) continue
			const contents = little.view.page
			if (contents.isDestroyed() || littleArcBusy(contents)) continue
			const archiveIt = () => {
				// Gone, or back in use, while its page answered.
				if (
					options.littleArcs.get(little.id) !== little ||
					contents.isDestroyed() ||
					littleArcBusy(contents)
				)
					return
				if (
					!littleArcExpired(
						{ lastUsed: little.lastUsed, focused: little === options.focusedLittleArc() },
						littleAfter,
						now(),
					)
				)
					return
				const page = { url: contents.url(), title: contents.title(), favicon: little.favicon }
				runFork(
					archiveStore.add(little.owner.id, [page], "Archived").pipe(Effect.andThen(publishState)),
				)
				if (!little.window.isDestroyed()) little.window.close()
			}
			little.asking = true
			void runFork(
				inUseOf(contents).pipe(
					Effect.map((answer) => {
						if (refusal(Option.getOrUndefined(answer)).length === 0) return archiveIt()
						little.refusedAt = now()
					}),
					Effect.ensuring(Effect.sync(() => (little.asking = false))),
					Effect.withSpan("Browser.askLittleArcToLetGo"),
				),
			)
		}
	}

	/** The Archive keeps its own deadline, including time a Today tab spent asleep. */
	const archiveIdle = () => {
		if (options.tearingDown()) return
		const at = now()
		const shown = new Set(profiles.flatMap(shownAnywhereOf))
		for (const owner of profiles) {
			const { after } = archiveStore.of(owner.id)
			if (after === "Never") continue
			const idle = owner.order.flatMap(({ id, zone }) => {
				const open = tabs.get(id)
				if (open === undefined) return []
				const contents = live(open)
				const refused = open.refusedAt !== null && at - open.refusedAt < REFUSAL_BACKOFF
				// What only keeps a page from sleeping for now (its load) does not keep its tab from the Archive.
				const busy =
					refused ||
					(contents !== undefined && holdsFor(open)(awakeOf(open, contents)).some(keepsFromArchive))
				const current = shown.has(id)
				return archivable({ zone, current, busy, lastShown: open.lastShown }, after, at) ? [id] : []
			})
			// The user did not close them, so ⇧⌘T leaves them be. A live page is asked first, as sleep asks.
			for (const id of idle) {
				const open = tabs.get(id)
				if (open === undefined) continue
				// Still an archivable Today tab of this profile once its page answered: it may have been
				// pinned or the profile's auto-archive setting changed meanwhile.
				const stillIdle = () =>
					owner.order.some((place) => place.id === id && place.zone === "Today") &&
					archivable(
						{ zone: "Today", current: false, busy: false, lastShown: open.lastShown },
						archiveStore.of(owner.id).after,
						now(),
					)
				if (live(open) === undefined) archive(owner, [id], "Archived", false)
				else
					askToLetGo(
						open,
						() => {
							if (stillIdle()) archive(owner, [id], "Archived", false)
						},
						keepsFromArchive,
					)
			}
		}
		archiveIdleLittleArcs(at)
	}

	const commands: CommandHandlers<
		| "RemoveTab"
		| "RestoreArchivedTab"
		| "ForgetArchivedTab"
		| "SetArchiveAfter"
		| "SetLittleArcArchiveAfter"
	> = {
		// The ✕ on a Pinned row: the tab goes to the Archive, out of Pinned, as Arc's Archive this tab.
		RemoveTab: ({ id }) => {
			const open = tabs.get(id)
			if (open !== undefined) archive(open.profile, [id], "Archived", true)
		},
		// Opens the archived tab again as a Today tab of the active profile, and takes it out of the Archive.
		RestoreArchivedTab: ({ id }) => {
			const owner = options.profile()
			options.closeArchive()
			// Taken out of the Archive only when it can be opened: the window may be closing.
			if (options.tearingDown()) return
			void runFork(
				archiveStore.take(owner.id, id).pipe(
					Effect.map(
						Option.match({
							onNone: publish,
							onSome: ({ url, title, favicon }) => {
								if (options.tearingDown() || !profiles.includes(owner)) return
								options.select(options.addTab(owner, "Today", { url, title, favicon }).id)
							},
						}),
					),
				),
			)
		},
		ForgetArchivedTab: ({ id }) =>
			void runFork(archiveStore.forget(options.profile().id, id).pipe(Effect.andThen(publishState))),
		SetArchiveAfter: ({ after }) =>
			void runFork(
				archiveStore.setAfter(options.profile().id, after).pipe(Effect.andThen(publishState)),
			),
		SetLittleArcArchiveAfter: ({ after }) =>
			void runFork(
				archiveStore.setLittleAfter(options.profile().id, after).pipe(Effect.andThen(publishState)),
			),
	}

	return { manage, archive, archiveIdle, commands }
})
