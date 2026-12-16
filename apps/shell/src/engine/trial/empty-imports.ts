import { Effect, Layer } from "effect"
import { ArcImport, ChromiumImport } from "@bark/protocol"
import { Arc } from "../../arc-import.ts"
import { Chromium } from "../../chromium-import.ts"
import { ElectronSignIns } from "../../electron-sign-ins.ts"
import { SMOKE_SAFE_STORAGE } from "./electron-fixture.ts"

/**
 * Smoke runs never scan browser profiles on the host machine, nor read its keychain: the Electron Bark's
 * sign-ins are the run's own (`electron-fixture.ts`), with their password.
 */
export const emptyImports = {
	arc: Layer.succeed(Arc, {
		directory: Effect.succeedNone,
		sidebarFile: Effect.succeedNone,
		readLibrary: () => Effect.succeed(ArcImport.cases.NotFound.make({})),
		readArchive: Effect.succeed({ tabs: [], faviconFor: () => null }),
		importCookies: () => Effect.succeed(0),
	}),
	chromium: Layer.succeed(Chromium, {
		scan: Effect.succeed(ChromiumImport.cases.Ready.make({ profiles: [] })),
		readBookmarks: () => Effect.succeed([]),
		readHistory: () => Effect.succeed([]),
		readSiteSearches: () => Effect.succeed([]),
	}),
	electronSignIns: ElectronSignIns.answering(
		Effect.succeed({ _tag: "Read", password: SMOKE_SAFE_STORAGE }),
	),
}
