/** Arc for import tests: made-up `StorableSidebar.json` files in Arc's own shape, read as Arc's is. */
import { ArcImport } from "@bark/protocol"
import { Effect, Layer } from "effect"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { parseArcSidebar } from "../../shell/src/arc.ts"
import { Arc } from "../../shell/src/arc-import.ts"

/** A Work space with pinned split views: one at the top, one stacked in a folder, and lone pages. */
export const ARC_SPLITS = join(import.meta.dirname, "../../shell/src/fixtures/StorableSidebar.splits.json")

/** Arc with `fixture` as its sidebar, no cookies and no extensions; it never asks the Keychain. */
export const arcFrom = (fixture: string) =>
	Layer.succeed(Arc, {
		directory: Effect.succeedNone,
		sidebarFile: Effect.succeedNone,
		readLibrary: () =>
			Effect.sync(() => {
				const sidebar = parseArcSidebar(readFileSync(fixture, "utf8"), () => null)
				if (sidebar === null) throw new Error(`${fixture} did not parse`)
				return ArcImport.cases.Ready.make({ library: { ...sidebar, cookies: null, extensions: [] } })
			}),
		importCookies: () => Effect.die(new Error("No cookies were offered")),
	})
