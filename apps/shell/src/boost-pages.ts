/**
 * Boosts on the pages that are open (`boosts.ts`): their CSS and JS put on each frame of a boosted site,
 * changed when a boost is, and Arc's Zap, which hides what the user clicks and saves it to the site's boost.
 */
import {
	type Boost,
	type InstalledMod,
	type BoostChange,
	boostFor,
	boostHostOf,
	BoostId,
	changedBoost,
	emptyBoost,
	type TabId,
} from "@bark/protocol"
import { Effect, Option, Schema, Stream } from "effect"
import { randomUUID } from "node:crypto"
import {
	applyCssScript,
	pageChanges,
	PICK_SCRIPT,
	runJsScript,
	savedBoosts,
	withBoost,
	withoutBoost,
	withZap,
} from "./boosts.ts"
import { boostsFile, live, type OpenTab, type Profile } from "./browser-model.ts"
import { type Frame, type Page, PageEvent } from "./engine/Engine.ts"

/** What Zap's picker gives back: the zapped element's selector, or `null` when the user is done. */
const decodePicked = Schema.decodeUnknownOption(Schema.String)

/**
 * The isolated world Zap's picker runs in, apart from the page's own scripts (world 0) and from Electron's
 * preload world (999). Agents read pages in a world of their own, made over DevTools (`control/pages.ts`).
 */
const ZAP_WORLD = 1042

export interface BoostPagesOptions {
	/** Every profile's tabs. */
	readonly tabs: ReadonlyMap<TabId, OpenTab>
	/** The page on screen. */
	readonly active: () => Page | undefined
	/** The profile a page is in. */
	readonly ownerOf: (contents: Page) => Profile
	/** Writes a profile's file in the background. */
	readonly write: (file: string, text: string) => void
	readonly publish: () => void
	readonly closeOverlay: () => void
}

export const makeBoostPages = Effect.fnUntraced(function* ({
	tabs,
	active,
	ownerOf,
	write,
	publish,
	closeOverlay,
}: BoostPagesOptions) {
	const runFork = Effect.runForkWith(yield* Effect.context<never>())

	/** Runs a boost's script in a frame; a frame that went or refuses it (a PDF, an error page) is skipped. */
	const runInFrame = (frame: Frame, code: string) =>
		frame.isDestroyed() ? Effect.void : Effect.asVoid(frame.run(code))

	/** A parse failure in one extension must not prevent later scripts from running. */
	const runScript = (frame: Frame, key: string, js: string) =>
		runInFrame(frame, runJsScript(js, key)).pipe(
			Effect.catch(({ cause }) =>
				Effect.ignore(
					runInFrame(frame, `console.error(${JSON.stringify(`Bark boost: ${String(cause)}`)})`),
				),
			),
		)

	/** A script can navigate the frame. Never carry the rest of the batch to another site. */
	const applyBoost = (owner: Profile, frame: Frame, ready: boolean) =>
		Effect.suspend(() => {
			if (frame.isDestroyed()) return Effect.void
			const url = frame.url()
			const changes = pageChanges(owner.boosts, owner.mods.views(), url)
			const css = Effect.ignore(runInFrame(frame, applyCssScript(changes.css)))
			if (!ready || changes.scripts.length === 0) return css
			return Effect.andThen(
				css,
				Effect.forEach(
					changes.scripts,
					({ js, key }) =>
						frame.isDestroyed() || boostHostOf(frame.url()) !== boostHostOf(url)
							? Effect.void
							: runScript(frame, key, js),
					{ discard: true },
				),
			)
		})

	/**
	 * A frame of a boosted site has a new document: its CSS goes on now, so the page does not show
	 * without it first, and again with its JS once the document is ready, in case the page replaced the
	 * sheets meanwhile. Runs in the page's scope, so a page that goes stops waiting for its frames.
	 */
	const boostFrame = (owner: Profile, frame: Frame) =>
		Effect.all(
			[applyBoost(owner, frame, false), Effect.andThen(frame.domReady, applyBoost(owner, frame, true))],
			{ concurrency: "unbounded", discard: true },
		)

	/**
	 * Saves the profile's boosts and puts their CSS as it is now on every frame of its open pages whose
	 * boost changed. A page with a frame whose JS changed reloads when it is on screen, as JS already run
	 * cannot be taken back; the others run the new JS on their next load.
	 */
	const changeBoosts = (owner: Profile, next: ReadonlyArray<Boost>) => {
		const before = owner.boosts
		owner.boosts = next
		if (!owner.private) write(boostsFile(owner), savedBoosts.write(next))
		updatePages(owner, before, owner.mods.views())
		publish()
	}

	const updatePages = (owner: Profile, boosts: ReadonlyArray<Boost>, mods: ReadonlyArray<InstalledMod>) => {
		const shown = active()
		for (const open of tabs.values()) {
			const contents = open.profile === owner ? live(open) : undefined
			if (contents === undefined) continue
			let reload = false
			for (const frame of contents.frames()) {
				const url = frame.url()
				const was = pageChanges(boosts, mods, url)
				const is = pageChanges(owner.boosts, owner.mods.views(), url)
				if (was.css !== is.css) runFork(Effect.ignore(runInFrame(frame, applyCssScript(is.css))))
				if (
					was.scripts.length !== is.scripts.length ||
					was.scripts.some(
						({ key, js }, index) =>
							key !== is.scripts[index]?.key || js !== is.scripts[index]?.js,
					)
				)
					reload = true
			}
			if (reload && contents === shown) contents.reload()
		}
	}

	/** Replaces the boost with its id, or adds it. */
	const saveBoost = (boost: Boost, owner: Profile) => changeBoosts(owner, withBoost(owner.boosts, boost))

	/** Makes the change to the boost as the profile has it now. */
	const changeBoost = (id: BoostId, change: BoostChange, owner: Profile) => {
		const boost = owner.boosts.find((each) => each.id === id)
		if (boost !== undefined) saveBoost(changedBoost(boost, change), owner)
	}

	const deleteBoost = (id: BoostId, owner: Profile) => {
		if (owner.boosts.some((each) => each.id === id)) changeBoosts(owner, withoutBoost(owner.boosts, id))
	}

	/** The profile's boost for exactly `host`, or a new one for it that is not saved yet. */
	const boostForHost = (host: string, owner: Profile) =>
		owner.boosts.find((each) => each.host === host) ??
		emptyBoost(BoostId.make(randomUUID().slice(0, 8)), host)

	/** The boost the page's site has, or a new one for it; none for a page without a site. */
	const boostOfPage = (contents: Page) => {
		const url = contents.url()
		const host = boostHostOf(url)
		if (host === null) return undefined
		const owner = ownerOf(contents)
		return boostFor(owner.boosts, url) ?? boostForHost(host, owner)
	}

	/** Makes a boost for the active tab's site, unless the site already has one. */
	const createBoost = () => {
		const contents = active()
		if (contents === undefined) return
		const boost = boostOfPage(contents)
		if (boost !== undefined) saveBoost(boost, ownerOf(contents))
	}

	/** The pages Zap is picking on, so asking again while it picks does not start a second picker. */
	const zapping = new Set<number>()

	/**
	 * Waits until the page leaves the document the picker is on, or goes: a script whose document is
	 * gone never answers, so the pick is raced against this.
	 */
	const leaves = (contents: Page) =>
		contents.events.pipe(
			Stream.filter(
				(event) =>
					// A link to a part of the page, or a single-page app changing its URL, keeps the document.
					(PageEvent.$is("StartedNavigation")(event) && event.mainFrame && !event.sameDocument) ||
					PageEvent.$is("RendererGone")(event) ||
					PageEvent.$is("Destroyed")(event),
			),
			Stream.runHead,
			Effect.as(Option.none<string>()),
		)

	/**
	 * Arc's Zap: the site controls close, and each element the user clicks on the active tab hides and
	 * is saved to the site's boost, which is turned on to show it, one after another, until Escape or
	 * the page navigates or goes.
	 */
	const zapElements = Effect.gen(function* () {
		const contents = active()
		if (contents === undefined || boostHostOf(contents.url()) === null || zapping.has(contents.id)) return
		closeOverlay()
		contents.focus()
		zapping.add(contents.id)
		yield* Effect.gen(function* () {
			while (!contents.isDestroyed()) {
				// BOUNDARY: what the picker resolved with, a selector or `null` once the user is done.
				const pick = contents.runIsolated(ZAP_WORLD, PICK_SCRIPT).pipe(
					Effect.map(decodePicked),
					Effect.orElseSucceed(() => Option.none<string>()),
				)
				const picked = yield* Effect.raceFirst(pick, leaves(contents))
				if (Option.isNone(picked) || picked.value === "" || contents.isDestroyed()) return
				const boost = boostOfPage(contents)
				if (boost === undefined) return
				saveBoost({ ...withZap(boost, picked.value), enabled: true }, ownerOf(contents))
			}
		}).pipe(Effect.ensuring(Effect.sync(() => zapping.delete(contents.id))))
	}).pipe(Effect.withSpan("Browser.zapElements"))

	return {
		updatePages,
		boostFrame,
		saveBoost,
		changeBoost,
		deleteBoost,
		boostForHost,
		createBoost,
		zapElements,
	}
})
