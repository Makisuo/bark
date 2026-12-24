/**
 * The class names the native host (`apps/ui/native/rune`) reads to lay out, hit test, drag, animate and
 * virtualize parts: the contract between the shell's components that write them, the Rune projection
 * (`Host.ts`, `Styles.ts`) and Rust, in one place.
 *
 * Rust reads them from `native/rune/src/contract.rs`, which `rune/native-contract-rust.ts` writes
 * (`bun run contract:rune`) with the overlays' exit timings, and `bun run typecheck` checks is current (`scripts/contract-rune.ts --check`).
 * A class Rust checks that is not here does not compile there, one renamed here is a compile error in the
 * components that write it, and one no component writes any more fails the test.
 */
/** Every class the native host reads, by a name for TS. */
export const NativeClass = {
	address: "address",
	addressButton: "address-button",
	app: "app",
	appMenu: "app-menu",
	arcScrim: "arc-scrim",
	arcSheet: "arc-sheet",
	barkMenu: "bark-menu",
	barkMenuBackdrop: "bark-menu-backdrop",
	barkMenuLayer: "bark-menu-layer",
	barkMenuRow: "bark-menu-row",
	bucket: "bucket",
	close: "close",
	content: "content",
	copied: "copied",
	dark: "dark",
	dlCard: "dl-card",
	dlOutside: "dl-outside",
	dragGhost: "drag-ghost",
	dragGhostTile: "drag-ghost-tile",
	dragging: "dragging",
	edgeWindow: "edge-window",
	empty: "empty",
	emptyStart: "empty-start",
	favicon: "favicon",
	favoriteGap: "favorite-gap",
	favoriteSelect: "favorite-select",
	favoritesZone: "favorites-zone",
	findBar: "find-bar",
	focused: "focused",
	folderPreview: "folder-preview",
	iconPicker: "icon-picker",
	inPicks: "in-picks",
	intro: "intro",
	introLayer: "intro-layer",
	kept: "kept",
	leaving: "leaving",
	littleArc: "little-arc",
	littleArcPage: "little-arc-page",
	littleArcSaid: "little-arc-said",
	littleArcToast: "little-arc-toast",
	mediaPlayer: "media-player",
	mediaText: "media-text",
	minimize: "minimize",
	modWindow: "mod-window",
	newButton: "new-button",
	newMenu: "new-menu",
	newMenuLayer: "new-menu-layer",
	newMenuRow: "new-menu-row",
	ob: "ob",
	obBar: "ob-bar",
	obButton: "ob-button",
	obDots: "ob-dots",
	obInvitation: "ob-invitation",
	obLayer: "ob-layer",
	obLogo: "ob-logo",
	obNext: "ob-next",
	obPart: "ob-part",
	obPartUsage: "ob-part-usage",
	obPrivacy: "ob-privacy",
	obStep: "ob-step",
	obSwatch: "ob-swatch",
	obWindow: "ob-window",
	overlay: "overlay",
	pageWakingSnapshot: "page-waking-snapshot",
	peekCard: "peek-card",
	peekScrim: "peek-scrim",
	pinnedFolderBody: "pinned-folder-body",
	pinnedFolderName: "pinned-folder-name",
	primary: "primary",
	profileHeader: "profile-header",
	profileHeaderName: "profile-header-name",
	profileTrack: "profile-track",
	profileViewport: "profile-viewport",
	replace: "replace",
	settled: "settled",
	sidebar: "sidebar",
	sidebarEdge: "sidebar-edge",
	siteBackdrop: "site-backdrop",
	sitePopover: "site-popover",
	spark: "spark",
	splitDivider: "split-divider",
	splitDropCard: "split-drop-card",
	splitDropImage: "split-drop-image",
	splitDropPreview: "split-drop-preview",
	splitDropSurface: "split-drop-surface",
	splitPane: "split-pane",
	splitPanes: "split-panes",
	splitPart: "split-part",
	tab: "tab",
	tabAgent: "tab-agent",
	tabGroupHeader: "tab-group-header",
	tabScroll: "tab-scroll",
	tabSelect: "tab-select",
	tabTitle: "tab-title",
	teDial: "te-dial",
	teOutside: "te-outside",
	tePad: "te-pad",
	tePageBlank: "te-page-blank",
	tePopover: "te-popover",
	teSwatch: "te-swatch",
	topBar: "top-bar",
	unifiedBar: "unified-bar",
	windowButton: "window-button",
	windowButtons: "window-buttons",
} as const
export type NativeClass = (typeof NativeClass)[keyof typeof NativeClass]

/**
 * What a component tells the native host about one of its parts beyond its class: the projection
 * (`Host.ts`) hands each over as the attribute of the same name, so the part that owns a behaviour says so
 * rather than the projection guessing it from classes.
 */
export interface NativeAttributes {
	/** The number a row of a list draws before itself (a mod's feed of several rows). */
	readonly marker?: string
	readonly "margin-top"?: string
	/** A share of the room along its parent's axis, as flex's `grow`: a split's pane, by its size. */
	readonly grow?: string
	/** Its elevation (`Styles.ts`'s `Elevation`): each pane of a split floats on the theme by itself. */
	readonly shadow?: string
	/** A split divider that moves up and down, across a stacked split. */
	readonly splitAxis?: "y"
	/** The letter drawn in a favicon's place while its picture cannot be had. */
	readonly monogram?: string
	/** How far round its ring a progress button is, from 0 to 1. */
	readonly arc?: string
	/** A list long enough to lay out only the rows in view (`virtual_rows` in `main.rs`). */
	readonly virtual?: true
	/** It starts a drag of the part it is in, when that part is dragged (`dragSource`). */
	readonly dragHandle?: true
	/** It resizes the panes on either side of it, which its parent holds (`panes`). */
	readonly divider?: true
	/** How many Favorites the grid holds with the tab a drag carries in it, which sizes its tile. */
	readonly favorites?: string
	/**
	 * The tab a part draws, as a row, a tile or the card a drag carries: when the tab's part goes and
	 * another of the same tab comes in one change, as a tab is pinned, made a Favorite or dropped, the new
	 * one flies there from where the old one was, changing its look on the way (`matched`).
	 */
	readonly matched?: string
	/** Its parts spring to the places a change gives them, rather than landing there. */
	readonly settle?: true
	/**
	 * The sidebar width the Favorites grid counts its columns at, while the sidebar's edge is dragged:
	 * the one the drag began at. Let go, the grid takes the columns of its width once, and its tiles
	 * glide to their rows, where a drag that changed them on the way would jump them about.
	 */
	readonly columnsAt?: string
	/** A switch: its knob glides from end to end when it flips, and it arrives without a transition. */
	readonly glidingSwitch?: true
	/** A switch's knob, which has no transition of its own: the switch moves it. */
	readonly glidingKnob?: true
	/**
	 * How it opens and closes as a surface of its own (`surface` in `motion.rs`): the palette's box from
	 * below its top, a sheet about its middle, a scrim by fading.
	 */
	readonly surfaceMotion?: "palette" | "sheet" | "scrim"
	/** Its close is faded by Core Animation as one picture with what it held: a palette layer leaving. */
	readonly pictureExit?: true
}

/** A row of numbers in one attribute, space separated, as the native host reads it (`rows.rs`). */
export interface RowFormat {
	/** How many numbers it has. */
	readonly numbers: number
	/** Whether one may be left out, written `-`, or by the row ending early. */
	readonly free?: true
	/** How many words, such as a colour, may follow the numbers. */
	readonly words?: number
}

/**
 * The attributes that are rows of numbers, and each one's form. `numberRow` (`Wire.ts`) writes them, and Rust
 * reads them by the forms `contract.rs` carries (`contract::rows`), refusing a row that does not fit.
 */
export const NumberRow = {
	/** "left top right bottom": out of flow, this far from each edge of its parent, `-` for a free one. */
	pin: { numbers: 4, free: true },
	/** "right slide": the address's buttons, tucked this far from its end, and how far they glide in. */
	tucked: { numbers: 2 },
	/** "top right bottom radius": the frame that casts the page's shadow round the bar and the page. */
	card: { numbers: 4 },
	/** "top-left top-right bottom-right bottom-left": a radius for each corner. */
	radii: { numbers: 4 },
	/** "left right chevron": a select's room before its label and after it, and where its chevron is. */
	select: { numbers: 3 },
	/** "now min max": a slider's or a progress bar's value between its ends, for a reader. */
	meter: { numbers: 3 },
	/** "card peek gap": a pile of cards, each this tall, this much of each behind showing, this far apart. */
	pile: { numbers: 3 },
	/** "track thumb": a slider's track's height and its thumb's side. */
	slider: { numbers: 2 },
	/** "x y": where a placed panel opens from, in units of its own box. */
	pivot: { numbers: 2 },
	/** "left top": where a panel's arrow is. */
	arrow: { numbers: 2 },
	/** "width offset", and a colour: the ring while the keyboard is in the part (the focus colour if none). */
	focusRing: { numbers: 2, words: 1 },
	/** "outset radius width", and a colour: the metal ring round a part. */
	metal: { numbers: 3, words: 1 },
	/** "left top right bottom width height radius", and fill, border width, border colour and elevation. */
	before: { numbers: 7, free: true, words: 4 },
	after: { numbers: 7, free: true, words: 4 },
	groupBox: { numbers: 7, free: true, words: 4 },
	/** The same box, on every such part but the first in its parent (`a + a::before`). */
	between: { numbers: 7, free: true, words: 4 },
	/** "scale degrees": a child of a `hot` row, drawn so while the pointer is on the row. */
	hotPose: { numbers: 2 },
} as const satisfies Record<string, RowFormat>

/** The prefix a declared attribute (`NativeAttributes`) carries in the component's DOM. */
export const DECLARED = "data-rune-"

/** The DOM attributes that declare `attributes` to the native host, for a component's `.attrs`. */
export const nativeAttributes = (attributes: NativeAttributes) => {
	const out: Record<string, string> = {}
	for (const [name, value] of Object.entries(attributes))
		if (value !== undefined) out[DECLARED + name] = value === true ? "1" : value
	return out
}

/** A part that starts the drag of the row it is in (`NativeAttributes.dragHandle`). */
export const DRAG_HANDLE = nativeAttributes({ dragHandle: true })

/**
 * How far round the bucket's ring a download has got (`NativeAttributes.arc`), from `data-progress`, which is
 * the node's own and so not the cached style's to read.
 */
export const bucketRing = (progress: string | undefined) => String(Number(progress ?? 25) / 100)
