/**
 * Per-site controls, privacy, media, find-in-page, and downloads: owns
 * `siteDarkMode`, `blockedCounts`, `sitePermissions`, `signIns`, `syncPrompt`, `find`, `mediaControls`,
 * `downloadBucket`, zoom/mute/clear/share/capture, and `siteOf`/`nowPlaying`.
 */
import { MAIN_WINDOW, shownIdsOf } from "@bark/browser-state"
import type { Page } from "@bark/engine"
import { Desktop } from "@bark/engine/desktop"
import {
	boostFor,
	boostHostOf,
	type Credentials,
	type NowPlaying,
	Overlay,
	type Rect,
	type ScreenshotResult,
	type SignInPrompt,
	type Site,
	type TabId,
	type ZoomDirection,
	zoomed,
} from "@bark/protocol"
import { Context, Effect, Layer, Match, Option } from "effect"
import { blockingHostOf, ContentBlocking } from "../blocking/content-blocking.ts"
import { darkSitesFile, live, sitePermissionsFile, titleOf, urlOf } from "../browser-model.ts"
import { framesMedia, nowPlayingOf, playingTabs } from "../now-playing.ts"
import { encodeDecisions, originOf, permissionsFor } from "../permissions.ts"
import { savedDarkSites } from "../saved.ts"
import { makeSignIns } from "../sign-ins.ts"
import { BrowserPrefs } from "./BrowserPrefs.ts"
import { BrowserRuntime } from "./BrowserRuntime.ts"
import type { FeatureCommands } from "./commands.ts"
import { makeDownloadBucket } from "./download-bucket.ts"
import { makeFind } from "./find.ts"
import { makeMediaControls } from "./media-controls.ts"
import { takesNoKeyboard } from "./overlay.ts"
import { PageLifecycle } from "./PageLifecycle.ts"
import { ProfileRegistry } from "./ProfileRegistry.ts"
import { makeScreenshotWriter } from "./screenshot-writer.ts"
import { SecondaryWindows } from "./SecondaryWindows.ts"
import { makeSiteDarkMode } from "./site-dark-mode.ts"
import { makeSitePermissions } from "./site-permissions.ts"
import { TabStore } from "./TabStore.ts"
import { WindowChrome } from "./WindowChrome.ts"

export class SiteControls extends Context.Service<SiteControls>()("bark/browser/SiteControls", {
	make: Effect.gen(function* () {
		const runtime = yield* BrowserRuntime
		const browserPrefs = yield* BrowserPrefs
		const chrome = yield* WindowChrome
		const profileRegistry = yield* ProfileRegistry
		const tabStore = yield* TabStore
		const pageLifecycle = yield* PageLifecycle
		const secondaryWindows = yield* SecondaryWindows
		const desktop = yield* Desktop
		const saveScreenshot = yield* makeScreenshotWriter()
		const blocking = yield* ContentBlocking

		const { engine, tabEngines, runFork, write, tearingDown, publish } = runtime
		const { prefs, changeLayout, appearance } = browserPrefs
		const { window, overlayView, iconUrl, toasts, overlays, menus } = chrome
		const { profiles, current, privateTo } = profileRegistry
		const { tabs, tabIdOf, pageOf, ownerOf, shownTab, active, drivenOrOpenedByDriven } = tabStore
		const { engineAsks } = pageLifecycle
		const { floatingVideos, peekCard, littleArcs, pagePlaying, openPages } = secondaryWindows

		const siteDarkMode = makeSiteDarkMode({
			darkenInDarkAppearance: () => prefs().darkenInDarkAppearance,
			setDarkenInDarkAppearance: (enabled) => changeLayout({ darkenInDarkAppearance: enabled }),
			darkAppearance: () => appearance() === "Dark",
			active,
			ownerOf,
			openPages,
			save: (owner, next) => write(darkSitesFile(owner), savedDarkSites.write(next)),
			publish,
		})

		const blockedCounts = new Map<TabId, number>()

		const siteBlockingOf = (contents: Page, url: string) => {
			const host = blockingHostOf(url)
			const tab = tabIdOf(contents)
			if (!blocking.isOn() || host === null || tab === undefined) return undefined
			const counted = tabEngines.countsBlocked(tabs.get(tab)?.view)
			const on = !blocking.isPaused(ownerOf(contents), url)
			return { host, on, blocked: blockedCounts.get(tab) ?? 0, counted }
		}

		const signIns = makeSignIns()

		const signInShown = (): SignInPrompt | null => {
			const shown = shownTab()
			const request = shown === undefined ? undefined : signIns.first(shown.id)
			if (request === undefined) return null
			const { id, host, realm, proxy } = request
			return { id, host, realm, proxy }
		}

		const syncPrompt = () => {
			if (tearingDown()) return
			engineAsks.prune()
			const shown = shownTab()
			const signing = shown !== undefined && signIns.first(shown.id) !== undefined
			const waiting = shown !== undefined && sitePermissions.waiting(shown.id)
			const askingEngine = !waiting && engineAsks.shown() !== null
			const over = overlays.current()
			if (signing && (over === null || takesNoKeyboard(over)))
				return overlays.open(Overlay.cases.SignIn.make({}))
			const ask = () => overlays.open(Overlay.cases.PermissionPrompt.make({}), false)
			const askEngine = () => overlays.open(Overlay.cases.EnginePrompt.make({}), false)
			Match.value(overlays.current()).pipe(
				Match.when(null, waiting ? ask : askingEngine ? askEngine : publish),
				Match.tag("SignIn", signing ? publish : overlays.close),
				Match.tag("PermissionPrompt", waiting ? publish : overlays.close),
				Match.tag("EnginePrompt", askingEngine ? publish : overlays.close),
				Match.orElse(publish),
			)
		}

		const sitePermissions = makeSitePermissions({
			profile: current,
			tabs,
			tabIdOf,
			littleArcs,
			shownTab,
			active,
			ownerOf,
			tearingDown,
			save: (owner, next) => write(sitePermissionsFile(owner), encodeDecisions(next)),
			syncPrompt,
			syncLittlePrompts: () => secondaryWindows.littleArcWindows.syncLittlePrompts(),
			publish,
		})

		const siteOf = (contents: Page): Site => {
			const url = contents.url()
			const origin = originOf(url)
			const siteBlocking = siteBlockingOf(contents, url)
			return {
				...(siteBlocking !== undefined && { blocking: siteBlocking }),
				origin,
				permissions: permissionsFor(current().decisions, origin),
				muted: contents.isMuted(),
				...siteDarkMode.of(contents),
				zoom: Math.round(contents.zoom() * 100),
				boostHost: boostHostOf(url),
				boost: boostFor(ownerOf(contents).boosts, url) ?? null,
			}
		}

		const activeSite = (): Site | null => {
			const contents = active()
			return contents === undefined ? null : siteOf(contents)
		}

		const openSiteControls = (anchor: Rect) =>
			active() === undefined
				? overlays.close()
				: overlays.toggle(Overlay.cases.SiteControls.make({ anchor }))

		const find = makeFind({
			overlay: overlays.current,
			setOverlay: overlays.replace,
			openOverlay: overlays.open,
			focusOverlay: () => overlayView.page.focus(),
			activeTab: () => current().activeTabId,
			pageOf,
			runFork,
		})

		const zoomSite = (direction: ZoomDirection, contents = active()) => {
			if (contents === undefined) return
			contents.setZoom(zoomed(Math.round(contents.zoom() * 100), direction) / 100)
			publish()
		}

		const zoomShown = (direction: ZoomDirection) => {
			const contents = active()
			if (contents === undefined) return
			const zoom = zoomed(Math.round(contents.zoom() * 100), direction)
			contents.setZoom(zoom / 100)
			publish()
			toasts.showZoom(zoom)
		}

		const setSiteMuted = (contents: Page, muted: boolean) => {
			contents.setMuted(muted)
			publish()
		}

		const toggleSiteBlocking = () => {
			const contents = active()
			const host = contents === undefined ? null : blockingHostOf(contents.url())
			if (contents === undefined || host === null) return
			runFork(
				blocking.togglePaused(ownerOf(contents), contents.url()).pipe(
					Effect.andThen(
						Effect.sync(() => {
							if (!contents.isDestroyed()) contents.reload()
							publish()
						}),
					),
				),
			)
		}

		const toggleSiteMuted = () => {
			const contents = active()
			if (contents !== undefined) setSiteMuted(contents, !contents.isMuted())
		}

		const mediaControls = makeMediaControls({
			tabs,
			looseViews: () => {
				const peek = peekCard.current()
				return [
					...[...littleArcs.values()].map((little) => little.view),
					...(peek === null ? [] : [peek.view]),
				]
			},
			pictureInPicture: engine.capabilities.pictureInPicture,
			pictureInPicturedByHand: floatingVideos.forget,
			setMuted: setSiteMuted,
			paused: (count) => toasts.show("PausedMedia", { count }),
			runFork,
			publish,
		})

		const nowPlaying = (): ReadonlyArray<NowPlaying> => {
			const playing = playingTabs(
				[...tabs.values()].flatMap((open) => {
					const contents = live(open)
					return contents === undefined
						? []
						: [
								{
									id: open.id,
									title: titleOf(open),
									url: urlOf(open),
									favicon: iconUrl(open.favicon, open.profile.session),
									audible: contents.isAudible(),
									muted: contents.isMuted(),
									heardAt: open.heardAt,
									media: open.media,
									mediaAt: open.mediaAt,
									frameMedia: framesMedia(open.frameMedia.values()),
								},
							]
				}),
				shownIdsOf(current(), MAIN_WINDOW),
			)
			const artwork = (src: string) => (/^https?:\/\//i.test(src) && src.length <= 4096 ? src : null)
			return playing.map((tab) => nowPlayingOf(tab, artwork))
		}

		const downloadBucket = yield* makeDownloadBucket({
			window,
			overlayPage: () => overlayView.page,
			currentOverlay: overlays.current,
			openOverlay: overlays.open,
			closeOverlay: overlays.close,
			popupMenu: menus.popup,
			driven: drivenOrOpenedByDriven,
			sessionOf: (id) =>
				id === undefined ? current().session : profiles.find((each) => each.id === id)?.session,
			showToast: (kind) => toasts.show(kind),
			publish,
		})
		const { downloads } = downloadBucket

		const clearSiteData = (contents: Page) =>
			Effect.suspend(() => {
				const origin = originOf(contents.url())
				if (origin === null) return Effect.void
				return ownerOf(contents)
					.session.clearData(origin)
					.pipe(
						Effect.catch((error) => Effect.logWarning("Could not clear the site's data", error)),
						Effect.andThen(
							Effect.sync(() => {
								if (!contents.isDestroyed()) contents.reload()
							}),
						),
					)
			})

		const shareSite = (x: number, y: number) => {
			const contents = active()
			if (contents === undefined) return
			overlays.close()
			desktop.share(window, contents.url(), x, y)
		}

		let captureId = 0
		const captureSite = () => {
			const panel = overlays.current()
			const page = active()
			const url = page?.url()
			const priv = privateTo(current())
			const id = ++captureId
			const report = (result: ScreenshotResult) => {
				if (id !== captureId) return
				if (!Overlay.guards.SiteControls(panel)) return toasts.show(result)
				if (overlays.current() === panel && active() === page && page?.url() === url)
					overlays.replace(
						Overlay.cases.SiteControls.make({ anchor: panel.anchor, screenshot: { id, result } }),
					)
			}
			void runFork(
				Effect.gen(function* () {
					if (!page) return report("ScreenshotFailed")
					const image = yield* page.capture.pipe(
						Effect.orElseSucceed(() => Option.none<Uint8Array>()),
					)
					if (Option.isNone(image)) return report("ScreenshotFailed")
					const png = image.value
					const { savedFile, result } = yield* saveScreenshot(png)
					if (savedFile !== undefined) downloads.addFile(savedFile, priv)
					report(result)
				}).pipe(Effect.withSpan("Browser.captureSite")),
			)
		}

		// Register SiteControls hooks into lower tiers.
		chrome.registerHooks({
			find: find.stop,
			syncPrompt,
		})

		secondaryWindows.registerHooks({
			darken: siteDarkMode.darken,
			littlePrompt: sitePermissions.shownIn,
			littlePromptsLeft: sitePermissions.forgetIn,
			littlePromptsMoved: sitePermissions.moveToTab,
			littlePromptDismissed: sitePermissions.dismissShownIn,
			littleFramesLeft: sitePermissions.dropLeftFramesIn,
		})

		tabStore.registerHooks({
			findTab: find.tab,
			syncPrompt,
		})

		pageLifecycle.registerHooks({
			darken: siteDarkMode.darken,
			dismissPermissionPrompt: sitePermissions.dismissShown,
			forgetSitePermissions: sitePermissions.forget,
			dropLeftFrames: sitePermissions.dropLeftFrames,
			forgetSignIns: signIns.forget,
			syncPrompt,
			deleteBlockedCount: (tab) => {
				blockedCounts.delete(tab)
			},
			incrementBlockedCount: (tab) => {
				blockedCounts.set(tab, (blockedCounts.get(tab) ?? 0) + 1)
			},
			findTab: find.tab,
			stopFinding: find.stop,
			foundInPage: find.found,
			seekMedia: mediaControls.seek,
		})

		profileRegistry.registerHooks({
			requestPermission: (owner, request) => sitePermissions.request(owner, request),
			checkPermission: (owner, check) => sitePermissions.check(owner, check),
			signIn: ({ page, host, realm, proxy }) =>
				Effect.callback<Option.Option<Credentials>>((resume) => {
					const tab = tabIdOf(page)
					if (tab === undefined) return resume(Effect.succeedNone)
					signIns.add({ tab, host, realm, proxy }, (username, password) =>
						resume(
							Effect.succeed(
								username === undefined || password === undefined
									? Option.none()
									: Option.some({ username, password }),
							),
						),
					)
					syncPrompt()
				}),
			download: (item, id, priv) => downloads.track(item, id, priv),
			forgetPrivate: (id) => {
				downloads.forgetPrivate(id)
				blocking.forgetPrivate(id)
			},
		})

		return {
			siteDarkMode,
			sitePermissions,
			state: () => ({
				site: activeSite(),
				prompt: sitePermissions.shown(),
				signIn: signInShown(),
				nowPlaying: nowPlaying(),
				contentBlocking: blocking.state(),
				downloads: downloads.list(),
			}),
			zoomSite,
			setSiteMuted,
			actions: {
				ToggleMute: toggleSiteMuted,
				PauseAllMedia: mediaControls.pauseAll,
				FindInPage: find.open,
				FindNext: () => find.again(true),
				FindPrevious: () => find.again(false),
				ZoomIn: () => zoomShown("In"),
				ZoomOut: () => zoomShown("Out"),
				ActualSize: () => zoomShown("Reset"),
				TakeScreenshot: captureSite,
			},
			commands: {
				...downloadBucket.commands,
				OpenSiteControls: ({ anchor }) => openSiteControls(anchor),
				FindInPage: ({ text, forward }) => find.search(text, forward),
				ShareSite: ({ x, y }) => shareSite(x, y),
				CaptureSite: captureSite,
				...sitePermissions.commands,
				AnswerEnginePrompt: ({ id, answer }) => engineAsks.answer(id, answer),
				AnswerSignIn: ({ id, credentials }) => {
					signIns.answer(id, credentials)
					syncPrompt()
				},
				ToggleSiteMuted: toggleSiteMuted,
				...siteDarkMode.commands,
				...mediaControls.commands,
				ZoomSite: ({ direction }) => zoomSite(direction),

				SetContentBlocking: ({ enabled }) => void runFork(blocking.setEnabled(enabled)),
				SetBlockingList: ({ id, enabled }) => void runFork(blocking.setList(id, enabled)),
				UpdateBlockingLists: () => void runFork(blocking.update),
				ToggleSiteBlocking: toggleSiteBlocking,
			} satisfies FeatureCommands,
			downloadBucket,
			downloads,
			clearSiteData,
		}
	}),
}) {
	static readonly layer = Layer.effect(this, this.make)
}
