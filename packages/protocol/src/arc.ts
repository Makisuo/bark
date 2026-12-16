/**
 * Importing from Arc: what the shell finds in Arc's sidebar (`StorableSidebar.json`) and profile and shows
 * in the import sheet, and how far the import has come. Bark's profiles are its spaces, so each chosen
 * space comes over as a profile of its own (the one of its name, the one on screen, or a new one, in its
 * name, emoji and theme) with its pinned tabs in Pinned, in their folders as in Arc, and Arc's Favorites go
 * to the profile on screen. Its cookies come over first, into each of those profiles, so the tabs open
 * signed in, and its Web Store extensions are installed again in each.
 */
import { Schema } from "effect"

/** A folder in Arc's sidebar, which a pinned tab sits in. */
export const ArcFolder = Schema.Struct({
	/** Arc's id for it, so two folders of one name stay two. */
	id: Schema.String,
	name: Schema.String,
})
export type ArcFolder = typeof ArcFolder.Type

/**
 * A tab's place in one of Arc's split views (`splitView` in Arc's file), which comes over as a Bark split:
 * the split's Arc id, shared by its panes, which follow one another in Arc's pane order, and this pane's
 * share of the width, or `null` where Arc kept none (it keeps only the first's on a split never resized).
 */
export const ArcSplitPane = Schema.Struct({
	id: Schema.String,
	share: Schema.NullOr(Schema.Finite),
})
export type ArcSplitPane = typeof ArcSplitPane.Type

/** A tab saved in Arc's sidebar: a Favorite, or a pinned tab in a space, perhaps inside a folder. */
export const ArcItem = Schema.Struct({
	/** Arc's id for it, unique across the library. */
	id: Schema.String,
	url: Schema.String,
	title: Schema.String,
	/**
	 * The title of Arc's pinned page for it (`savedTitle`), when Arc kept one: its pin's title in Bark, where
	 * `title` may be the name it was given in Arc.
	 */
	pinnedTitle: Schema.optionalKey(Schema.String),
	/**
	 * Its icon from Arc's favicon cache as a `data:image/png` URL, or `null` when Arc has none. The UI
	 * gets a `bark-icon:` URL the shell serves it at instead.
	 */
	favicon: Schema.NullOr(Schema.String),
	/** The folders it sits in, outermost first (Work, then Docs), empty at the top level. */
	folders: Schema.Array(ArcFolder),
	/** The split view it is a pane of, when it is one. */
	split: Schema.optionalKey(ArcSplitPane),
})
export type ArcItem = typeof ArcItem.Type

export const ArcSpace = Schema.Struct({
	id: Schema.String,
	/** Its name in Arc, or `Space` when it was never named. */
	title: Schema.String,
	/** The emoji or symbol the space shows in Arc's space switcher, or `null`. */
	icon: Schema.NullOr(Schema.String),
	/** Its theme's colors as `#rrggbb`, one for a flat theme and more for a gradient; may be empty. */
	colors: Schema.Array(Schema.String),
	pinned: Schema.Array(ArcItem),
	/** Its Today tabs (Arc's "unpinned" container), which come over as Today tabs with its pinned ones. */
	today: Schema.Array(ArcItem),
})
export type ArcSpace = typeof ArcSpace.Type

/** An extension Arc installed from the Chrome Web Store, which Bark can install from there too. */
export const ArcExtension = Schema.Struct({
	/** Its Web Store id. */
	id: Schema.String,
	name: Schema.String,
	/** Its icon from Arc's copy of it as a `data:` URL (a `bark-icon:` URL in the UI), or `null`. */
	icon: Schema.NullOr(Schema.String),
	/** Whether Bark already has it, so importing it again would do nothing. */
	installed: Schema.Boolean,
})
export type ArcExtension = typeof ArcExtension.Type

/** How many cookies Arc keeps that have not expired, and for how many sites. */
export const ArcCookies = Schema.Struct({ count: Schema.Int, sites: Schema.Int })
export type ArcCookies = typeof ArcCookies.Type

export const ArcLibrary = Schema.Struct({
	favorites: Schema.Array(ArcItem),
	/** In the order Arc's space switcher shows them. */
	spaces: Schema.Array(ArcSpace),
	/** Arc's cookies, or `null` when it has none Bark could read. Reading their values asks the Keychain. */
	cookies: Schema.NullOr(ArcCookies),
	extensions: Schema.Array(ArcExtension),
	/**
	 * How many of Arc's archived tabs would land if every space came over: of the newest `ARC_ARCHIVE_LIMIT`
	 * Arc has, each address once, into the room each profile's Archive has left (500 tabs a profile). The
	 * tabs themselves stay with the shell, which reads them again when they are brought, so the state stays
	 * small.
	 */
	archived: Schema.Int,
})
export type ArcLibrary = typeof ArcLibrary.Type

/**
 * The most of Arc's archived tabs an import reads, the newest first. Bark's Archive keeps 500 tabs a
 * profile, so at most that many land in each; reading more lets those of each space find their profile.
 */
export const ARC_ARCHIVE_LIMIT = 10_000

export const ArcImportStep = Schema.Literals(["Cookies", "Extensions", "Tabs", "Archive"])
export type ArcImportStep = typeof ArcImportStep.Type

/**
 * Where the import is. `Scanning` while the shell reads Arc's files; `NotFound` when Arc is not on this
 * Mac; `Failed` when its files could not be read; `Ready` to choose what to bring over; `Done` after.
 */
export const ArcImport = Schema.TaggedUnion({
	Scanning: {},
	NotFound: {},
	Failed: { reason: Schema.String },
	Ready: { library: ArcLibrary },
	/**
	 * Bringing it over, in order: cookies (macOS may be asking for the Keychain meanwhile), extensions
	 * one by one from the Web Store, then tabs, then the Archive. `finished` of `total` steps are done, one per extension.
	 */
	Importing: { step: ArcImportStep, finished: Schema.Int, total: Schema.Int },
	/**
	 * How many tabs were added to each zone and how many skipped as already in Bark, how many profiles
	 * were made for spaces, how many cookies and
	 * extensions came over, and a sentence for each part that failed (a refused Keychain, an extension
	 * the Web Store no longer has).
	 */
	Done: {
		favorites: Schema.Int,
		pinned: Schema.Int,
		today: Schema.Int,
		/** How many of Arc's archived tabs went into a profile's Archive. */
		archived: Schema.Int,
		profiles: Schema.Int,
		skipped: Schema.Int,
		cookies: Schema.Int,
		extensions: Schema.Int,
		problems: Schema.Array(Schema.String),
	},
})
export type ArcImport = typeof ArcImport.Type

/** What the user chose in the sheet: the Favorites or not, the spaces whose pinned and Today tabs to
 * bring, Arc's Archive or not, the cookies or not, and the extensions to install. */
export const ArcSelection = Schema.Struct({
	favorites: Schema.Boolean,
	spaceIds: Schema.Array(Schema.String),
	archive: Schema.Boolean,
	cookies: Schema.Boolean,
	extensionIds: Schema.Array(Schema.String),
})
export type ArcSelection = typeof ArcSelection.Type
