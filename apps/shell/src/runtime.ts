import * as NodeServices from "@effect/platform-node/NodeServices"
import { Arc } from "./arc-import.ts"
import { Chromium } from "./chromium-import.ts"
import { ArchiveStore } from "./archive.ts"
import { IncomingLinks } from "./links.ts"
import { Updater } from "./updater.ts"
import { Browser, StartUrl } from "./browser.ts"
import { CommandLineTool } from "./cli-install.ts"
import { Feedback } from "./feedback.ts"
import { GitHub } from "./github.ts"
import { Haptics } from "./haptics.ts"
import { Storage } from "./storage.ts"
import { Telemetry, TelemetryExport } from "./telemetry.ts"
import { Layer } from "effect"

/** The same application graph runs in the packaged app and the engine tests. */
export const BrowserRuntime = Browser.layer.pipe(
	Layer.provide(ArchiveStore.layer),
	Layer.provideMerge(
		Layer.mergeAll(
			Arc.layer,
			Chromium.layer,
			CommandLineTool.layer,
			Feedback.layer,
			GitHub.layer,
			Haptics.layer,
		),
	),
	Layer.provide(TelemetryExport),
	Layer.provideMerge(Telemetry.layer),
	Layer.provideMerge(Storage.layer),
	Layer.provideMerge(NodeServices.layer),
)

/** A host under test supplies only Engine, WindowHost, UiHost and Desktop. */
export const developmentBrowser = (url = "about:blank") =>
	BrowserRuntime.pipe(
		Layer.provide(
			Layer.mergeAll(
				Layer.succeed(StartUrl, url),
				Updater.development,
				IncomingLinks.layer({ take: () => {} }),
			),
		),
	)
