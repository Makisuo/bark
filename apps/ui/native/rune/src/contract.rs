// Generated from apps/ui/src/rune/native-contract-rust.ts by `bun run contract:rune`. Do not edit:
// `bun run typecheck` fails while this differs from what it writes.
#![allow(dead_code)]

/// The class names the host reads (`NativeClass`).
pub mod cls {
    pub const ADDRESS: &str = "address";
    pub const ADDRESS_BUTTON: &str = "address-button";
    pub const ADDRESS_PALETTE: &str = "address-palette";
    pub const APP: &str = "app";
    pub const APP_MENU: &str = "app-menu";
    pub const ARC_SCRIM: &str = "arc-scrim";
    pub const ARC_SHEET: &str = "arc-sheet";
    pub const BARK_MENU: &str = "bark-menu";
    pub const BARK_MENU_BACKDROP: &str = "bark-menu-backdrop";
    pub const BARK_MENU_LAYER: &str = "bark-menu-layer";
    pub const BARK_MENU_ROW: &str = "bark-menu-row";
    pub const BUCKET: &str = "bucket";
    pub const CLOSE: &str = "close";
    pub const COMMAND_PALETTE: &str = "command-palette";
    pub const CONTENT: &str = "content";
    pub const COPIED: &str = "copied";
    pub const DARK: &str = "dark";
    pub const DL_CARD: &str = "dl-card";
    pub const DL_OUTSIDE: &str = "dl-outside";
    pub const DRAG_GHOST: &str = "drag-ghost";
    pub const DRAG_GHOST_TILE: &str = "drag-ghost-tile";
    pub const DRAGGING: &str = "dragging";
    pub const EDGE_WINDOW: &str = "edge-window";
    pub const EMPTY: &str = "empty";
    pub const EMPTY_START: &str = "empty-start";
    pub const FAVICON: &str = "favicon";
    pub const FAVORITE_GAP: &str = "favorite-gap";
    pub const FAVORITE_SELECT: &str = "favorite-select";
    pub const FAVORITES_ZONE: &str = "favorites-zone";
    pub const FIND_BAR: &str = "find-bar";
    pub const FOCUSED: &str = "focused";
    pub const FOLDER_PREVIEW: &str = "folder-preview";
    pub const ICON_PICKER: &str = "icon-picker";
    pub const IN_PICKS: &str = "in-picks";
    pub const INTRO: &str = "intro";
    pub const INTRO_LAYER: &str = "intro-layer";
    pub const KEPT: &str = "kept";
    pub const LEAVING: &str = "leaving";
    pub const LITTLE_ARC: &str = "little-arc";
    pub const LITTLE_ARC_PAGE: &str = "little-arc-page";
    pub const LITTLE_ARC_SAID: &str = "little-arc-said";
    pub const LITTLE_ARC_TOAST: &str = "little-arc-toast";
    pub const MEDIA_PLAYER: &str = "media-player";
    pub const MEDIA_TEXT: &str = "media-text";
    pub const MINIMIZE: &str = "minimize";
    pub const MOD_WINDOW: &str = "mod-window";
    pub const NEW_BUTTON: &str = "new-button";
    pub const NEW_MENU: &str = "new-menu";
    pub const NEW_MENU_LAYER: &str = "new-menu-layer";
    pub const NEW_MENU_ROW: &str = "new-menu-row";
    pub const OB: &str = "ob";
    pub const OB_BAR: &str = "ob-bar";
    pub const OB_BUTTON: &str = "ob-button";
    pub const OB_DOTS: &str = "ob-dots";
    pub const OB_LAYER: &str = "ob-layer";
    pub const OB_PART: &str = "ob-part";
    pub const OB_PART_USAGE: &str = "ob-part-usage";
    pub const OB_STEP: &str = "ob-step";
    pub const OB_SWATCH: &str = "ob-swatch";
    pub const OB_WINDOW: &str = "ob-window";
    pub const OVERLAY: &str = "overlay";
    pub const PAGE_WAKING_SNAPSHOT: &str = "page-waking-snapshot";
    pub const PALETTE: &str = "palette";
    pub const PALETTE_BACKDROP: &str = "palette-backdrop";
    pub const PALETTE_LAYER: &str = "palette-layer";
    pub const PEEK_CARD: &str = "peek-card";
    pub const PEEK_SCRIM: &str = "peek-scrim";
    pub const PINNED_FOLDER_BODY: &str = "pinned-folder-body";
    pub const PINNED_FOLDER_NAME: &str = "pinned-folder-name";
    pub const PRIMARY: &str = "primary";
    pub const PROFILE_HEADER: &str = "profile-header";
    pub const PROFILE_HEADER_NAME: &str = "profile-header-name";
    pub const PROFILE_TRACK: &str = "profile-track";
    pub const PROFILE_VIEWPORT: &str = "profile-viewport";
    pub const REPLACE: &str = "replace";
    pub const SETTINGS: &str = "settings";
    pub const SETTINGS_SWITCH: &str = "settings-switch";
    pub const SETTINGS_SWITCH_KNOB: &str = "settings-switch-knob";
    pub const SETTINGS_THEME_SWATCH: &str = "settings-theme-swatch";
    pub const SETTLED: &str = "settled";
    pub const SIDEBAR: &str = "sidebar";
    pub const SIDEBAR_EDGE: &str = "sidebar-edge";
    pub const SITE_BACKDROP: &str = "site-backdrop";
    pub const SITE_POPOVER: &str = "site-popover";
    pub const SPARK: &str = "spark";
    pub const SPLIT_DIVIDER: &str = "split-divider";
    pub const SPLIT_DROP_PREVIEW: &str = "split-drop-preview";
    pub const SPLIT_PANE: &str = "split-pane";
    pub const SPLIT_PANES: &str = "split-panes";
    pub const SPLIT_PART: &str = "split-part";
    pub const TAB: &str = "tab";
    pub const TAB_GROUP_HEADER: &str = "tab-group-header";
    pub const TAB_SCROLL: &str = "tab-scroll";
    pub const TAB_SELECT: &str = "tab-select";
    pub const TAB_TITLE: &str = "tab-title";
    pub const TE_DIAL: &str = "te-dial";
    pub const TE_OUTSIDE: &str = "te-outside";
    pub const TE_PAD: &str = "te-pad";
    pub const TE_PAGE_BLANK: &str = "te-page-blank";
    pub const TE_POPOVER: &str = "te-popover";
    pub const TE_SWATCH: &str = "te-swatch";
    pub const TOP_BAR: &str = "top-bar";
    pub const UNIFIED_BAR: &str = "unified-bar";
    pub const WINDOW_BUTTON: &str = "window-button";
    pub const WINDOW_BUTTONS: &str = "window-buttons";
}

/// How long each overlay's exit takes, in milliseconds, before the shell takes its view away
/// (`*_EXIT_MS` in `overlay-exit.ts`).
pub mod exit_ms {
    pub const PALETTE: f32 = 120.;
    pub const FIND: f32 = 130.;
    pub const MENU: f32 = 130.;
    pub const NEW_MENU: f32 = 150.;
    pub const PEEK: f32 = 150.;
    pub const SITE: f32 = 150.;
    pub const ICON_PICKER: f32 = 150.;
    pub const THEME_EDITOR: f32 = 150.;
    pub const DOWNLOADS: f32 = 160.;
    pub const FOLDER_PREVIEW: f32 = 90.;
    pub const TOAST: f32 = 160.;
    pub const SHEET: f32 = 170.;
}

/// How long before the shell takes an overlay's view away its exit is done (`EXIT_EARLY_MS`).
pub const EXIT_EARLY_MS: f32 = 10.;

/// The attributes that are rows of numbers, and each one's format (`NumberRow`), for `rows.rs`.
pub mod rows {
    /// A row of `N` numbers: whether one may be left out, and how many words may follow them.
    #[derive(Clone, Copy, Debug)]
    pub struct Format<const N: usize> {
        pub name: &'static str,
        pub free: bool,
        pub words: usize,
    }
    pub const PIN: Format<4> = Format { name: "pin", free: true, words: 0 };
    pub const TUCKED: Format<2> = Format { name: "tucked", free: false, words: 0 };
    pub const CARD: Format<4> = Format { name: "card", free: false, words: 0 };
    pub const RADII: Format<4> = Format { name: "radii", free: false, words: 0 };
    pub const SELECT: Format<3> = Format { name: "select", free: false, words: 0 };
    pub const METER: Format<3> = Format { name: "meter", free: false, words: 0 };
    pub const PILE: Format<3> = Format { name: "pile", free: false, words: 0 };
    pub const SLIDER: Format<2> = Format { name: "slider", free: false, words: 0 };
    pub const PIVOT: Format<2> = Format { name: "pivot", free: false, words: 0 };
    pub const ARROW: Format<2> = Format { name: "arrow", free: false, words: 0 };
    pub const FOCUS_RING: Format<2> = Format { name: "focusRing", free: false, words: 1 };
    pub const METAL: Format<3> = Format { name: "metal", free: false, words: 1 };
    pub const BEFORE: Format<7> = Format { name: "before", free: true, words: 4 };
    pub const AFTER: Format<7> = Format { name: "after", free: true, words: 4 };
    pub const GROUP_BOX: Format<7> = Format { name: "groupBox", free: true, words: 4 };
    pub const BETWEEN: Format<7> = Format { name: "between", free: true, words: 4 };
    pub const HOT_POSE: Format<2> = Format { name: "hotPose", free: false, words: 0 };
    /// Each row's name, numbers, whether one may be left out, and words, for the fixtures.
    pub const ALL: &[(&str, usize, bool, usize)] = &[
        ("pin", 4, true, 0),
        ("tucked", 2, false, 0),
        ("card", 4, false, 0),
        ("radii", 4, false, 0),
        ("select", 3, false, 0),
        ("meter", 3, false, 0),
        ("pile", 3, false, 0),
        ("slider", 2, false, 0),
        ("pivot", 2, false, 0),
        ("arrow", 2, false, 0),
        ("focusRing", 2, false, 1),
        ("metal", 3, false, 1),
        ("before", 7, true, 4),
        ("after", 7, true, 4),
        ("groupBox", 7, true, 4),
        ("between", 7, true, 4),
        ("hotPose", 2, false, 0),
    ];
}
