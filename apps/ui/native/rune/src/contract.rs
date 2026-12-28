// Generated from apps/ui/src/rune/native-contract-rust.ts by `bun run contract:rune`. Do not edit:
// `bun run typecheck` fails while this differs from what it writes.
#![allow(dead_code)]

/// The class names the host reads (`NativeClass`).
pub mod cls {
    pub const ADDRESS: &str = "address";
    pub const ADDRESS_BUTTON: &str = "address-button";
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
    pub const OB_INVITATION: &str = "ob-invitation";
    pub const OB_LAYER: &str = "ob-layer";
    pub const OB_LOGO: &str = "ob-logo";
    pub const OB_NEXT: &str = "ob-next";
    pub const OB_PART: &str = "ob-part";
    pub const OB_PART_USAGE: &str = "ob-part-usage";
    pub const OB_PRIVACY: &str = "ob-privacy";
    pub const OB_STEP: &str = "ob-step";
    pub const OB_SWATCH: &str = "ob-swatch";
    pub const OB_WINDOW: &str = "ob-window";
    pub const OVERLAY: &str = "overlay";
    pub const PAGE_WAKING_SNAPSHOT: &str = "page-waking-snapshot";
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
    pub const SETTLED: &str = "settled";
    pub const SIDEBAR: &str = "sidebar";
    pub const SIDEBAR_EDGE: &str = "sidebar-edge";
    pub const SITE_BACKDROP: &str = "site-backdrop";
    pub const SITE_POPOVER: &str = "site-popover";
    pub const SPARK: &str = "spark";
    pub const SPLIT_DIVIDER: &str = "split-divider";
    pub const SPLIT_DROP_CARD: &str = "split-drop-card";
    pub const SPLIT_DROP_IMAGE: &str = "split-drop-image";
    pub const SPLIT_DROP_PREVIEW: &str = "split-drop-preview";
    pub const SPLIT_DROP_SURFACE: &str = "split-drop-surface";
    pub const SPLIT_PANE: &str = "split-pane";
    pub const SPLIT_PANES: &str = "split-panes";
    pub const SPLIT_PART: &str = "split-part";
    pub const TAB: &str = "tab";
    pub const TAB_AGENT: &str = "tab-agent";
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

/// Linked from sheets/Motion.ts. Times use seconds.
pub mod motion {
    use rune::{Beat, Curve, Easing, LoopSpec, Spring, SpringPair};
    #[derive(Clone, Copy)]
    pub struct Pose { pub opacity: f32, pub scale: f32, pub y: f32 }
    #[derive(Clone, Copy)]
    pub struct Surface {
        pub at: (f32, f32), pub offset: (f32, f32), pub pivot: bool, pub rise: bool,
        pub from: Pose, pub to: Pose, pub enter: Spring, pub exit: Spring,
    }
    pub const SHEET: Surface = Surface {
        at: (0.5, 0.5), offset: (0., 0.), pivot: false, rise: false,
        from: Pose { opacity: 0., scale: 0.96, y: 0. }, to: Pose { opacity: 0., scale: 1., y: 0. },
        enter: Spring::new(0.14445, 0.), exit: Spring::new(0.1034, 0.),
    };
    pub const PALETTE: Surface = Surface {
        at: (0.5, 0.), offset: (0., 0.), pivot: false, rise: false,
        from: Pose { opacity: 0., scale: 0.96, y: 0. }, to: Pose { opacity: 0., scale: 1., y: 0. },
        enter: Spring::new(0.14445, 0.), exit: Spring::new(0.1034, 0.),
    };
    pub const SCRIM: Surface = Surface {
        at: (0.5, 0.5), offset: (0., 0.), pivot: false, rise: false,
        from: Pose { opacity: 0., scale: 1., y: 0. }, to: Pose { opacity: 0., scale: 1., y: 0. },
        enter: Spring::new(0.2223, 0.), exit: Spring::new(0.1034, 0.),
    };
    pub const SITE: Surface = Surface {
        at: (0.5, 0.), offset: (0., 0.), pivot: true, rise: true,
        from: Pose { opacity: 0., scale: 0.92, y: 0. }, to: Pose { opacity: 0., scale: 0.95, y: 0. },
        enter: Spring::new(0.1626, 0.), exit: Spring::new(0.1316, 0.),
    };
    pub const PICKER: Surface = Surface {
        at: (0., 0.5), offset: (12., 0.), pivot: false, rise: false,
        from: Pose { opacity: 0., scale: 0.9, y: 0. }, to: Pose { opacity: 0., scale: 0.95, y: 0. },
        enter: Spring::new(0.1626, 0.), exit: Spring::new(0.1316, 0.),
    };
    pub const NEW_MENU: Surface = Surface {
        at: (0.9, 1.), offset: (0., 0.), pivot: true, rise: false,
        from: Pose { opacity: 0., scale: 0.85, y: 0. }, to: Pose { opacity: 0., scale: 0.9, y: 0. },
        enter: Spring::new(0.1742, 0.), exit: Spring::new(0.1316, 0.),
    };
    pub const FOLDER: Surface = Surface {
        at: (0., 0.5), offset: (0., 0.), pivot: true, rise: false,
        from: Pose { opacity: 0., scale: 0.85, y: 0. }, to: Pose { opacity: 0., scale: 1., y: 0. },
        enter: Spring::new(0.081675, 0.), exit: Spring::new(0.0752, 0.),
    };
    pub const MENU: Surface = Surface {
        at: (0., 0.), offset: (0., 0.), pivot: false, rise: false,
        from: Pose { opacity: 0., scale: 0.96, y: 0. }, to: Pose { opacity: 0., scale: 1., y: 0. },
        enter: Spring::new(0.1263, 0.), exit: Spring::new(0.1128, 0.),
    };
    pub const DOWNLOADS: Surface = Surface {
        at: (0., 1.), offset: (14., 22.), pivot: false, rise: false,
        from: Pose { opacity: 0., scale: 0.94, y: 6. }, to: Pose { opacity: 0., scale: 0.96, y: 6. },
        enter: Spring::new(0.1626, 0.), exit: Spring::new(0.141, 0.),
    };
    pub const THEME: Surface = Surface {
        at: (0.2, 1.), offset: (0., 0.), pivot: false, rise: false,
        from: Pose { opacity: 0., scale: 0.96, y: 6. }, to: Pose { opacity: 0., scale: 0.96, y: 6. },
        enter: Spring::new(0.1276, 0.2), exit: Spring::new(0.1316, 0.),
    };
    pub const THEME_BLANK: Surface = Surface {
        at: (0.5, 0.5), offset: (0., 0.), pivot: false, rise: false,
        from: Pose { opacity: 0., scale: 1., y: 0. }, to: Pose { opacity: 0., scale: 1., y: 0. },
        enter: Spring::new(0.2223, 0.), exit: Spring::new(0.1316, 0.),
    };
    pub const FIND: Surface = Surface {
        at: (0.5, 0.), offset: (0., 0.), pivot: false, rise: false,
        from: Pose { opacity: 0., scale: 0.97, y: -6. }, to: Pose { opacity: 0., scale: 0.98, y: -4. },
        enter: Spring::new(0.14445, 0.), exit: Spring::new(0.1128, 0.),
    };
    pub const PEEK: Surface = Surface {
        at: (0.5, 0.5), offset: (0., 0.), pivot: false, rise: false,
        from: Pose { opacity: 0., scale: 0.98, y: 12. }, to: Pose { opacity: 0., scale: 1., y: 0. },
        enter: Spring::new(0.156425, 0.), exit: Spring::new(0.1316, 0.),
    };
    pub const PEEK_SCRIM: Surface = Surface {
        at: (0.5, 0.5), offset: (0., 0.), pivot: false, rise: false,
        from: Pose { opacity: 0., scale: 1., y: 0. }, to: Pose { opacity: 0., scale: 1., y: 0. },
        enter: Spring::new(0.18525, 0.), exit: Spring::new(0.1316, 0.),
    };
    pub const IMPORT_SHEET: Surface = Surface {
        at: (0.5, 0.5), offset: (0., 0.), pivot: false, rise: false,
        from: Pose { opacity: 0., scale: 0.965, y: 16. }, to: Pose { opacity: 0., scale: 0.985, y: 6. },
        enter: Spring::new(0.24605, 0.), exit: Spring::new(0.1504, 0.),
    };
    pub const IMPORT_SCRIM: Surface = Surface {
        at: (0.5, 0.5), offset: (0., 0.), pivot: false, rise: false,
        from: Pose { opacity: 0., scale: 1., y: 0. }, to: Pose { opacity: 0., scale: 1., y: 0. },
        enter: Spring::new(0.3211, 0.), exit: Spring::new(0.1504, 0.),
    };
    pub const LITTLE_TOAST: Surface = Surface {
        at: (0.5, 0.5), offset: (0., 0.), pivot: false, rise: false,
        from: Pose { opacity: 0., scale: 0.92, y: 6. }, to: Pose { opacity: 0., scale: 0.98, y: 2. },
        enter: Spring::new(0.25, 0.5), exit: Spring::new(0.1316, 0.),
    };
    pub const LITTLE_PAGE: Surface = Surface {
        at: (0.5, 0.5), offset: (0., 0.), pivot: false, rise: false,
        from: Pose { opacity: 0., scale: 1., y: 0. }, to: Pose { opacity: 0., scale: 1., y: 0. },
        enter: Spring::new(0.1729, 0.), exit: Spring::new(0.1316, 0.),
    };
    pub const LITTLE_SAID: Surface = Surface {
        at: (0.5, 0.5), offset: (0., 0.), pivot: false, rise: false,
        from: Pose { opacity: 1., scale: 1., y: 0. }, to: Pose { opacity: 0., scale: 0.98, y: 2. },
        enter: Spring::new(0.1729, 0.), exit: Spring::new(0.1316, 0.),
    };
    pub const TINT: Spring = Spring::new(0.1482, 0.);
    pub const MORPH: Spring = Spring::new(0.42, 0.3);
    pub const LIFT: Spring = Spring::new(0.34, 0.35);
    pub const PROGRESS: Spring = Spring::new(0.116, 0.);
    pub const SWIPE: Spring = Spring::new(0.244, 0.);
    pub const GLIDE: Spring = Spring::new(0.1856, 0.);
    pub const UNFOLD: Spring = Spring::new(0.174, 0.);
    pub const FOLD: Spring = Spring::new(0.1508, 0.);
    pub const TURN: Spring = Spring::new(0.192, 0.24);
    pub const PRESS: Spring = Spring::new(0.12, 0.24);
    pub const TILT: Spring = Spring::new(0.42361227, 0.4606401);
    pub const TOGGLE: Spring = Spring::new(0.116, 0.);
    pub const TAB_AGENT: Spring = Spring::new(0.116, 0.);
    pub const WIDGET: Spring = Spring::new(0.16, 0.);
    pub const SECTION_IN: Spring = Spring::new(0.2047, 0.);
    pub const SECTION_OUT: Spring = Spring::new(0.1316, 0.);
    pub const TIP_IN: Spring = Spring::new(0.1482, 0.);
    pub const TIP_OUT: Spring = Spring::new(0.1128, 0.);
    pub const AFTER_FLIGHT: Spring = Spring::new(0.1976, 0.);
    pub const CARRY_IN: Spring = Spring::new(0.26, 0.2);
    pub const CARRY_OUT: Spring = Spring::new(0.1692, 0.);
    pub const RAISE: Spring = Spring::new(0.08759659, 0.26807496);
    pub const HOVER: Curve = Curve::tween(0.12, Easing::cubic(0.25, 0.1, 0.25, 1.));
    pub const LEAN: Curve = Curve::tween(0.24, Easing::cubic(0.32, 0.72, 0., 1.));
    pub const RELOAD: Curve = Curve::tween(0.62, Easing::cubic(0.32, 0.72, 0., 1.));
    pub const EASE_OUT: Easing = Easing::cubic(0.32, 0.72, 0., 1.);
    pub const FOLDS: SpringPair = SpringPair::new(UNFOLD, FOLD);
    pub const ROW_GLIDE: f64 = 0.23;
    pub const KNOB_GLIDE: f64 = 0.2;
    pub const RAISED_SCALE: f32 = 1.06;
    pub const RAISED_TURN: f32 = -4.;
    pub const RESIZE: f32 = 0.00058;
    pub const LIFT_ROW: f32 = 1.025;
    pub const LIFT_TILE: f32 = 1.06;
    pub const FLIGHT_DELAY: f32 = 0.2456;
    pub const PULSE: LoopSpec = LoopSpec::opacity(2., 0., 1., 0.35);
    pub const SPINNER: LoopSpec = LoopSpec::rotation(0.8);
    pub const SWEEP: LoopSpec = LoopSpec::slide(1.25, [-1., 0.], [2.5, 0.]);
    pub const BOB_DURATION: f64 = 2.;
    pub const BOB_DELAY: f64 = 0.25;
    pub const BOB: &[[f32; 2]] = &[
        [0., 0.],
        [0.0156, -0.0329],
        [0.0312, -0.1493],
        [0.0469, -0.3058],
        [0.0625, -0.4246],
        [0.0781, -0.4993],
        [0.0938, -0.5429],
        [0.1094, -0.565],
        [0.125, -0.5714],
        [0.1562, -0.5348],
        [0.1875, -0.3828],
        [0.2188, -0.0104],
        [0.25, 0.4741],
        [0.2812, 0.7668],
        [0.3125, 0.9142],
        [0.3438, 0.9816],
        [0.375, 1.],
        [0.4115, 0.9257],
        [0.4479, 0.5721],
        [0.4844, 0.2943],
        [0.5208, 0.1534],
        [0.5573, 0.074],
        [0.5938, 0.029],
        [0.6302, 0.0065],
        [0.6667, 0.],
        [1., 0.],
    ];
    pub const CONFIRM: &[Beat] = &[
        Beat::new(0.).scale(0.3).opacity(0.),
        Beat::new(0.12).scale(1.22),
        Beat::new(0.24).scale(0.93),
        Beat::new(0.36).scale(1.02),
        Beat::new(0.48),
    ];
    pub const SPARK: &[Beat] = &[
        Beat::new(0.).scale(0.55).opacity(0.),
        Beat::new(0.08).scale(0.72),
        Beat::new(0.42).scale(1.12).opacity(0.),
    ];
    pub const RIPPLE: &[Beat] = &[
        Beat::new(0.).scale(1.).opacity(0.8),
        Beat::new(1.35).scale(1.29).opacity(0.),
    ];
    pub const POP: &[Beat] = &[
        Beat::new(0.).scale(0.7).opacity(0.),
        Beat::new(0.18).scale(1.07),
        Beat::new(0.34).scale(0.99),
        Beat::new(0.52),
    ];
}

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
    ];
}
