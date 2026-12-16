/**
 * Reads Arc's sidebar (`~/Library/Application Support/Arc/StorableSidebar.json`) into an `ArcLibrary`:
 * its Favorites (the "top apps" container) and each space's pinned tabs, each with the folders it is in,
 * and its Today tabs; and Arc's Archive (`StorableArchiveItems.json`).
 * Pure but for the favicon lookup it is handed, so it is tested without Arc or Electron.
 *
 * Arc's file is a CloudKit-shaped dump: `items` and `spaces` alternate an id string with the record, and a
 * space's `containerIDs` alternate a kind (`"pinned"`, `"unpinned"`) with that container's item id.
 */
import {
	ARC_ARCHIVE_LIMIT,
	type ArchiveReason,
	type ArcFolder,
	type ArcItem,
	type ArcLibrary,
	type ArcSelection,
	type ArcSpace,
} from "@bark/protocol"

/** What Arc's sidebar file holds; the profile adds the cookies and extensions (`arc-import.ts`). */
export type ArcSidebar = Pick<ArcLibrary, "favorites" | "spaces">
import { Option, Schema } from "effect"
import { importable } from "./archive.ts"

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

/** The schemes of the pages a pinned tab comes over at: the web, files, and extensions' own pages. */
const IMPORTED_SCHEMES = new Set(["http", "https", "file", "chrome-extension"])

/**
 * Whether a tab saved at `url` comes over: a web page, a `file:` page or an extension's page, which open
 * again in Bark as they did in Arc. Everything else stays behind: what was never a page to keep (a blank
 * or new tab page), what went with Arc (`blob:`, `filesystem:`, Arc's own `arc:` pages, which open as
 * nothing in Bark), and whatever would run as a page Bark never chose to load (`data:`, `javascript:`,
 * `view-source:`, `chrome:` and `devtools:` pages, Bark's own `bark:` ones).
 */
export const keepsImportedAddress = (url: string): boolean => {
	// As the URL parser reads it (`parsedText` in `packages/protocol/src/address.ts`): `java\nscript:` is
	// `javascript:`.
	// oxlint-disable-next-line eslint/no-control-regex -- WHATWG URL trimming strips C0 controls (U+0000..U+0020).
	const address = url.replace(/^[\u0000- ]+|[\u0000- ]+$/g, "").replace(/[\t\n\r]/g, "")
	// A scheme, `//` and something after it: `https:a.example`, which a browser would read as
	// `https://a.example/`, stays behind too, as no browser saves an address that way.
	const page = /^([a-z][a-z0-9+.-]*):\/\/[^\s]/i.exec(address)
	return page !== null && IMPORTED_SCHEMES.has(page[1]?.toLowerCase() ?? "")
}

/**
 * The shares Arc keeps of a split's panes (`itemWidthFactors`), alternating a pane's id with its share;
 * none when what it kept is not that.
 *
 * BOUNDARY: `view` is a split's `splitView` from Arc's file.
 */
const sharesOf = (view: unknown): ReadonlyMap<string, number> => {
	const shares = new Map<string, number>()
	const factors = decodeJson(view).pipe(
		Option.map((each) => each["itemWidthFactors"]),
		Option.filter(Array.isArray),
		Option.getOrElse((): ReadonlyArray<unknown> => []),
	)
	for (let at = 0; at + 1 < factors.length; at += 2) {
		const id = factors[at]
		const share = factors[at + 1]
		if (typeof id === "string" && typeof share === "number" && Number.isFinite(share) && share > 0)
			shares.set(id, share)
	}
	return shares
}

/**
 * The least share of the width an imported pane gets: Bark keeps a dragged pane at `MIN_PANE_WIDTH`
 * (240 points), about a tenth of a page on a laptop, and a pane Arc left thinner would be a sliver.
 */
const MIN_IMPORTED_SHARE = 0.1

/**
 * A split's panes' shares of the width, adding up to 1, from what Arc kept of each (`null` for none):
 * the panes Arc kept no share for split what the others leave evenly, with nothing sensible kept, even,
 * and no pane under `MIN_IMPORTED_SHARE`, the others giving it the room in proportion.
 */
export const splitSizes = (shares: ReadonlyArray<number | null>): Array<number> => {
	if (shares.length === 0) return []
	const even = shares.map(() => 1 / shares.length)
	const usable = shares.map((share) =>
		share !== null && Number.isFinite(share) && share > 0 ? share : null,
	)
	const known = usable.filter((share): share is number => share !== null)
	const missing = shares.length - known.length
	const total = known.reduce((sum, share) => sum + share, 0)
	if (known.length === 0 || (missing > 0 && total >= 1)) return even
	const rest = missing === 0 ? 0 : (1 - total) / missing
	const filled = usable.map((share) => share ?? rest)
	const sum = filled.reduce((acc, share) => acc + share, 0)
	// Shares too big to add up (1e308 twice) say nothing of the widths.
	if (!Number.isFinite(sum) || sum <= 0) return even
	const sizes = filled.map((share) => share / sum)
	if (MIN_IMPORTED_SHARE * sizes.length > 1) return even
	// Each pane under the least takes the least, and the rest share what is left in their proportions,
	// which can take another under it in turn.
	const least = new Set<number>()
	for (;;) {
		const free = 1 - MIN_IMPORTED_SHARE * least.size
		const others = sizes.reduce((acc, size, at) => (least.has(at) ? acc : acc + size), 0)
		const next = sizes.map((size, at) => (least.has(at) ? MIN_IMPORTED_SHARE : (size / others) * free))
		const under = next.findIndex((size, at) => !least.has(at) && size < MIN_IMPORTED_SHARE)
		if (under === -1) return next
		least.add(under)
	}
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
				const saved = tab.value.savedTitle
				return [
					{
						id: child.id,
						url,
						title: title === "" ? url : title,
						// Arc's `savedURL` is its pinned page, so the tab is pinned there, with that page's title.
						...(saved !== undefined && saved !== "" && { pinnedTitle: saved }),
						favicon: faviconFor(child.id),
						folders,
					},
				]
			}
			// A split view is a row of its tabs, its panes in Arc's order; a split left with one tab is that
			// tab, and one Arc kept with none is nothing.
			const splitView = child.data["splitView"] ?? null
			if (splitView !== null || (child.data["tabGroup"] ?? null) !== null) {
				const panes = tabsUnder(child.id, folders, seen)
				if (splitView === null || panes.length < 2) return panes
				const shares = sharesOf(splitView)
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
		const todayId = containerOf(space.value, "unpinned")
		const icon = decodeIcon(space.value.customInfo)
		return [
			{
				id: space.value.id,
				title: space.value.title ?? "Space",
				icon: Option.isSome(icon) ? icon.value.iconType.emoji_v2 : null,
				colors: colorsOf(space.value.customInfo),
				pinned: pinnedId === undefined ? [] : tabsUnder(pinnedId, [], new Set()),
				// Today has no folders in Bark: a tab Arc kept in one there comes over without it.
				today:
					todayId === undefined
						? []
						: tabsUnder(todayId, [], new Set()).map((item) => ({ ...item, folders: [] })),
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
 * The tabs to open for what the user chose, Favorites first and then each chosen space's pinned tabs and
 * Today tabs, in Arc's order of spaces. A URL comes once to each place it goes (twice only as two panes of one split), and
 * not at all where Bark has it:
 * `takenIn` gives the URLs already in the place Favorites (`null`) or a space (its id) go to, the same set
 * for two that go to one profile. They keep Arc's titles and icons, which the sidebar shows until each is
 * first visited. `skipped` is how many were left out for being there. A Today tab is left out too where
 * the profile has archived its address (`archivedIn`, by space): a page archived since an earlier import
 * stays in the Archive rather than coming back to Today.
 */
export const importPlan = (
	library: ArcSidebar,
	selection: ArcSelection,
	takenIn: (spaceId: string | null) => Set<string>,
	archivedIn: (spaceId: string) => ReadonlySet<string> = () => new Set(),
): {
	readonly favorites: ReadonlyArray<ArcItem>
	readonly spaces: ReadonlyArray<{
		readonly space: ArcSpace
		readonly pinned: ReadonlyArray<ArcItem>
		readonly today: ReadonlyArray<ArcItem>
	}>
	readonly skipped: number
} => {
	let skipped = 0
	// A URL in two panes of one split comes twice, as Arc shows it: the panes are one row.
	const paneOf = new Map<string, string>()
	const take = (items: ReadonlyArray<ArcItem>, taken: Set<string>, gone: ReadonlySet<string> = new Set()) =>
		items.flatMap((item) => {
			const split = item.split?.id
			if (split !== undefined && paneOf.get(item.url) === split) return [item]
			if (taken.has(item.url) || gone.has(item.url)) {
				skipped += 1
				return []
			}
			taken.add(item.url)
			if (split !== undefined) paneOf.set(item.url, split)
			return [item]
		})
	const favorites = selection.favorites ? take(library.favorites, takenIn(null)) : []
	const chosen = new Set(selection.spaceIds)
	const spaces = library.spaces
		.filter(({ id }) => chosen.has(id))
		.map((space) => ({
			space,
			pinned: take(space.pinned, takenIn(space.id)),
			today: take(space.today, takenIn(space.id), archivedIn(space.id)),
		}))
	return { favorites, spaces, skipped }
}

/** A tab in Arc's Archive (`StorableArchiveItems.json`), as an import brings it to a profile's Archive. */
export interface ArcArchived {
	/** Arc's id for it, which names its icon in `ArchiveItemsFaviconCache`. */
	readonly id: string
	readonly url: string
	readonly title: string
	/** When Arc archived it, in milliseconds since the epoch. */
	readonly archivedAt: number
	/** `Archived` when Arc archived it for going unseen, `Cleared` when the user did. */
	readonly reason: ArchiveReason
	/** The space it was archived from, or `null` when Arc did not say. */
	readonly spaceId: string | null
}

/** Arc keeps its times in seconds since 2001 began (Apple's reference date). */
const APPLE_EPOCH_MS = Date.UTC(2001, 0, 1)
/** How far past now an archived time may be, for a clock that was a little ahead. */
const ARCHIVED_SKEW_MS = 24 * 60 * 60 * 1000
/** The longest title an import keeps; past it, it is cut. */
export const MAX_IMPORTED_TITLE = 1_000
/** The longest address an import keeps; one past it is left out, as cutting it would make it another. */
export const MAX_IMPORTED_URL = 8_192

const decodeArchive = Schema.decodeUnknownOption(
	Schema.fromJsonString(Schema.Struct({ items: Schema.Array(Schema.Unknown) })),
)
const ArchiveEntry = Schema.Struct({
	sidebarItem: Schema.Struct({
		id: Schema.String,
		title: Schema.optionalKey(Schema.NullOr(Schema.String)),
		data: Schema.Struct({
			tab: Schema.Struct({
				savedURL: Schema.String,
				savedTitle: Schema.optionalKey(Schema.NullOr(Schema.String)),
			}),
		}),
	}),
	reason: Schema.optionalKey(Schema.Unknown),
	archivedAt: Schema.Finite,
	source: Schema.optionalKey(Schema.Unknown),
})
const decodeArchiveEntry = Schema.decodeUnknownOption(ArchiveEntry)
const decodeSource = Schema.decodeUnknownOption(
	Schema.Struct({ space: Schema.Struct({ _0: Schema.String }) }),
)

/**
 * Arc's archived tabs, newest first, the newest `ARC_ARCHIVE_LIMIT` of those that can come over
 * (`keepsImportedAddress`, no longer than `MAX_IMPORTED_URL`), archived between 2001 and `now` (give or
 * take a day); an entry this cannot read is passed over. Only those Arc's Clear button swept away read as
 * Cleared. `null` when the text is not Arc's Archive.
 *
 * BOUNDARY: `text` is Arc's `StorableArchiveItems.json` as read from disk.
 */
export const parseArcArchive = (text: string, now: number): ReadonlyArray<ArcArchived> | null => {
	const archive = decodeArchive(text)
	if (Option.isNone(archive)) return null
	return archive.value.items
		.flatMap((each): Array<ArcArchived> => {
			const entry = decodeArchiveEntry(each)
			if (Option.isNone(entry)) return []
			const { sidebarItem, reason, archivedAt, source } = entry.value
			const { savedURL: url, savedTitle } = sidebarItem.data.tab
			if (!keepsImportedAddress(url) || url.length > MAX_IMPORTED_URL) return []
			const title = sidebarItem.title ?? savedTitle ?? ""
			const at = APPLE_EPOCH_MS + archivedAt * 1000
			// A time before Arc, or after now, says nothing of when: it would sort as "Just now" for ever.
			if (!(at >= APPLE_EPOCH_MS && at <= now + ARCHIVED_SKEW_MS)) return []
			return [
				{
					id: sidebarItem.id,
					url,
					title: (title === "" ? url : title).slice(0, MAX_IMPORTED_TITLE),
					archivedAt: at,
					reason: reason === "clearButton" ? "Cleared" : "Archived",
					spaceId: Option.getOrNull(decodeSource(source).pipe(Option.map(({ space }) => space._0))),
				},
			]
		})
		.toSorted((a, b) => b.archivedAt - a.archivedAt)
		.slice(0, ARC_ARCHIVE_LIMIT)
}

/**
 * Where Arc's archived tabs go: each into the Archive of the profile its space goes to, when that space
 * was chosen (by its id), and one Arc did not say the space of, or of a space the sheet could not offer
 * (one Arc no longer has, or one with no tabs left, all of them archived), into the profile on screen
 * (`null`). A tab of a space left unticked stays behind with it.
 */
export const archiveHomes = (
	archived: ReadonlyArray<ArcArchived>,
	spaces: ReadonlyArray<Pick<ArcSpace, "id" | "pinned" | "today">>,
	chosen: ReadonlyArray<string>,
): ReadonlyMap<string | null, ReadonlyArray<ArcArchived>> => {
	const offered = new Set(
		spaces.filter((space) => space.pinned.length + space.today.length > 0).map(({ id }) => id),
	)
	const picked = new Set(chosen)
	const homes = new Map<string | null, Array<ArcArchived>>()
	for (const tab of archived) {
		const home = tab.spaceId !== null && offered.has(tab.spaceId) ? tab.spaceId : null
		if (home !== null && !picked.has(home)) continue
		// Pushed in place: copying a bucket per tab is quadratic over 10,000 of them.
		const bucket = homes.get(home)
		if (bucket === undefined) homes.set(home, [tab])
		else bucket.push(tab)
	}
	return homes
}

/** The newest `limit` archived tabs of different addresses, newest first: Arc's log keeps one page many times. */
export const latestArchived = (archived: ReadonlyArray<ArcArchived>, limit: number): Array<ArcArchived> => {
	const seen = new Set<string>()
	return archived
		.toSorted((a, b) => b.archivedAt - a.archivedAt)
		.filter(({ url }) => !seen.has(url) && (seen.add(url), true))
		.slice(0, limit)
}

/**
 * How many of Arc's archived tabs an import of every space it offers would file, as the sheet counts
 * them: each profile they go to (`spaceHomes`, `archiveHomes`; a new one for a space no profile is named
 * after) takes only the addresses it lacks, and only into the room its Archive has left (`importable`,
 * from `archiveOf`). Nothing comes over into the Private profile, so with it on screen none would.
 */
export const archiveLanding = <P extends { readonly name: string; readonly private: boolean }>(
	spaces: ReadonlyArray<ArcSpace>,
	archived: ReadonlyArray<ArcArchived>,
	profiles: ReadonlyArray<P>,
	current: P,
	archiveOf: (profile: P) => ReadonlyArray<{ readonly url: string }>,
): number => {
	if (current.private) return 0
	const offered = spaces.filter((space) => space.pinned.length + space.today.length > 0)
	const homes = spaceHomes(
		offered,
		profiles.filter((each) => !each.private),
		current,
	)
	const byHome = new Map<P | string, Array<ArcArchived>>()
	for (const [spaceId, entries] of archiveHomes(
		archived,
		offered,
		offered.map(({ id }) => id),
	)) {
		const home = spaceId === null ? current : (homes.get(spaceId) ?? spaceId)
		const bucket = byHome.get(home)
		if (bucket === undefined) byHome.set(home, [...entries])
		else bucket.push(...entries)
	}
	let landing = 0
	for (const [home, entries] of byHome)
		landing += importable(typeof home === "string" ? [] : archiveOf(home), entries).length
	return landing
}
