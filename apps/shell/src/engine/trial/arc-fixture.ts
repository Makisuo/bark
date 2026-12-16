/**
 * Arc for import tests: made-up `StorableSidebar.json` and `StorableArchiveItems.json` files in Arc's own
 * shape, read as Arc's are.
 */
import { ArcImport } from "@bark/protocol"
import { Effect, Layer } from "effect"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { parseArcArchive, parseArcSidebar } from "../../arc.ts"
import { Arc } from "../../arc-import.ts"

/** A Work space with pinned split views: one at the top, one stacked in a folder, and lone pages. */
export const ARC_SPLITS = join(import.meta.dirname, "../../fixtures/StorableSidebar.splits.json")

/** Work and Home spaces with Today tabs (a split among Work's), and an Archive of both and of neither. */
export const ARC_TODAY = {
	sidebar: join(import.meta.dirname, "../../fixtures/arc-today/StorableSidebar.json"),
	archive: join(import.meta.dirname, "../../fixtures/arc-today/StorableArchiveItems.json"),
}

const archiveOf = (archive: string | undefined) =>
	archive === undefined ? [] : (parseArcArchive(readFileSync(archive, "utf8"), Date.now()) ?? [])

/**
 * Arc with `sidebar` as its sidebar and `archive`, if given, as its Archive, no cookies and no extensions;
 * it never asks the Keychain.
 */
export const arcFrom = (sidebar: string, archive?: string) =>
	Layer.succeed(Arc, {
		directory: Effect.succeedNone,
		sidebarFile: Effect.succeedNone,
		readLibrary: () =>
			Effect.sync(() => {
				const library = parseArcSidebar(readFileSync(sidebar, "utf8"), () => null)
				if (library === null) throw new Error(`${sidebar} did not parse`)
				return ArcImport.cases.Ready.make({
					library: {
						...library,
						cookies: null,
						extensions: [],
						archived: archiveOf(archive).length,
					},
				})
			}),
		readArchive: Effect.sync(() => ({ tabs: archiveOf(archive), faviconFor: () => null })),
		importCookies: () => Effect.die(new Error("No cookies were offered")),
	})
