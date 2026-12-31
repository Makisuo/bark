/** A tab and what sits around it in the sidebar: profiles, groups, splits and extensions. */
import { Schema } from "effect"
import { ProfileIcon, ProfileId } from "./profile.ts"
import { FolderId } from "./folders.ts"
import { ThemeColor, ThemeId } from "./theme.ts"
import { SplitId, SplitOrientation } from "./split.ts"
import { TabId } from "./tab-id.ts"

/**
 * Where a tab sits in the sidebar, as in Arc: `Favorite`s are the icon grid at the top, `Pinned` tabs
 * stay above the divider, and `Today` holds everything else, newest first, until it is cleared.
 */
export const TabZone = Schema.Literals(["Favorite", "Pinned", "Today"])
export type TabZone = typeof TabZone.Type

/**
 * Why a tab shows Bark's own page in its place: its page could not load (Chromium's net error, such as
 * -105 for a name that does not resolve), or its renderer went. The UI draws it, with a way to reload.
 */
export const PageProblem = Schema.TaggedUnion({
	LoadFailed: { code: Schema.Int, description: Schema.String },
	Crashed: {},
})
export type PageProblem = typeof PageProblem.Type

/**
 * The page a Favorite or Pinned tab is pinned to, as Arc keeps it: its address, and the title and icon it
 * had there, which the sidebar shows while the tab is away from it. Closing the tab (Close and Keep
 * Pinned) takes it back there; "Back to Pinned URL" goes there in place.
 */
export const PinnedPage = Schema.Struct({
	url: Schema.String,
	title: Schema.String,
	/** Its icon's URL, as `Tab.favicon` is; `null` when it had none. */
	favicon: Schema.NullOr(Schema.String),
})
export type PinnedPage = typeof PinnedPage.Type

/** Nothing a person can see: white space, control characters, those drawn as nothing and the blank Braille. */
const BLANK = /^[\s\p{Cc}\p{Default_Ignorable_Code_Point}\u2800]*$/u

/**
 * A page's title as Bark keeps it: "" for one a person sees nothing of (`<title>&nbsp;</title>`), which names
 * the page no more than none does, so its address names it.
 */
export const titleFrom = (title: string) => (BLANK.test(title) ? "" : title)

export const Tab = Schema.Struct({
	/** What a Favorite's place in the shared grid is saved under. */
	favoriteKey: Schema.optionalKey(Schema.String),
	/**
	 * The `favoriteKey` of another profile's Favorite, on the page this profile opened it in. The grid draws
	 * the original's tile for it, not one of its own.
	 */
	sharedFrom: Schema.optionalKey(Schema.String),
	id: TabId,
	url: Schema.String,
	title: Schema.String,
	zone: TabZone,
	/** The Pinned folder it is in, or `null` at the top of Pinned and outside it (`folders.ts`). */
	folder: Schema.NullOr(FolderId),
	/** Its icon's URL: the site's own, or a `bark-icon:` URL the shell serves an inline icon at. */
	favicon: Schema.NullOr(Schema.String),
	/**
	 * A Favorite's icon's main colour, which its tile's ring is drawn in; `null` for other tabs, and until
	 * the shell has read the icon.
	 */
	tint: Schema.NullOr(ThemeColor),
	/**
	 * The colour along its page's top edge, which the top bar over the page is drawn in so the two read as
	 * one; `null` until the shell has looked, and for a page whose edge is no one colour.
	 */
	color: Schema.NullOr(ThemeColor),
	loading: Schema.Boolean,
	canGoBack: Schema.Boolean,
	canGoForward: Schema.Boolean,
	/** Whether its page is making sound now, muted or not: the sidebar shows a speaker on its row. */
	audible: Schema.Boolean,
	muted: Schema.Boolean,
	/** What went wrong with its page, which the UI shows in the page's place; `null` while all is well. */
	problem: Schema.NullOr(PageProblem),
	/**
	 * Whether its page is loading again (woken from sleep, or after a relaunch) and has not drawn yet: the
	 * UI shows `snapshot` in its place meanwhile, or the theme for a tab with none.
	 */
	waking: Schema.Boolean,
	/**
	 * Whether it has no page now: closed in Favorites or Pinned (which takes it back to its pinned page),
	 * put to sleep while idle, or not opened since launch.
	 */
	asleep: Schema.Boolean,
	/** While waking or being dragged into a new split, a `bark-snapshot:` URL of what it last looked like, or `null` for none. */
	snapshot: Schema.NullOr(Schema.String),
	/**
	 * Whether its page's host sent a certificate that is not trusted and the user chose Visit Anyway, which
	 * holds for that host until Bark quits: the address bar and the site controls say it is not secure.
	 */
	certificateError: Schema.Boolean,
	/**
	 * The name the user gave it (Rename Tab…), which the sidebar shows in place of its page's title; `null`
	 * for none. Only a Favorite or Pinned tab has one: moved to Today, it goes back to its page's title.
	 */
	name: Schema.NullOr(Schema.String),
	/** The page a Favorite or Pinned tab is pinned to; `null` for a Today tab. */
	pin: Schema.NullOr(PinnedPage),
	/**
	 * Whether it has left its pinned page: its row then shows its icon, a slash and the page it is on, and
	 * its icon takes it back. Always `false` for a Today tab.
	 */
	away: Schema.Boolean,
	/**
	 * When it was last on screen (or opened, until it is), in ms since the epoch: the palette lists the tabs
	 * seen most lately first and lifts them in its results. 0 for a Favorite or Pinned tab not seen since
	 * launch; absent where the shell does not say.
	 */
	lastShown: Schema.optionalKey(Schema.Finite),
})
export type Tab = typeof Tab.Type

/** The longest name a tab can be given; a longer one is cut there. */
export const TAB_NAME_MAX = 120

/**
 * What the player at the sidebar's foot shows, as in Arc: the media of a tab other than the one on
 * screen that is playing, or was until it was paused (`media.ts`).
 */
export const NowPlaying = Schema.Struct({
	tabId: TabId,
	/** The Media Session's title, or the tab's title when the page sets none. */
	title: Schema.String,
	/** The Media Session's artist, or `""`. */
	artist: Schema.String,
	/** The page's host, as the player names the site. */
	site: Schema.String,
	/** The Media Session's artwork, or `null` when the page gives none the player can show. */
	artwork: Schema.NullOr(Schema.String),
	/** The tab's icon, shown small where there is no artwork to fill the tile, or `null`. */
	favicon: Schema.NullOr(Schema.String),
	playing: Schema.Boolean,
	muted: Schema.Boolean,
	canPrevious: Schema.Boolean,
	canNext: Schema.Boolean,
	/** Where it was, in seconds, at `positionAt`: from then on it moves at `rate` while it plays. */
	position: Schema.Finite,
	/** When the page last said where it was, in milliseconds since the epoch. */
	positionAt: Schema.Finite,
	/** How long its media is, in seconds, or `null` when it has no end to seek to (a live stream). */
	duration: Schema.NullOr(Schema.Finite),
	rate: Schema.Finite,
	/** Whether it is a video, which the player can float in Picture in Picture. */
	video: Schema.Boolean,
})
export type NowPlaying = typeof NowPlaying.Type

export const Extension = Schema.Struct({
	runtimes: Schema.optionalKey(
		Schema.Array(
			Schema.Struct({
				engine: Schema.String,
				status: Schema.Literals(["Available", "Unavailable", "Loading", "Failed"]),
			}),
		),
	),
	id: Schema.String,
	name: Schema.String,
	version: Schema.String,
	/** Show its button in the address bar when the active engine can run it. */
	pinned: Schema.Boolean,
	/** What its button shows over the tab on screen (`action.setBadgeText`), when it shows anything. */
	badge: Schema.optionalKey(Schema.Struct({ text: Schema.String, color: Schema.String })),
	/** Its button's picture, as a `data:` URL, when its manifest names a PNG of one. */
	icon: Schema.optionalKey(Schema.String),
	/**
	 * What it drew its button as over the tab on screen (`action.setIcon`, `action.setTitle`), in place of
	 * `icon` and `name`; only its toolbar button shows it.
	 */
	face: Schema.optionalKey(
		Schema.Struct({ icon: Schema.optionalKey(Schema.String), title: Schema.optionalKey(Schema.String) }),
	),
	/** The keys its manifest asks for its button (`_execute_action`), as `⇧⌘X`; `extensionShortcuts` says who has them. */
	shortcut: Schema.optionalKey(Schema.String),
})
export type Extension = typeof Extension.Type

/**
 * An extension being installed from Settings, by its Chrome Web Store id: while it downloads and the
 * person is asked to add it, and what went wrong if it could not be. Once it is in, it is one of
 * `BrowserState.extensions` and this is `null`; cancelled, it is `null` too.
 */
export const ExtensionInstall = Schema.TaggedUnion({
	Installing: { id: Schema.String },
	Failed: { id: Schema.String, message: Schema.String },
})
export type ExtensionInstall = typeof ExtensionInstall.Type

/** A Chrome Web Store id: 32 letters from a to p. */
const EXTENSION_ID = /(?:^|[/=])([a-p]{32})(?:$|[/?#&])/

/**
 * The Chrome Web Store id in what was pasted: the id itself, or the address of its page in the store
 * (`https://chromewebstore.google.com/detail/name/<id>`). `null` when there is none.
 */
export const extensionIdOf = (input: string): string | null =>
	EXTENSION_ID.exec(input.trim().toLowerCase())?.[1] ?? null

/** A profile as the sidebar draws it: its pane of tabs, swiped to, and its dot in the bottom bar. */
export const Profile = Schema.Struct({
	id: ProfileId,
	name: Schema.String,
	/** The theme the window shows while it is the active profile, one of `BrowserState.themes`. */
	themeId: ThemeId,
	icon: ProfileIcon,
	/**
	 * Its tabs in the sidebar's order: Favorites, then Pinned, then Today, for the profiles beside the
	 * active one, which a swipe brings into view. Distant profiles supply only shared Favorites. The active
	 * profile supplies its tabs through `BrowserState.tabs` instead.
	 */
	tabs: Schema.Array(Tab),
	/** The tab it shows when it is the active profile again. */
	activeTabId: Schema.NullOr(TabId),
	/**
	 * Whether it is the Private profile (⇧⌘N): in the Private theme, keeping nothing on disk, and gone with
	 * everything it held when it is closed or Bark quits.
	 */
	private: Schema.Boolean,
	/**
	 * Whether its Pinned section is collapsed under its name, as a click on a space's name does in Arc:
	 * only its open Pinned tab still shows, and a tab dropped on the name is pinned.
	 */
	pinnedCollapsed: Schema.Boolean,
})
export type Profile = typeof Profile.Type
export const GroupId = Schema.String.pipe(Schema.brand("GroupId"))
export type GroupId = typeof GroupId.Type

export const GroupColor = Schema.Literals([
	"Gray",
	"Blue",
	"Purple",
	"Pink",
	"Red",
	"Orange",
	"Yellow",
	"Green",
	"Cyan",
])
export type GroupColor = typeof GroupColor.Type

/**
 * Today tabs kept together under a name and a colour, as an agent groups the tabs of one task. The
 * sidebar draws its tabs as one block, collapsed to its header when `collapsed`.
 */
export const TabGroup = Schema.Struct({
	id: GroupId,
	name: Schema.String,
	color: GroupColor,
	collapsed: Schema.Boolean,
	/** Its tabs, in the sidebar's order. */
	tabs: Schema.Array(TabId),
})
export type TabGroup = typeof TabGroup.Type

/**
 * Tabs shown together in Split View (`split.ts`), side by side left to right or stacked top to bottom as
 * `orientation` says, with each one's share of the length the panes have between them (the page's less
 * the gaps), adding up to 1. Its tabs are one profile's, in one zone (Pinned or Today, never Favorites),
 * next to each other in the sidebar, which draws them as one row where the first of them is.
 */
export const Split = Schema.Struct({
	id: SplitId,
	tabs: Schema.Array(TabId),
	sizes: Schema.Array(Schema.Finite),
	orientation: SplitOrientation,
})
export type Split = typeof Split.Type

/** The split the tab is in, if it is in one. */
export const splitOf = (splits: ReadonlyArray<Split>, tab: TabId | null): Split | undefined =>
	tab === null ? undefined : splits.find((split) => split.tabs.includes(tab))

/**
 * Agents driving the browser through its control socket (`@bark/control`): whether the socket is open,
 * how many are connected, and the tabs they have acted on, which the sidebar marks.
 */
export const AgentState = Schema.Struct({
	enabled: Schema.Boolean,
	clients: Schema.Int,
	driving: Schema.Array(TabId),
})
export type AgentState = typeof AgentState.Type
