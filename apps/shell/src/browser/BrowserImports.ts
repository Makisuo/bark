/** Import previews, display icons and the profile-scoped runs behind both import sheets. */
import { ArcImport, ChromiumImport, type ArcItem, type ArcLibrary } from "@bark/protocol"
import { Context, Effect, Layer, Predicate } from "effect"
import { Arc } from "../arc-import.ts"
import { archiveLanding } from "../arc.ts"
import { ArchiveStore } from "../archive.ts"
import { Chromium } from "../chromium-import.ts"
import { makeImportSheet } from "../imports.ts"
import { BrowserHistory } from "./BrowserHistory.ts"
import { BrowserPrefs } from "./BrowserPrefs.ts"
import { BrowserRuntime } from "./BrowserRuntime.ts"
import type { CommandHandlers } from "./commands.ts"
import { makeImportRuns } from "./import-runs.ts"
import { ProfileRegistry } from "./ProfileRegistry.ts"
import { TabStore } from "./TabStore.ts"
import { WindowChrome } from "./WindowChrome.ts"

export class BrowserImports extends Context.Service<BrowserImports>()("bark/browser/BrowserImports", {
	make: Effect.gen(function* () {
		const { engine, tearingDown, publish } = yield* BrowserRuntime
		const { prefs, changeLayout } = yield* BrowserPrefs
		const chrome = yield* WindowChrome
		const { iconUrl, overlays } = chrome
		const { profiles, current, saveProfiles, themeStore, startProfile, lifecycle } =
			yield* ProfileRegistry
		const { tabs, views, addSleepingTab } = yield* TabStore
		const { changeHistory } = yield* BrowserHistory
		const arc = yield* Arc
		const chromium = yield* Chromium
		const archiveStore = yield* ArchiveStore
		const arcImport = yield* makeImportSheet<ArcImport>({
			tag: "ArcImport",
			scanning: ArcImport.cases.Scanning.make({}),
			scan: Effect.gen(function* () {
				const cur = current()
				const found = yield* arc.readLibrary(
					new Set(cur.session.extensions.list().map(({ id }) => id)),
				)
				if (!Predicate.isTagged(found, "Ready")) return found
				const { library } = found
				return ArcImport.cases.Ready.make({
					library: {
						...library,
						extensions: engine.capabilities.extensions ? library.extensions : [],
						archived: cur.private
							? 0
							: archiveLanding(
									library.spaces,
									(yield* arc.readArchive).tabs,
									profiles,
									cur,
									(each) => archiveStore.of(each.id).tabs,
								),
					},
				})
			}),
			overlay: overlays.current,
			overlayExiting: overlays.exiting,
			publish,
		})

		const chromiumImport = yield* makeImportSheet<ChromiumImport>({
			tag: "ChromiumImport",
			scanning: ChromiumImport.cases.Scanning.make({}),
			scan: chromium.scan,
			overlay: overlays.current,
			overlayExiting: overlays.exiting,
			publish,
		})

		const shownLibrary = (library: ArcLibrary): ArcLibrary => {
			const cur = current()
			const item = (each: ArcItem): ArcItem => ({
				...each,
				favicon: iconUrl(each.favicon, cur.session),
			})
			return {
				...library,
				favorites: library.favorites.map(item),
				spaces: library.spaces.map((space) => ({
					...space,
					pinned: space.pinned.map(item),
					today: space.today.map(item),
				})),
				extensions: library.extensions.map((each) => ({
					...each,
					icon: iconUrl(each.icon, cur.session),
				})),
			}
		}

		const shownArcImport = (progress: ArcImport | null) =>
			Predicate.isTagged(progress, "Ready")
				? ArcImport.cases.Ready.make({ library: shownLibrary(progress.library) })
				: progress

		const shownChromiumImport = (progress: ChromiumImport | null) =>
			Predicate.isTagged(progress, "Ready")
				? ChromiumImport.cases.Ready.make({
						profiles: progress.profiles.map((each) => ({
							...each,
							icon: iconUrl(each.icon, current().session),
						})),
					})
				: progress

		const importRuns = yield* makeImportRuns({
			current,
			profiles,
			tabs,
			arcImport,
			chromiumImport,
			tearingDown,
			openOverlay: overlays.open,
			addSleepingTab,
			changeHistory,
			prefs,
			changeLayout,
			showTabs: views.showTabs,
			arcThemesIn: themeStore.arcThemesIn,
			addThemes: themeStore.add,
			startProfile: (meta) =>
				Effect.suspend(() => startProfile(meta())).pipe(lifecycle.starts.withPermit),
			saveProfiles,
			publish,
		})

		chrome.registerHooks({
			exited: () => {
				arcImport.forget()
				chromiumImport.forget()
			},
		})
		const commands = {
			OpenArcImport: importRuns.openArcImport,
			ImportFromArc: ({ selection }) => importRuns.importFromArc(selection),
			OpenChromiumImport: importRuns.openChromiumImport,
			ImportFromChromium: ({ selection }) => importRuns.importFromChromium(selection),
		} satisfies CommandHandlers<
			"OpenArcImport" | "ImportFromArc" | "OpenChromiumImport" | "ImportFromChromium"
		>
		const { openArcImport, openChromiumImport, playIntro } = importRuns
		return {
			state: () => ({
				arcImport: shownArcImport(arcImport.progress()),
				chromiumImport: shownChromiumImport(chromiumImport.progress()),
			}),
			rescan: () => {
				arcImport.rescan()
				chromiumImport.rescan()
			},
			openArcImport,
			openChromiumImport,
			playIntro,
			commands,
		}
	}),
}) {
	static readonly layer = Layer.effect(this, this.make)
}
