/**
 * Reads Arc's sidebar (`~/Library/Application Support/Arc/StorableSidebar.json`) into an `ArcLibrary`:
 * its Favorites (the "top apps" container) and each space's pinned tabs, each with the folders it is in.
 * Pure but for the favicon lookup it is handed, so it is tested without Arc or Electron.
 *
 * Arc's file is a CloudKit-shaped dump: `items` and `spaces` alternate an id string with the record, and a
 * space's `containerIDs` alternate a kind (`"pinned"`, `"unpinned"`) with that container's item id.
 */
import type { ArcFolder, ArcItem, ArcLibrary, ArcSelection, ArcSpace } from "@bark/protocol"

/** What Arc's sidebar file holds; the profile adds the cookies and extensions (`arc-import.ts`). */
export type ArcSidebar = Pick<ArcLibrary, "favorites" | "spaces">
import { Option, Schema } from "effect"

const Json = Schema.Record(Schema.String, Schema.Unknown)
const decodeJson = Schema.decodeUnknownOption(Json)

const Record = Schema.Struct({
	id: Schema.String,
	title: Schema.optionalKey(Schema.NullOr(Schema.String)),
	childrenIds: Schema.Array(Schema.String),
	data: Json,
})
type Record = typeof Record.Type
const decodeRecord = Schema.decodeUnknownOption(Record)

const decodeTab = Schema.decodeUnknownOption(
	Schema.Struct({
		savedURL: Schema.optionalKey(Schema.String),
		savedTitle: Schema.optionalKey(Schema.String),
	}),
)

const decodeList = Schema.decodeUnknownOption(
	Schema.Struct({ automaticLiveFolderData: Schema.optionalKey(Schema.Unknown) }),
)

const decodeSplitView = Schema.decodeUnknownOption(
	Schema.Struct({ itemWidthFactors: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.Unknown))) }),
)

const Space = Schema.Struct({
	id: Schema.String,
	title: Schema.optionalKey(Schema.NullOr(Schema.String)),
	containerIDs: Schema.Array(Schema.Unknown),
	customInfo: Schema.optionalKey(Json),
})
type Space = typeof Space.Type
const decodeSpace = Schema.decodeUnknownOption(Space)

const decodeIcon = Schema.decodeUnknownOption(
	Schema.Struct({ iconType: Schema.Struct({ emoji_v2: Schema.String }) }),
)

const Color = Schema.Struct({ red: Schema.Finite, green: Schema.Finite, blue: Schema.Finite })
const decodeColor = Schema.decodeUnknownOption(Color)

const decodeSidebar = Schema.decodeUnknownOption(
	Schema.fromJsonString(
		Schema.Struct({ sidebar: Schema.Struct({ containers: Schema.Array(Schema.Unknown) }) }),
	),
)
const Container = Schema.Struct({
	spaces: Schema.Array(Schema.Unknown),
	items: Schema.Array(Schema.Unknown),
	topAppsContainerIDs: Schema.optionalKey(Schema.Array(Schema.Unknown)),
})
type Container = typeof Container.Type
const decodeContainer = Schema.decodeUnknownOption(Container)
const sizeOf = (container: Container) => container.items.length + container.spaces.length

const strings = (values: ReadonlyArray<unknown>): ReadonlyArray<string> =>
	values.filter((value): value is string => typeof value === "string")

/** The item id after `kind` in a space's alternating `containerIDs`. */
const containerOf = (space: Space, kind: string): string | undefined => {
	const at = space.containerIDs.indexOf(kind)
	const id = at === -1 ? undefined : space.containerIDs[at + 1]
	return typeof id === "string" ? id : undefined
}

const hexOf = ({ red, green, blue }: typeof Color.Type) =>
	`#${[red, green, blue]
		.map((channel) =>
			Math.round(Math.min(1, Math.max(0, channel)) * 255)
				.toString(16)
				.padStart(2, "0"),
		)
		.join("")}`

/**
 * The colors of a space's theme: the first gradient's `baseColors` in its background, else the first
 * color there, else the theme's mid tone. Arc nests these several ways depending on the theme's kind.
 *
 * BOUNDARY: `info` is a space's `customInfo` from Arc's file.
 */
const colorsOf = (info: unknown): ReadonlyArray<string> => {
	const gradients: Array<ReadonlyArray<string>> = []
	const singles: Array<string> = []
	const walk = (node: unknown): void => {
		if (Array.isArray(node)) return node.forEach(walk)
		const object = decodeJson(node)
		if (Option.isNone(object)) return
		const color = decodeColor(object.value)
		if (Option.isSome(color)) return void singles.push(hexOf(color.value))
		const base = object.value["baseColors"]
		if (Array.isArray(base))
			gradients.push(base.flatMap((each) => Option.toArray(decodeColor(each)).map(hexOf)))
		for (const value of Object.values(object.value)) walk(value)
	}
	const theme = decodeJson(info).pipe(Option.flatMap((value) => decodeJson(value["windowTheme"])))
	if (Option.isSome(theme)) walk(theme.value["background"])
	const gradient = gradients.find((colors) => colors.length > 0)
	if (gradient !== undefined) return gradient
	if (singles[0] !== undefined) return [singles[0]]
	const midTone = decodeJson(info).pipe(
		Option.flatMap((value) => decodeJson(value["primaryColorPalette"])),
		Option.flatMap((palette) => decodeColor(palette["midTone"])),
	)
	return Option.toArray(midTone).map(hexOf)
}

/**
 * Whether a tab saved at `url` comes over: any address it can be opened at again, web or not (a `file:`
 * page, an extension's page). Left out is what was never a page to keep (nothing, a blank or new tab
 * page), what went with the browser that made it (`blob:`, and Arc's own `arc:` pages, which open as
 * nothing in Bark), a bookmarklet (`javascript:`, which would run in whatever page it opened over), and
 * Bark's own `bark:` addresses, which an import, being another app's data, may not open.
 */
export const keepsImportedAddress = (url: string): boolean => {
	// As the URL parser reads it (`parsedText` in `packages/protocol/src/address.ts`): `java\nscript:` is
	// `javascript:`.
	// oxlint-disable-next-line eslint/no-control-regex -- WHATWG URL trimming strips C0 controls (U+0000..U+0020).
	const trimmed = url.replace(/^[\u0000- ]+|[\u0000- ]+$/g, "").replace(/[\t\n\r]/g, "")
	const address = trimmed.toLowerCase()
	if (address === "" || /^about:(blank|newtab|home)([?#]|$)/.test(address)) return false
	if (/^(blob|arc|javascript|bark(-[a-z0-9+.-]+)?):/.test(address)) return false
	const page = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)/.exec(address)
	if (page === null || page[1] === "http" || page[1] === "https") return true
	// A browser's own new tab page: chrome://newtab/, chrome://new-tab-page/, opera://startpage.
	return !["newtab", "new-tab-page", "startpage", "startpageshared"].includes(page[2] ?? "")
}

/** The shares Arc keeps of a split's panes (`itemWidthFactors`), alternating a pane's id with its share. */
const sharesOf = (factors: ReadonlyArray<unknown>): ReadonlyMap<string, number> => {
	const shares = new Map<string, number>()
	for (let at = 0; at + 1 < factors.length; at += 2) {
		const id = factors[at]
		const share = factors[at + 1]
		if (typeof id === "string" && typeof share === "number" && Number.isFinite(share) && share > 0)
			shares.set(id, share)
	}
	return shares
}

/**
 * A split's panes' shares of the width, adding up to 1, from what Arc kept of each (`null` for none):
 * the panes Arc kept no share for split what the others leave evenly; with nothing sensible kept, even.
 */
export const splitSizes = (shares: ReadonlyArray<number | null>): Array<number> => {
	const usable = shares.map((share) =>
		share !== null && Number.isFinite(share) && share > 0 ? share : null,
	)
	const known = usable.filter((share): share is number => share !== null)
	const missing = shares.length - known.length
	const total = known.reduce((sum, share) => sum + share, 0)
	if (shares.length === 0) return []
	if (known.length === 0 || (missing > 0 && total >= 1) || (missing === 0 && total <= 0))
		return shares.map(() => 1 / shares.length)
	const rest = missing === 0 ? 0 : (1 - total) / missing
	const filled = usable.map((share) => share ?? rest)
	const sum = filled.reduce((acc, share) => acc + share, 0)
	return filled.map((share) => share / sum)
}

/**
 * The library in Arc's sidebar file, or `null` when the text is not one. `faviconFor` gives an item's
 * cached icon by Arc's id for it.
 *
 * BOUNDARY: `text` is Arc's file as read from disk.
 */
export const parseArcSidebar = (
	text: string,
	faviconFor: (id: string) => string | null,
): ArcSidebar | null => {
	const sidebar = decodeSidebar(text)
	if (Option.isNone(sidebar)) return null
	// On a Mac the first container is a `global` one and the second holds the library. Arc for Windows can
	// write another that decodes too, empty, so the library is the one with the most in it.
	const container = sidebar.value.sidebar.containers
		.flatMap((each) => Option.toArray(decodeContainer(each)))
		.reduce<Container | null>(
			(best, each) => (best === null || sizeOf(each) > sizeOf(best) ? each : best),
			null,
		)
	if (container === null) return null
	const { items, spaces, topAppsContainerIDs = [] } = container

	const records = new Map<string, Record>()
	for (const each of items) {
		const record = decodeRecord(each)
		if (Option.isSome(record)) records.set(record.value.id, record.value)
	}

	/** The tabs under `id`, depth first in Arc's order, with the folders they sit in. */
	const tabsUnder = (id: string, folders: ReadonlyArray<ArcFolder>, seen: Set<string>): Array<ArcItem> => {
		const record = records.get(id)
		if (record === undefined || seen.has(id)) return []
		seen.add(id)
		return record.childrenIds.flatMap((childId): Array<ArcItem> => {
			const child = records.get(childId)
			if (child === undefined) return []
			const tab = decodeTab(child.data["tab"])
			if (Option.isSome(tab)) {
				const url = tab.value.savedURL ?? ""
				if (!keepsImportedAddress(url)) return []
				const title = child.title ?? tab.value.savedTitle ?? ""
				return [
					{
						id: child.id,
						url,
						title: title === "" ? url : title,
						favicon: faviconFor(child.id),
						folders,
					},
				]
			}
			// A split view is a row of its tabs, its panes in Arc's order; a split left with one tab is that
			// tab, and one Arc kept with none is nothing.
			const splitView = decodeSplitView(child.data["splitView"])
			if (Option.isSome(splitView) || (child.data["tabGroup"] ?? null) !== null) {
				const panes = tabsUnder(child.id, folders, seen)
				if (Option.isNone(splitView) || panes.length < 2) return panes
				const shares = sharesOf(splitView.value.itemWidthFactors ?? [])
				return panes.map((pane) => ({
					...pane,
					split: { id: child.id, share: shares.get(pane.id) ?? null },
				}))
			}
			const list = decodeList(child.data["list"])
			// A live folder (GitHub pull requests, issues) is filled by Arc from a feed, not saved by the user.
			if (Option.isSome(list) && list.value.automaticLiveFolderData === undefined) {
				const name = child.title ?? "Folder"
				return tabsUnder(child.id, [...folders, { id: child.id, name }], seen)
			}
			return []
		})
	}

	const favorites = strings(topAppsContainerIDs).flatMap((id) => tabsUnder(id, [], new Set()))

	const library: Array<ArcSpace> = spaces.flatMap((each) => {
		const space = decodeSpace(each)
		if (Option.isNone(space)) return []
		const pinnedId = containerOf(space.value, "pinned")
		const icon = decodeIcon(space.value.customInfo)
		return [
			{
				id: space.value.id,
				title: space.value.title ?? "Space",
				icon: Option.isSome(icon) ? icon.value.iconType.emoji_v2 : null,
				colors: colorsOf(space.value.customInfo),
				pinned: pinnedId === undefined ? [] : tabsUnder(pinnedId, [], new Set()),
			},
		]
	})

	return { favorites: dedupe(favorites), spaces: library }
}

const dedupe = (items: ReadonlyArray<ArcItem>): ReadonlyArray<ArcItem> => {
	const seen = new Set<string>()
	return items.filter(({ url }) => !seen.has(url) && (seen.add(url), true))
}

/**
 * Where each chosen space goes in Bark, whose profiles are Arc's spaces: into the profile of the same name
 * (so importing again fills the same ones), else the first such space into the profile on screen
 * (`current`) when no space took it by name, and each other into a new profile (`null`) made after it.
 */
export const spaceHomes = <P extends { readonly name: string }>(
	spaces: ReadonlyArray<ArcSpace>,
	profiles: ReadonlyArray<P>,
	current: P,
): ReadonlyMap<string, P | null> => {
	const byName = (space: ArcSpace) =>
		profiles.find((profile) => profile.name.trim().toLowerCase() === space.title.trim().toLowerCase())
	let currentFree = !spaces.some((space) => byName(space) === current)
	return new Map(
		spaces.map((space) => {
			const named = byName(space)
			if (named !== undefined) return [space.id, named]
			if (currentFree) {
				currentFree = false
				return [space.id, current]
			}
			return [space.id, null]
		}),
	)
}

/**
 * The tabs to open for what the user chose, Favorites first and then each chosen space's pinned tabs, in
 * Arc's order of spaces. A URL comes once to each place it goes, and not at all where Bark has it:
 * `takenIn` gives the URLs already in the place Favorites (`null`) or a space (its id) go to, the same set
 * for two that go to one profile. They keep Arc's titles and icons, which the sidebar shows until each is
 * first visited. `skipped` is how many were left out for being there.
 */
export const importPlan = (
	library: ArcSidebar,
	selection: ArcSelection,
	takenIn: (spaceId: string | null) => Set<string>,
): {
	readonly favorites: ReadonlyArray<ArcItem>
	readonly spaces: ReadonlyArray<{ readonly space: ArcSpace; readonly pinned: ReadonlyArray<ArcItem> }>
	readonly skipped: number
} => {
	let skipped = 0
	const take = (items: ReadonlyArray<ArcItem>, taken: Set<string>) =>
		items.flatMap((item) => {
			if (taken.has(item.url)) {
				skipped += 1
				return []
			}
			taken.add(item.url)
			return [item]
		})
	const favorites = selection.favorites ? take(library.favorites, takenIn(null)) : []
	const chosen = new Set(selection.spaceIds)
	const spaces = library.spaces
		.filter(({ id }) => chosen.has(id))
		.map((space) => ({ space, pinned: take(space.pinned, takenIn(space.id)) }))
	return { favorites, spaces, skipped }
}
