import * as NodeServices from "@effect/platform-node/NodeServices"
import { Arc } from "./arc-import.ts"
import { Chromium } from "./chromium-import.ts"
import { ElectronSignIns } from "./electron-sign-ins.ts"
import { ArchiveStore } from "./archive.ts"
import { IncomingLinks, type LinkInbox } from "./links.ts"
import { Updater } from "./updater.ts"
import { Browser, StartUrl } from "./browser.ts"
import { BlockingLists, ContentBlocking } from "./blocking/content-blocking.ts"
import { CommandLineTool } from "./cli-install.ts"
import { Feedback } from "./feedback.ts"
import { GitHub } from "./github.ts"
import { SearchSuggest } from "./search-suggest.ts"
import { Haptics } from "./haptics.ts"
import { OutsideHttp } from "./outside-http.ts"
import { Storage } from "./storage.ts"
import { Telemetry, TelemetryExport } from "./telemetry.ts"
import type { Desktop } from "@bark/engine/desktop"
import { type FileSystem, Layer } from "effect"
import type { HttpClient } from "effect/http"
import type { ChildProcessSpawner } from "effect/process"

/** The same application graph runs in Bark Rune and the engine tests. */
const browserRuntime = ({
	storage = Storage.layer,
	feedback = Feedback.layer,
	arc = Arc.layer,
	chromium = Chromium.layer,
	electronSignIns = ElectronSignIns.layer,
	commandLineTool = CommandLineTool.layer,
	gitHub = GitHub.layer,
	haptics = Haptics.layer,
	searchSuggest = SearchSuggest.layer,
	blockingLists = BlockingLists.layer,
} = {}) =>
	Browser.layer.pipe(
		Layer.provide(ArchiveStore.layer),
		Layer.provideMerge(
			Layer.mergeAll(
				arc,
				chromium.pipe(Layer.provide(arc)),
				electronSignIns,
				commandLineTool,
				feedback,
				gitHub,
				haptics,
				searchSuggest,
				ContentBlocking.layer.pipe(Layer.provide(blockingLists)),
			),
		),
		Layer.provide(TelemetryExport),
		Layer.provideMerge(Telemetry.layer),
		Layer.provideMerge(storage),
		Layer.provideMerge(NodeServices.layer),
	)

/** What an updater may use beside the Desktop: the files, processes and HTTP this runtime gives it. */
type UpdaterNeeds =
	| Desktop
	| FileSystem.FileSystem
	| ChildProcessSpawner.ChildProcessSpawner
	| HttpClient.HttpClient

/**
 * A host under test supplies only Engine, WindowHost, UiHost and Desktop. Bark Rune supplies its updater
 * (`MacUpdater`), which needs the Desktop too, and the file system, processes and HTTP, which are given
 * here; a test's never updates.
 */
export const developmentBrowser = (
	url = "about:blank",
	services?: Parameters<typeof browserRuntime>[0],
	links: LinkInbox = { take: () => () => {} },
	updater: Layer.Layer<Updater, never, UpdaterNeeds> = Updater.development,
) =>
	browserRuntime(services).pipe(
		Layer.provide(
			Layer.mergeAll(
				Layer.succeed(StartUrl, url),
				updater.pipe(Layer.provide(Layer.mergeAll(NodeServices.layer, OutsideHttp))),
				IncomingLinks.layer(links),
			),
		),
	)
