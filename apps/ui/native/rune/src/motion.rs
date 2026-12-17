use super::contract::{EXIT_EARLY_MS, cls, exit_ms};
use super::{Item, Patch, Tree, rows};
use rune::{Beat, Curve, Easing, Effect, El, LoopSpec, Spring, SpringPair, Transition, Vec2};

// A critically damped spring is the nearest Rune curve to a CSS transition. It follows
// `var(--ease-out)` when it lasts 0.58 of the transition and `ease-out` when it lasts 1.235
// of it (least squares against each curve).
const fn glide(ms: f32) -> f32 {
    ms * 0.00058
}
const fn fade(ms: f32) -> f32 {
    ms * 0.001235
}

// One presence track carries a part's travel and its fade, where the CSS times them apart
// (`transform <travel>ms var(--ease-out), opacity <fade>ms ease-out`): the track takes the
// spring halfway between the two.
fn enters(travel_ms: f32, fade_ms: f32) -> Spring {
    Spring::new((glide(travel_ms) + fade(fade_ms)) / 2., 0.)
}

// A spring within a hundredth of done after `ms`, not eased past it.
fn settles(ms: f32) -> Spring {
    Spring::new(ms * 0.00094, 0.)
}

// The shell takes an overlay's view away when its exit's `*_EXIT_MS` (`exit_ms`) is up, so the
// exit is done `EXIT_EARLY_MS` before then, its last frame drawn.
fn leaves(exit_ms: f32) -> Spring {
    settles(exit_ms - EXIT_EARLY_MS)
}

// A Little Arc window's parts leave in place, with no wait of the shell's for them.
const LITTLE_ARC_LEAVES_MS: f32 = 140.;

// What a part looks like the moment before it shows or once it has gone: the transform its
// CSS rule holds at `opacity: 0`, about that rule's `transform-origin` in unit coordinates.
fn pose(scale: f32, origin: (f32, f32), dy: f32) -> Effect {
    Effect {
        opacity: 0.,
        scale,
        anchor: Vec2::new(origin.0, origin.1),
        offset: Vec2::new(0., dy),
        small_scale: scale < 0.9,
        ..Effect::IDENTITY
    }
}

const FADE: Effect = Effect {
    opacity: 0.,
    ..Effect::IDENTITY
};
const CENTER: (f32, f32) = (0.5, 0.5);
const EASE_OUT: Easing = Easing::cubic(0.32, 0.72, 0., 1.);

// A hover fades in as well as out over 120ms, on CSS's default `ease`, for nearly every
// control.
const HOVER: Curve = Curve::tween(0.12, Easing::EASE);
// `.tab`: `background-color 120ms`, for a fill a patch changes: the tab opened or left.
const TINT: Spring = Spring::new(fade(120.), 0.);
// The card a drag carries squashes between a row and a Favorite's tile and lands a little past
// it, as Arc's does: its size, corners and hold on the pointer together, and its icon gliding to
// the middle.
const MORPH: Spring = Spring::new(0.42, 0.3);
// How far the card stands off the sidebar while it is held: a row a touch, a tile more, as a
// Favorite lifts when it is taken up.
const LIFT_ROW: f32 = 1.025;
const LIFT_TILE: f32 = 1.06;
const LIFT: Spring = Spring::new(0.34, 0.35);
// `.dl-bar > span`: `width 200ms var(--ease-out)`.
pub(super) const PROGRESS: Spring = Spring::new(glide(200.), 0.);
// `.profile-track`: `transform 460ms cubic-bezier(0.22, 1, 0.36, 1)`, 0.53 of it as a spring.
const SWIPE: Spring = Spring::new(0.244, 0.);
// A change of the tabs' arrangement: `view-transition-group(*)` over 320ms on `--ease-out`.
const GLIDE: Spring = Spring::new(glide(320.), 0.);
// `pulse 1s ease-in-out infinite alternate`: down to 0.35 and back over two seconds, from whole.
const PULSE: LoopSpec = LoopSpec::opacity(2., 0., 1., 0.35);
// `glyph-pop 480ms var(--spring-bouncy)`: from 0.3, a third of the way past its size at 120ms,
// then a tenth short, then a hair past. The glyph is whole by the first peak.
const CONFIRM: &[Beat] = &[
    Beat::new(0.).scale(0.3).opacity(0.),
    Beat::new(0.12).scale(1.22),
    Beat::new(0.24).scale(0.93),
    Beat::new(0.36).scale(1.02),
    Beat::new(0.48),
];

// `.pinned-folder-body` folds to nothing in place over 260ms and back over 300ms, on `--ease-out`.
const FOLD: SpringPair = SpringPair::new(
    Spring::new(glide(300.), 0.),
    Spring::new(glide(260.), 0.),
);

// How much a patch asks of the frame that draws it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(super) enum Pace {
    Still,
    // A `fades` part changed its fill, or a part its `scale`: `background-color 120ms`
    // and the scale's own spring, with everything else in the patch landing at once.
    Fades,
    Moves,
    // A folder shut or opened: the rows below keep to its edge, on the spring it folds on.
    Folds,
    Unfolds,
    // The tabs' arrangement changed: rows travel to their new places together.
    Glides,
}

// `reload-turn`: once round from a full turn back, over 620ms on `--ease-out`. An arrow just
// drawn waits a frame at the turn back, which looks the same as upright, and then is let go.
pub(super) fn turned(el: El, waiting: bool) -> El {
    el.rotate(if waiting { -std::f32::consts::TAU } else { 0. })
        .rotate_motion(Curve::tween(0.62, EASE_OUT))
}

// `tilt`: a part drawn anew is drawn turned that many degrees for a frame, and then settles upright
// on the spring Arc's updated card pops in on (stiffness 220, damping 16).
pub(super) fn tilted(el: El, degrees: f32, waiting: bool) -> El {
    el.rotate(if waiting { degrees.to_radians() } else { 0. })
        .rotate_motion(Spring::from_stiffness_damping(220., 16., 1.))
}

// `bob`: how long a part drawn anew plays, its quarter second's wait and one 2 second round.
pub(super) const BOB_PLAY: f64 = 2.25;

// `.reload-button .icon`: `transform 240ms var(--ease-out)`, there and back. A tween takes up
// from where the glyph is drawn, so a pointer that leaves mid-turn turns it back from there.
const LEAN: Curve = Curve::tween(0.24, EASE_OUT);

// `hoverTurn`: a glyph that leans `turn` degrees while the pointer is on its `leans` part, and
// stands upright again when it leaves. It animates in a frame that lands the rest at once.
pub(super) fn lean(el: El, turn: Option<f32>) -> El {
    el.key("lean")
        .w_full()
        .h_full()
        .rotate(turn.unwrap_or(0.).to_radians())
        .rotate_motion(LEAN)
        .animated_changes()
}

impl Item {
    fn presence(&self) -> bool {
        self.attrs.contains_key("layer")
            || self.attrs.contains_key("panel")
            || self.attrs.contains_key("actions")
            || self.class(cls::LITTLE_ARC_PAGE)
            || self.class(cls::LITTLE_ARC_SAID)
            || self.class(cls::LITTLE_ARC_TOAST)
            || self.class(cls::PEEK_CARD)
            || self.class(cls::PINNED_FOLDER_BODY)
    }

    // How a surface opens and closes, by its class: the pose it
    // enters from, the spring it enters on, the pose it leaves to and the spring it leaves on.
    fn surface(&self) -> Option<(Effect, Spring, Effect, Spring)> {
        let class = self.tokens("class");
        let number = |key: &str| self.attrs.get(key).and_then(|v| v.parse::<f32>().ok());
        // Where the part hangs from, in its own unit coordinates: the tip of the arrow the web draws.
        let pivot = || {
            let pivot = self.attrs.get("pivot").map(String::as_str);
            let [x, y] = rows::attr::<f32, 2>(super::contract::rows::PIVOT, pivot)?.all();
            Some((x, y))
        };
        let size = (number("width").unwrap_or(1.), number("height").unwrap_or(1.));
        Some(if class(cls::PALETTE) && class(cls::SETTINGS) {
            (pose(0.96, CENTER, 0.), enters(200., 140.), FADE, leaves(exit_ms::PALETTE))
        } else if class(cls::COMMAND_PALETTE) {
            (
                pose(0.975, pivot().unwrap_or(CENTER), -4.),
                enters(190., 120.),
                FADE,
                leaves(exit_ms::PALETTE),
            )
        } else if class(cls::PALETTE) {
            (pose(0.96, (0.5, 0.), 0.), enters(200., 140.), FADE, leaves(exit_ms::PALETTE))
        } else if class(cls::PALETTE_BACKDROP) {
            (FADE, Spring::new(fade(180.), 0.), FADE, leaves(exit_ms::PALETTE))
        } else if class(cls::SITE_POPOVER) {
            let from = pivot().unwrap_or((0.5, 0.));
            // The arrow's tip stands `rise` over the panel's top edge. Scaling about a point
            // that far up is scaling about the edge and lifting by the scale's share of it.
            let rise = number("rise").unwrap_or(0.);
            let (enter, exit) = (pose(0.94, from, -0.06 * rise), pose(0.965, from, -0.035 * rise));
            (enter, enters(220., 110.), exit, leaves(exit_ms::SITE))
        } else if class(cls::ICON_PICKER) {
            let from = (12. / size.0, 0.5);
            (
                pose(0.9, from, 0.),
                enters(220., 160.),
                pose(0.95, from, 0.),
                leaves(exit_ms::ICON_PICKER),
            )
        } else if class(cls::NEW_MENU) {
            let from = pivot().unwrap_or((0.9, 1.));
            (
                pose(0.94, from, 0.),
                enters(220., 110.),
                pose(0.965, from, 0.),
                leaves(exit_ms::NEW_MENU),
            )
        } else if class(cls::FOLDER_PREVIEW) {
            // Arc's folder preview: up from 0.85 about the folder's header as it fades in over 90ms,
            // and out over 80ms.
            let from = pivot().unwrap_or((0., 0.5));
            (pose(0.85, from, 0.), enters(90., 90.), FADE, leaves(exit_ms::FOLDER_PREVIEW))
        } else if class(cls::BARK_MENU) {
            (
                pose(0.975, pivot().unwrap_or((0., 0.)), 0.),
                enters(160., 110.),
                FADE,
                leaves(exit_ms::MENU),
            )
        } else if self.attrs.contains_key("actions") {
            (pose(0.96, (0., 0.), 0.), enters(180., 120.), FADE, leaves(exit_ms::MENU))
        } else if class(cls::DL_CARD) {
            let from = (14. / size.0, 1. + 22. / size.1);
            (
                pose(0.94, from, 6.),
                enters(220., 160.),
                pose(0.96, from, 6.),
                leaves(exit_ms::DOWNLOADS),
            )
        } else if class(cls::TE_POPOVER) {
            // `cubic-bezier(0.2, 0.9, 0.3, 1.15)` over 220ms lands a touch past its place.
            let rest = pose(0.96, (0.2, 1.), 6.);
            (rest, Spring::new(glide(220.), 0.2), rest, leaves(exit_ms::THEME_EDITOR))
        } else if class(cls::TE_PAGE_BLANK) {
            (FADE, Spring::new(fade(180.), 0.), FADE, leaves(exit_ms::THEME_EDITOR))
        } else if class(cls::FIND_BAR) {
            let top = (0.5, 0.);
            (pose(0.97, top, -6.), enters(200., 140.), pose(0.98, top, -4.), leaves(exit_ms::FIND))
        } else if class(cls::PEEK_CARD) {
            (pose(0.98, CENTER, 12.), enters(220., 150.), FADE, leaves(exit_ms::PEEK))
        } else if class(cls::PEEK_SCRIM) {
            (FADE, Spring::new(fade(150.), 0.), FADE, leaves(exit_ms::PEEK))
        } else if class(cls::ARC_SHEET) {
            (
                pose(0.965, CENTER, 16.),
                enters(380., 220.),
                pose(0.985, CENTER, 6.),
                leaves(exit_ms::SHEET),
            )
        } else if class(cls::ARC_SCRIM) {
            (FADE, Spring::new(fade(260.), 0.), FADE, leaves(exit_ms::SHEET))
        } else if class(cls::LITTLE_ARC_TOAST) {
            // `--spring` over 480ms: half damped, with a period 0.52 of it.
            (
                pose(0.92, CENTER, 6.),
                Spring::new(0.25, 0.5),
                pose(0.98, CENTER, 2.),
                settles(LITTLE_ARC_LEAVES_MS),
            )
        } else if class(cls::LITTLE_ARC_PAGE) {
            (FADE, Spring::new(fade(140.), 0.), FADE, settles(LITTLE_ARC_LEAVES_MS))
        } else if class(cls::LITTLE_ARC_SAID) {
            // The toast inside rises on its own spring, which a fading parent would swallow.
            (
                Effect::IDENTITY,
                Spring::new(fade(140.), 0.),
                pose(0.98, CENTER, 2.),
                settles(LITTLE_ARC_LEAVES_MS),
            )
        } else if self.attrs.contains_key("panel") {
            (pose(0.96, (0.5, 0.), 0.), enters(200., 140.), FADE, leaves(exit_ms::PALETTE))
        } else {
            return None;
        })
    }

    pub(super) fn with_motion(&self, mut el: El, reduced: bool) -> El {
        let class = self.tokens("class");
        if self.tag == "root" {
            el = el.hover_motion_within(HOVER, HOVER);
        }
        if !reduced {
            if self.attrs.contains_key("confirm") {
                el = el.sequence(rune::Sequence::new(CONFIRM));
            }
            if self.attrs.contains_key("pulse") {
                el = el.looping(PULSE);
            }
        }
        // `.new-button.open .icon`: `transform 320ms cubic-bezier(0.34, 1.56, 0.64, 1)`, which
        // a spring 0.6 as long with a quarter bounce follows. Reduce Motion lands the turn.
        if let Some(degrees) = self.attrs.get("turn").and_then(|v| v.parse::<f32>().ok()) {
            el = el
                .rotate(degrees.to_radians())
                .rotate_motion(Spring::new(0.192, 0.24));
            // It turns inside a sheet too, whose other changes land at once.
            if !reduced {
                el = el.animated_changes();
            }
        }
        // `.settings-switch-knob`: `transform 200ms var(--ease-out)`, inside a sheet whose
        // other changes land at once. `.settings *` has no transitions under Reduce Motion.
        // A switch that arrives with its section is there at once: only a flip moves.
        if class(cls::SETTINGS_SWITCH) && !reduced {
            return el
                .transition(Transition::none())
                .animated_changes()
                .motion(Spring::new(glide(200.), 0.));
        }
        if class(cls::SETTINGS_SWITCH_KNOB) {
            return el.transition(Transition::none());
        }
        // The open tab a shut folder still shows is there at once, as the web's is.
        if self.attrs.contains_key("still") {
            return el.transition(Transition::none()).instant_changes();
        }
        // Its rows go behind the header above them, last row first, and fade as they go.
        if class(cls::PINNED_FOLDER_BODY) {
            return el.transition(if reduced {
                Transition::none()
            } else {
                let fold = Effect {
                    reveal: Some(rune::Reveal {
                        edge: rune::Edge::Top,
                        feather: 8.,
                    }),
                    ..FADE
                };
                Transition {
                    insertion: fold,
                    removal: fold,
                    pop_layout: true,
                    springs: FOLD,
                }
            });
        }
        // The cover has its own AppKit fade and Rune scene clock. An inherited presence
        // transition here would fade it a second time. Peek's card and scrim show at once
        // under Reduce Motion: Rune would fade them otherwise.
        // What only catches clicks outside a surface draws nothing to fade.
        if class(cls::INTRO_LAYER)
            || (reduced && (class(cls::PEEK_CARD) || class(cls::PEEK_SCRIM)))
            || class(cls::SITE_BACKDROP)
            || class(cls::TE_OUTSIDE)
            || class(cls::DL_OUTSIDE)
            || class(cls::BARK_MENU_BACKDROP)
        {
            return el.transition(Transition::none()).instant_changes();
        }
        // `.site-actions`, `.site-scroll > section`, `.site-footer`: each part of the panel
        // comes down 6 into its place as it fades in, `enter` milliseconds after the panel.
        if let Some(wait) = self.attrs.get("enter").and_then(|v| v.parse::<f32>().ok()) {
            // `enterBy`: how far under its place it starts, where that is not 6 over it.
            let by = self.attrs.get("enterBy").and_then(|v| v.parse::<f32>().ok());
            return el
                .transition(Transition {
                    insertion: pose(1., CENTER, by.unwrap_or(-6.)),
                    removal: Effect::IDENTITY,
                    pop_layout: false,
                    springs: SpringPair::new(enters(280., 200.), leaves(exit_ms::SITE)),
                })
                .enter_delay(wait / 1000.)
                .instant_changes();
        }
        if self.attrs.contains_key("widget") {
            return el.animated_changes().motion(Spring::new(0.16, 0.));
        }
        let Some((insertion, enter, removal, exit)) = self.surface() else {
            return el;
        };
        // Rune itself turns these into its short fade under Reduce Motion and drops the travel.
        let el = el.transition(Transition {
            insertion,
            removal,
            pop_layout: true,
            springs: SpringPair::new(enter, exit),
        });
        // `resize`: the milliseconds its box takes to a new size and place on `var(--ease-out)`,
        // as `transition: width, height` gives a card that grows. What it holds says for itself
        // how it arrives (`still`, `enter`), or rides the box.
        let resize = self.attrs.get("resize").and_then(|v| v.parse::<f32>().ok());
        if class(cls::LITTLE_ARC_TOAST) {
            el.animated_changes()
        } else if let Some(ms) = resize.filter(|_| !reduced) {
            el.animated_changes().motion(Spring::new(glide(ms), 0.))
        } else {
            el.instant_changes()
        }
    }
}
impl Tree {
    // Draw only the panes under the fingers. The outgoing profile remains
    // mounted and inert while the target settles into its final position.
    pub(super) fn sliding_track(&self, item: &Item, env: super::DrawEnv, span: f32) -> El {
        let number = |key: &str| item.attrs.get(key).and_then(|v| v.parse::<f32>().ok());
        let origin = number("origin").unwrap_or_default();
        let position = number("position").unwrap_or(origin);
        let mut track = rune::col().clip_rounded(0.);
        for (i, &key) in item.children.iter().enumerate() {
            let i = i as f32;
            if (i - origin).abs() > 1. || (i - origin) * (position - origin) < 0. {
                continue;
            }
            let mut pane = self
                .element(key, env)
                .absolute(0., 0.)
                .w_full()
                .h_full()
                .offset((i - position) * span, 0.)
                .offset_motion(SWIPE);
            if self.nodes[&key].attrs.contains_key("hidden") {
                pane = pane.inert();
            }
            track = track.child(pane);
        }
        track
    }

    // Animate changes to surface visibility and live controls. Typing, scroll
    // and high-frequency data patches must not restart presence or ease layout.
    pub(super) fn receive(&mut self, patch: Patch) {
        // Core Animation fades the cover and a closing palette's last frame as one picture.
        let composited = patch.put.iter().any(|item| {
            item.class(cls::INTRO_LAYER)
                || item.class(cls::INTRO)
                || (item.class(cls::PALETTE_LAYER) && item.class(cls::LEAVING))
        });
        let pace = if composited {
            Pace::Still
        } else {
            self.pace(&patch).max(self.moving.unwrap_or(Pace::Still))
        };
        self.moving = Some(pace);
        // A reload arrow drawn anew turns once round; a part that tilts in is drawn turned for a
        // frame as well; a heart's arrow drawn anew plays once.
        for item in &patch.put {
            if self.nodes.contains_key(&item.id) {
                continue;
            }
            if item.attrs.contains_key("reload") || item.attrs.contains_key("tilt") {
                self.turning.push(item.id);
            }
            if item.attrs.contains_key("bob") {
                self.bobs.push(item.id);
            }
            if item.attrs.contains_key("matched") {
                self.arrivals.borrow_mut().push(item.id);
            }
        }
        self.apply(patch);
    }

    fn pace(&self, patch: &Patch) -> Pace {
        let changed = |next: &Item, key: &str| {
            self.nodes
                .get(&next.id)
                .is_none_or(|old| old.attrs.get(key) != next.attrs.get(key))
        };
        let folded = |hidden: bool| {
            patch.put.iter().any(|next| {
                next.class(cls::PINNED_FOLDER_BODY)
                    && next.attrs.contains_key("hidden") == hidden
                    && changed(next, "hidden")
            })
        };
        // The host marks the tab list of a flush that asked for a `tabs` view transition.
        if patch
            .put
            .iter()
            .any(|next| next.attrs.contains_key("glide") && changed(next, "glide"))
        {
            Pace::Glides
        } else if folded(false) {
            Pace::Unfolds
        } else if folded(true) {
            Pace::Folds
        } else if self.moves(patch) {
            Pace::Moves
        } else if patch.put.iter().any(|next| {
            self.nodes.contains_key(&next.id)
                && ((next.attrs.contains_key("fades") && changed(next, "fill"))
                    || changed(next, "scale"))
        }) {
            Pace::Fades
        } else {
            Pace::Still
        }
    }

    fn moves(&self, patch: &Patch) -> bool {
        patch.put.iter().any(|next| {
            let prev = self.nodes.get(&next.id);
            next.attrs.contains_key("settle")
                // A grid that takes another number of columns, as the Favorites do as the sidebar
                // is sized, moves its tiles to their new rows rather than landing them there.
                || (next.attrs.contains_key("columns")
                    && prev.is_some_and(|old| old.attrs.get("columns") != next.attrs.get("columns")))
                || (next.class(cls::SETTINGS_SWITCH)
                    && prev.is_some_and(|old| old.attrs.get("justify") != next.attrs.get("justify")))
                || (next.presence()
                    && prev.is_none_or(|old| {
                        old.attrs.contains_key("hidden") != next.attrs.contains_key("hidden")
                    }))
                // A part that glides to its new size starts when that changes.
                || (next.attrs.contains_key("resize")
                    && prev.is_some_and(|old| {
                        ["width", "height"].iter().any(|&key| old.attrs.get(key) != next.attrs.get(key))
                    }))
                || ["switch", "progress", "stepOffset", "turn"].iter().any(|&key| {
                    next.attrs.contains_key(key)
                        && prev.is_some_and(|old| old.attrs.get(key) != next.attrs.get(key))
                })
                // The room the Favorites make for a carried tab opens, and the tiles spring aside.
                || (next.class(cls::FAVORITE_GAP) && prev.is_none())
                // The card a drag carries comes up, changes its look and goes on its own springs.
                || (next.class(cls::DRAG_GHOST)
                    && prev.is_none_or(|old| {
                        ["class", "width", "height"].iter().any(|&key| old.attrs.get(key) != next.attrs.get(key))
                    }))
                // A part that says how long its shift takes glides to the new one.
                || (next.attrs.contains_key("shiftMs")
                    && prev.is_some_and(|old| old.attrs.get("shift") != next.attrs.get("shift")))
        }) || patch.drop.iter().any(|id| {
            self.nodes
                .get(id)
                .is_some_and(|old| {
                    old.presence() || old.class(cls::DRAG_GHOST) || old.class(cls::FAVORITE_GAP)
                })
        })
    }
}

// Runs as each frame starts. Commits that share a frame merge, and an instant one would
// still everything in it, so the patches a frame draws decide together whether it moves. A
// headless fixture schedules its later patches on the same clock, to show what a live one starts.
pub(super) fn poll(tree: &mut Tree, now: f64, tx: &mut rune::Tx) -> bool {
    // A new open row whose place this patch did not change is where it was laid out last.
    let revealed = tree.reveal_open_row(tx);
    while tree.replay.front().is_some_and(|(at, _)| *at <= now) {
        let (_, patch) = tree.replay.pop_front().unwrap();
        tree.receive(patch);
    }
    while let Some(&(at, pose)) = tree.carries.front()
        && at <= now
    {
        tree.carries.pop_front();
        match pose {
            Some([x, y, gx, gy]) => {
                tree.carry.to([x, y]);
                tree.carry.take_up([gx, gy]);
            }
            // Built again and laid out where it was drawn, at once, as the drag's own release is.
            None => {
                tree.carry.let_go();
                tree.moving = Some(tree.moving.unwrap_or(Pace::Still).max(Pace::Still));
            }
        }
    }
    // Rune tells nobody where the keyboard went, and a row that holds it opens as a hovered one.
    let keyed = tree.refocus(tx.focused().and_then(|key| key.parse().ok()), tx.focus_visible());
    // The arrows drawn turned back last frame go round now, whatever else this frame draws: a
    // host that patches every frame would otherwise hold them back for good.
    let due = std::mem::take(&mut tree.turned);
    tree.turning.drain(..due.min(tree.turning.len()));
    // A heart's arrow plays once from when it is first drawn; one whose play is over is drawn
    // still, and the window wakes for the next to end.
    for id in std::mem::take(&mut tree.bobs) {
        tree.bobbing.insert(id, now + BOB_PLAY);
    }
    let playing = tree.bobbing.len();
    tree.bobbing.retain(|_, until| *until > now);
    let ended = tree.bobbing.len() < playing;
    if let Some(next) = tree.bobbing.values().copied().reduce(f64::min) {
        tx.wake_after(std::time::Duration::from_secs_f64((next - now).max(0.)));
    }
    let turns = due > 0 || ended;
    match tree.moving.take() {
        Some(Pace::Glides) => {
            tx.animated();
            tx.motion(GLIDE)
        }
        Some(Pace::Unfolds) => {
            tx.animated();
            tx.motion(FOLD.enter)
        }
        Some(Pace::Folds) => {
            tx.animated();
            tx.motion(FOLD.exit)
        }
        Some(Pace::Moves) => tx.animated(),
        Some(Pace::Fades) => {
            tx.animated();
            tx.motion(Spring::NONE);
            tx.color_motion(TINT)
        }
        // An instant frame would land the turn, or the list's glide to the open row, at once. Its
        // layout and colours still snap.
        Some(Pace::Still) if turns || revealed => {
            tx.animated();
            tx.motion(Spring::NONE);
            tx.color_motion(Spring::NONE)
        }
        Some(Pace::Still) => tx.instant(),
        None if turns => tx.animated(),
        None if keyed && revealed => {
            tx.animated();
            tx.motion(Spring::NONE);
            tx.color_motion(Spring::NONE)
        }
        None if keyed => tx.instant(),
        None => return revealed,
    }
    // What is left was drawn anew this frame, turned back: it goes round on the next.
    tree.turned = tree.turning.len();
    if tree.turned > 0 {
        tx.wake_after(std::time::Duration::ZERO)
    }
    true
}

// `.site-action::after`: a key's label on a dark pill 7 under it, centred on the key however
// wide the label is. It rises 2 into place as it fades in, over 120ms.
pub(super) fn tip(tree: &Tree, label: &str, below: f32) -> El {
    let ink = |role: &str| tree.tint(role).unwrap_or(rune::Color::BLACK);
    let pill = super::paint::elevate(
        super::paint::Corner::of(7., None, false)
            .on(rune::row().pl(8.).pr(8.).pt(4.).pb(4.))
            .fill(ink("tip")),
        "tip",
        false,
        &|_| None,
    )
    .child(
        rune::text(label.to_owned())
            .font(rune::TextStyle::new(12., 550.))
            .color(ink("tip-text")),
    );
    rune::row()
        .key("tip")
        .absolute(0., below + 7.)
        .w_full()
        .justify_center()
        .inert()
        .a11y_hidden()
        .transition(Transition {
            insertion: pose(1., CENTER, -2.),
            removal: FADE,
            pop_layout: false,
            springs: SpringPair::new(Spring::new(fade(120.), 0.), settles(120.)),
        })
        .child(pill)
}

// Keep the rays together on Rune's presentation clock. Drawing the burst
// over the control leaves its measured size and hit rectangle unchanged.
pub(super) fn burst(ink: rune::Color, reduced: bool) -> El {
    let overlay = rune::col()
        .absolute(0., 0.)
        .w_full()
        .h_full()
        .items_center()
        .justify_center()
        .inert()
        .a11y_hidden();
    if reduced {
        return overlay;
    }
    const SPARK: &[rune::Beat] = &[
        rune::Beat::new(0.).scale(0.55).opacity(0.),
        rune::Beat::new(0.08).scale(0.72),
        rune::Beat::new(0.42).scale(1.12).opacity(0.),
    ];
    let mut rays = rune::col().w(20.).h(20.);
    for i in 0..8 {
        let angle = i as f32 * std::f32::consts::FRAC_PI_4;
        let (x, y) = angle.sin_cos();
        rays = rays.child(
            rune::col()
                .absolute(9. + x * 16., 7. + y * 16.)
                .w(2.)
                .h(6.)
                .radius(1.)
                .fill(ink)
                .rotate(-angle),
        );
    }
    overlay.child(rays.key("rays").sequence(rune::Sequence::new(SPARK)))
}

/// What a part that flew in (`matched`) draws outside its box, which its flight would cut: it
/// fades in once the flight has landed (the tabs' glide, `GLIDE`).
pub(super) fn after_flight(el: El) -> El {
    el.transition(Transition {
        insertion: FADE,
        removal: Effect::IDENTITY,
        pop_layout: false,
        springs: SpringPair::new(Spring::new(fade(160.), 0.), Spring::NONE),
    })
    .enter_delay(glide(320.) + 0.06)
}

/// The card a drag carries (`drag.rs`): it lifts off the row it is taken from, growing a touch
/// past its size as it comes up, squashes between a row and a tile on a bouncy spring as it goes
/// over Favorites and back, and shrinks away as it is let go. The frames that show, change or take
/// it away move (`Tree::moves`). Under Reduce Motion it changes at once and only fades.
pub(super) fn carried(el: El, tile: bool, reduced: bool) -> El {
    let rise = Effect {
        opacity: 0.,
        scale: 0.94,
        anchor: Vec2::new(CENTER.0, CENTER.1),
        ..Effect::IDENTITY
    };
    let away = Effect {
        opacity: 0.,
        scale: 0.8,
        anchor: Vec2::new(CENTER.0, CENTER.1),
        small_scale: true,
        ..Effect::IDENTITY
    };
    let el = el.transition(Transition {
        insertion: rise,
        removal: away,
        pop_layout: false,
        springs: SpringPair::new(Spring::new(0.26, 0.2), settles(180.)),
    });
    if reduced {
        return el.instant_changes();
    }
    el.scale(if tile { LIFT_TILE } else { LIFT_ROW })
        .scale_motion(LIFT)
        .animated_changes()
        .motion(MORPH)
}

#[cfg(test)]
mod tests {
    use super::*;
    use rune::{Env, Runtime};

    fn item(id: u64, attrs: &[(&str, &str)], children: &[u64]) -> Item {
        Item {
            id,
            attrs: attrs
                .iter()
                .map(|(k, v)| (k.to_string(), v.to_string()))
                .collect(),
            tag: if id == 0 { "root" } else { "div" }.into(),
            text: None,
            children: children.to_vec(),
            version: 0,
            gradient: None,
        }
    }
    fn scene(put: Vec<Item>, reduced: bool) -> Runtime<Tree> {
        let mut tree = Tree::default();
        tree.apply(Patch { put, drop: vec![] });
        let mut rt = Runtime::new(tree, crate::view, (320., 240.), Env::new(true, 2.));
        rt.poll = Some(super::poll);
        rt.set_system_reduced_motion(reduced);
        rt.frame(0.);
        advance(&mut rt, 90);
        rt
    }
    fn advance(rt: &mut Runtime<Tree>, count: usize) {
        for _ in 0..count {
            rt.frame(1. / 144.);
        }
    }
    fn send(rt: &mut Runtime<Tree>, put: Vec<Item>) {
        rt.update(move |tree, _| tree.receive(Patch { put, drop: vec![] }));
    }
    fn change(rt: &mut Runtime<Tree>, put: Vec<Item>) {
        let patch = Patch { put, drop: vec![] };
        assert!(rt.state.moves(&patch));
        rt.update(move |tree, _| tree.receive(patch));
        advance(rt, 6)
    }
    fn shown(rt: &Runtime<Tree>, key: &str) -> Option<rune::ElementInfo> {
        rt.elements()
            .into_iter()
            .find(|e| e.key.as_deref() == Some(key))
    }
    // Frames at 144 Hz that `ms` takes.
    fn frames(ms: f32) -> usize {
        (ms * 0.144).round() as usize
    }
    #[test]
    fn virtual_rows_follow_child_patches_theme_changes_and_reordering() {
        let mut rows: Vec<_> = (3..48).collect();
        let list = |keys: &[u64]| item(2, &[("virtual", "1")], keys);
        let window = |ink: &str| {
            item(
                1,
                &[
                    ("class", "app tab-scroll"),
                    ("width", "300"),
                    ("height", "220"),
                    ("ink-text", ink),
                ],
                &[2],
            )
        };
        let title = |id, name: &str| {
            let mut label = item(id, &[("color", "ink-text")], &[]);
            label.text = Some(name.to_string());
            label
        };
        let mut put = vec![item(0, &[], &[1]), window("#111111"), list(&rows)];
        for &id in &rows {
            put.push(item(id, &[("height", "36")], &[id + 100]));
            put.push(title(id + 100, "Old"));
        }
        let mut rt = scene(put, false);
        let element = |rt: &Runtime<Tree>, key: &str| {
            rt.elements()
                .into_iter()
                .find(|e| e.key.as_deref() == Some(key))
                .unwrap()
        };
        let before = element(&rt, "103");
        assert!(before.rect[1] < element(&rt, "104").rect[1]);
        assert_eq!(before.text.as_deref(), Some("Old"));
        send(&mut rt, vec![title(103, "New")]);
        advance(&mut rt, 2);
        assert_eq!(element(&rt, "103").text.as_deref(), Some("New"));
        rows.swap(0, 1);
        send(&mut rt, vec![window("#eeeeee"), list(&rows)]);
        advance(&mut rt, 90);
        let after = element(&rt, "103");
        let other = element(&rt, "104");
        assert!(
            after.rect[1] > other.rect[1],
            "{:?} and {:?}, initially {:?}",
            after.rect,
            other.rect,
            before.rect
        );
        assert_ne!(before.text_color, after.text_color);
        assert_eq!(after.text.as_deref(), Some("New"));
    }

    #[test]
    fn menu_motion_does_not_override_keyboard_navigation() {
        let row = item(
            2,
            &[
                ("class", "new-menu-row"),
                ("events", "mouseenter mouseleave click"),
                ("width", "120"),
                ("height", "32"),
            ],
            &[],
        );
        let mut rt = scene(
            vec![
                item(0, &[], &[1]),
                item(1, &[("layer", "1"), ("hidden", "1")], &[2]),
                row,
            ],
            false,
        );
        rt.pointer_move(20., 10.);
        change(&mut rt, vec![item(1, &[("layer", "1")], &[2])]);
        advance(&mut rt, 40);
        assert!(rt.state.pointed_row.is_none());
        let (x, y) = rt.find("2").unwrap();
        rt.pointer_move(x, y);
        advance(&mut rt, 1);
        assert_eq!(rt.state.pointed_row, Some(2));
        rt.state.pointed_row = None;
        advance(&mut rt, 40);
        assert!(rt.state.pointed_row.is_none());
        rt.pointer_move(x + 1., y);
        advance(&mut rt, 1);
        assert_eq!(rt.state.pointed_row, Some(2));
    }

    #[test]
    fn panel_appears_and_exits_without_restarting_on_edits() {
        let layer = || item(1, &[("layer", "1")], &[2]);
        let hidden = || item(1, &[("layer", "1"), ("hidden", "1")], &[2]);
        let panel = || {
            item(
                2,
                &[
                    ("class", "te-popover"),
                    ("panel", "1"),
                    ("width", "200"),
                    ("height", "140"),
                ],
                &[],
            )
        };
        for reduced in [false, true] {
            let mut rt = scene(vec![item(0, &[], &[1]), hidden(), panel()], reduced);
            assert!(rt.find("2").is_none());
            change(&mut rt, vec![layer()]);
            let alpha = rt.presented("2").unwrap().1;
            assert!(alpha > 0. && alpha < 1., "enter {alpha}");
            assert!(!rt.state.moves(&Patch {
                put: vec![panel()],
                drop: vec![]
            }));
            advance(&mut rt, 80);
            assert_eq!(rt.presented("2").unwrap().1, 1.);
            change(&mut rt, vec![hidden()]);
            let alpha = rt.presented("2").unwrap().1;
            assert!(alpha > 0. && alpha < 1., "exit {alpha}");
            advance(&mut rt, 80);
            assert!(rt.presented("2").is_none());
        }
    }

    // Each surface's motion: the scale and rise it opens from, the origin it
    // opens about, how long the open takes, the scale and rise it closes to, and the
    // `*_EXIT_MS` after which the shell takes its view away.
    struct Rule {
        class: &'static str,
        pivot: Option<&'static str>,
        from: (f32, f32),
        origin: (f32, f32),
        open_ms: f32,
        to: (f32, f32),
        exit_ms: f32,
    }
    const RULES: &[Rule] = &[
        Rule {
            class: "palette",
            pivot: None,
            from: (0.96, 0.),
            origin: (0.5, 0.),
            open_ms: 200.,
            to: (1., 0.),
            exit_ms: 120.,
        },
        Rule {
            class: "palette command-palette",
            pivot: Some("0.5 0.5"),
            from: (0.975, -4.),
            origin: (0.5, 0.5),
            open_ms: 190.,
            to: (1., 0.),
            exit_ms: 120.,
        },
        Rule {
            class: "palette command-palette address-palette",
            pivot: Some("0 0"),
            from: (0.975, -4.),
            origin: (0., 0.),
            open_ms: 190.,
            to: (1., 0.),
            exit_ms: 120.,
        },
        Rule {
            class: "palette settings",
            pivot: None,
            from: (0.96, 0.),
            origin: (0.5, 0.5),
            open_ms: 200.,
            to: (1., 0.),
            exit_ms: 120.,
        },
        Rule {
            class: "site-popover",
            pivot: Some("0.25 -0.14"),
            from: (0.94, 0.),
            origin: (0.25, -0.14),
            open_ms: 220.,
            to: (0.965, 0.),
            exit_ms: 150.,
        },
        Rule {
            class: "icon-picker",
            pivot: None,
            from: (0.9, 0.),
            origin: (0.06, 0.5),
            open_ms: 220.,
            to: (0.95, 0.),
            exit_ms: 150.,
        },
        Rule {
            class: "new-menu",
            pivot: Some("0.9 1.08"),
            from: (0.94, 0.),
            origin: (0.9, 1.08),
            open_ms: 220.,
            to: (0.965, 0.),
            exit_ms: 150.,
        },
        Rule {
            class: "bark-menu",
            pivot: Some("1 0.5"),
            from: (0.975, 0.),
            origin: (1., 0.5),
            open_ms: 160.,
            to: (1., 0.),
            exit_ms: 150.,
        },
        Rule {
            class: "dl-card",
            pivot: None,
            from: (0.94, 6.),
            origin: (0.07, 1.22),
            open_ms: 220.,
            to: (0.96, 6.),
            exit_ms: 160.,
        },
        Rule {
            class: "te-popover",
            pivot: None,
            from: (0.96, 6.),
            origin: (0.2, 1.),
            open_ms: 220.,
            to: (0.96, 6.),
            exit_ms: 150.,
        },
        Rule {
            class: "find-bar",
            pivot: None,
            from: (0.97, -6.),
            origin: (0.5, 0.),
            open_ms: 200.,
            to: (0.98, -4.),
            exit_ms: 130.,
        },
        Rule {
            class: "peek-card",
            pivot: None,
            from: (0.98, 12.),
            origin: (0.5, 0.5),
            open_ms: 220.,
            to: (1., 0.),
            exit_ms: 150.,
        },
        Rule {
            class: "arc-sheet",
            pivot: None,
            from: (0.965, 16.),
            origin: (0.5, 0.5),
            open_ms: 380.,
            to: (0.985, 6.),
            exit_ms: 170.,
        },
    ];
    const REST: [f32; 4] = [60., 70., 200., 100.];

    fn surface(rule: &Rule, reduced: bool) -> (Runtime<Tree>, impl Fn(bool) -> Vec<Item>) {
        let layer = |open: bool| {
            let mut attrs = vec![("layer", "1")];
            if !open {
                attrs.push(("hidden", "1"))
            }
            vec![item(1, &attrs, &[2])]
        };
        let mut attrs = vec![
            ("class", rule.class),
            ("panel", "1"),
            ("absolute", "1"),
            ("left", "60"),
            ("top", "70"),
            ("width", "200"),
            ("height", "100"),
        ];
        if let Some(pivot) = rule.pivot {
            attrs.push(("pivot", pivot))
        }
        let mut put = vec![item(0, &[], &[1]), item(2, &attrs, &[])];
        put.extend(layer(false));
        (scene(put, reduced), layer)
    }

    // The pose a drawn rectangle is in: its scale, and how far the point it scales about
    // sits from where that point rests.
    fn pose_of(rect: [f32; 4], origin: (f32, f32)) -> (f32, f32, f32) {
        let at = |r: [f32; 4]| (r[0] + origin.0 * r[2], r[1] + origin.1 * r[3]);
        let (x, y) = at(rect);
        let (rx, ry) = at(REST);
        (rect[2] / REST[2], x - rx, y - ry)
    }

    #[test]
    fn every_surface_opens_from_where_it_hangs_and_closes_in_time() {
        for rule in RULES {
            let (mut rt, layer) = surface(rule, false);
            assert!(shown(&rt, "2").is_none(), "{}", rule.class);
            send(&mut rt, layer(true));
            advance(&mut rt, 1);
            let first = shown(&rt, "2").unwrap();
            let (scale, dx, dy) = pose_of(first.rect, rule.origin);
            // One frame in, it has left its CSS pose by a few hundredths of the way.
            let gone = (scale - rule.from.0) / (1. - rule.from.0);
            assert!((0. ..0.12).contains(&gone), "{} opens at {scale}", rule.class);
            assert!(dx.abs() < 0.01, "{} drifts {dx} sideways", rule.class);
            let rise = rule.from.1 * (1. - gone);
            assert!((dy - rise).abs() < 0.3, "{} rises {dy}, not {rise}", rule.class);
            assert!(first.opacity < 0.12, "{} starts at {}", rule.class, first.opacity);
            advance(&mut rt, frames(rule.open_ms) - 1);
            let open = shown(&rt, "2").unwrap();
            assert!(open.opacity > 0.99, "{} is {} open", rule.class, open.opacity);
            let (scale, _, dy) = pose_of(open.rect, rule.origin);
            assert!(
                (scale - 1.).abs() < 0.002 && dy.abs() < 0.2,
                "{} rests at {scale}, {dy}",
                rule.class
            );
            advance(&mut rt, 90);
            assert_eq!(shown(&rt, "2").unwrap().rect, REST, "{}", rule.class);

            send(&mut rt, layer(false));
            advance(&mut rt, frames(rule.exit_ms / 2.));
            let (rect, alpha) = rt.presented("2").unwrap();
            assert!(alpha > 0. && alpha < 0.5, "{} leaves at {alpha}", rule.class);
            let (scale, dx, dy) = pose_of(rect, rule.origin);
            let gone = 1. - alpha;
            let (to, sink) = (1. - (1. - rule.to.0) * gone, rule.to.1 * gone);
            assert!(
                (scale - to).abs() < 0.002 && dx.abs() < 0.01 && (dy - sink).abs() < 0.3,
                "{} leaves at {scale}, {dx}, {dy}, not {to}, {sink}",
                rule.class
            );
            advance(&mut rt, frames(rule.exit_ms) - frames(rule.exit_ms / 2.));
            let left = rt.presented("2").map_or(0., |(_, alpha)| alpha);
            assert!(left < 0.02, "{} is {left} when its view goes", rule.class);
        }
    }

    #[test]
    fn reduce_motion_fades_surfaces_in_place() {
        for rule in RULES {
            let (mut rt, layer) = surface(rule, true);
            send(&mut rt, layer(true));
            let mut faded = false;
            for _ in 0..frames(240.) {
                advance(&mut rt, 1);
                let part = shown(&rt, "2").unwrap();
                assert_eq!(part.rect, REST, "{} travels", rule.class);
                faded |= part.opacity > 0.2 && part.opacity < 0.8;
            }
            // Peek alone is `transition: none` under `prefers-reduced-motion`.
            assert_eq!(faded, rule.class != "peek-card", "{}", rule.class);
            assert_eq!(shown(&rt, "2").unwrap().opacity, 1., "{}", rule.class);
            send(&mut rt, layer(false));
            advance(&mut rt, frames(rule.exit_ms));
            // Rune's own fade under Reduce Motion is 180ms whatever the spring, so the
            // shortest exits lose its tail. AppKit fades a closing palette layer itself.
            if let Some((rect, alpha)) = rt.presented("2")
                && !rule.class.starts_with("palette")
            {
                assert_eq!(rect, REST, "{} travels out", rule.class);
                assert!(alpha < 0.2, "{} is {alpha} when its view goes", rule.class);
            }
        }
    }

    #[test]
    fn a_still_patch_in_the_same_frame_does_not_stop_a_surface_opening() {
        let (mut rt, layer) = surface(&RULES[0], false);
        let label = |name: &str| {
            let mut label = item(3, &[], &[]);
            label.text = Some(name.into());
            vec![item(0, &[], &[1, 3]), label]
        };
        // A title lands before the open in one frame, and after it in the next.
        send(&mut rt, label("Old"));
        send(&mut rt, layer(true));
        advance(&mut rt, 3);
        let early = shown(&rt, "2").unwrap().opacity;
        assert!(early > 0. && early < 1., "opens at {early}");
        send(&mut rt, label("New"));
        advance(&mut rt, 3);
        let later = shown(&rt, "2").unwrap().opacity;
        assert!(later > early && later < 1., "a still patch landed it at {later}");
        // What a still frame mounts is whole in that frame.
        advance(&mut rt, 90);
        let (mut rt, layer) = surface(&RULES[0], false);
        send(&mut rt, layer(true));
        advance(&mut rt, 90);
        let mut wider = item(2, &[("class", "palette"), ("panel", "1"), ("absolute", "1")], &[3]);
        for (key, value) in [("left", "20"), ("top", "30"), ("width", "260"), ("height", "140")] {
            wider.attrs.insert(key.into(), value.into());
        }
        let mut row = item(3, &[("height", "20")], &[]);
        row.text = Some("Result".into());
        send(&mut rt, vec![wider, row]);
        advance(&mut rt, 1);
        assert_eq!(shown(&rt, "2").unwrap().rect, [20., 30., 260., 140.]);
        assert_eq!(shown(&rt, "3").unwrap().opacity, 1.);
    }

    #[test]
    fn a_surface_drawn_at_launch_is_whole_in_its_first_frame() {
        for rule in RULES {
            let mut attrs = vec![
                ("class", rule.class),
                ("panel", "1"),
                ("absolute", "1"),
                ("left", "60"),
                ("top", "70"),
                ("width", "200"),
                ("height", "100"),
            ];
            if let Some(pivot) = rule.pivot {
                attrs.push(("pivot", pivot))
            }
            let mut tree = Tree::default();
            tree.receive(Patch {
                put: vec![
                    item(0, &[], &[1]),
                    item(1, &[("layer", "1")], &[2]),
                    item(2, &attrs, &[]),
                ],
                drop: vec![],
            });
            let mut rt = Runtime::new(tree, crate::view, (320., 240.), Env::new(true, 2.));
            rt.poll = Some(super::poll);
            rt.frame(0.);
            let part = shown(&rt, "2").unwrap();
            assert_eq!((part.rect, part.opacity), (REST, 1.), "{}", rule.class);
        }
    }

    #[test]
    fn little_arc_replays_confirmations_and_rests_without_rays() {
        for reduced in [false, true] {
            let parent = |key| item(1, &[("class", "little-arc-said")], &[key]);
            let toast = |id| item(id, &[("class", "little-arc-toast"), ("height", "26")], &[4]);
            let mut rt = scene(
                vec![
                    item(0, &[], &[1]),
                    parent(2),
                    toast(2),
                    item(4, &[("class", "spark")], &[]),
                ],
                reduced,
            );
            change(&mut rt, vec![parent(3), toast(3)]);
            let opacity = rt.presented("3").unwrap().1;
            assert!(opacity > 0. && opacity < 1., "replay {opacity}");
            if reduced {
                assert!(rt.presented("rays").is_none());
            } else {
                advance(&mut rt, 10);
                assert!(rt.presented("rays").unwrap().1 > 0.);
                advance(&mut rt, 90);
                assert_eq!(rt.presented("rays").unwrap().1, 0.);
            }
        }
    }

    #[test]
    fn little_arc_toast_springs_past_its_place_as_the_title_gives_way() {
        let site = |saying: bool| {
            let hidden = |on: bool, class: &'static str, children: &[u64]| {
                let mut part = item(children[0] - 1, &[("class", class)], children);
                if on {
                    part.attrs.insert("hidden".into(), "1".into());
                }
                part
            };
            vec![
                hidden(saying, "little-arc-page", &[3]),
                hidden(!saying, "little-arc-said", &[5]),
            ]
        };
        let mut put = vec![
            item(0, &[], &[1]),
            item(1, &[("axis", "row"), ("height", "40")], &[2, 4]),
            item(3, &[("width", "120"), ("height", "20")], &[]),
            item(
                5,
                &[("class", "little-arc-toast"), ("width", "120"), ("height", "26")],
                &[],
            ),
        ];
        put.extend(site(false));
        let mut rt = scene(put, false);
        assert!(shown(&rt, "5").is_none());
        send(&mut rt, site(true));
        advance(&mut rt, 1);
        let rest = shown(&rt, "5").unwrap().target;
        let (mut low, mut high) = (1f32, 1f32);
        for _ in 0..frames(480.) {
            let toast = shown(&rt, "5").unwrap();
            low = low.min(toast.rect[2] / rest[2]);
            high = high.max(toast.rect[2] / rest[2]);
            // The title fades out under it over 140ms and is gone from the tree.
            if let Some((_, alpha)) = rt.presented("2") {
                assert!(alpha < 1., "the title stays at {alpha}");
            }
            advance(&mut rt, 1);
        }
        // `--spring` carries the 0.92 start a sixth of the way past 1.
        assert!((0.92..0.93).contains(&low), "starts at {low}");
        assert!((1.008..1.02).contains(&high), "peaks at {high}");
        assert!(rt.presented("2").is_none());
        advance(&mut rt, 90);
        assert_eq!(shown(&rt, "5").unwrap().rect, rest);
    }

    #[test]
    fn hover_fades_in_and_out_as_the_web_s_controls_do() {
        let mut rt = scene(
            vec![
                item(0, &[], &[1]),
                item(1, &[("hover", "#ff0000"), ("width", "100"), ("height", "30")], &[]),
            ],
            false,
        );
        let hover = |rt: &Runtime<Tree>| shown(rt, "1").unwrap().hover;
        let (x, y) = rt.find("1").unwrap();
        rt.pointer_move(x, y);
        advance(&mut rt, frames(60.));
        assert!((0.3..0.95).contains(&hover(&rt)), "in at {}", hover(&rt));
        advance(&mut rt, frames(70.));
        assert_eq!(hover(&rt), 1.);
        rt.pointer_move(x, y + 100.);
        advance(&mut rt, frames(60.));
        assert!((0.05..0.7).contains(&hover(&rt)), "out at {}", hover(&rt));
        advance(&mut rt, frames(70.));
        assert_eq!(hover(&rt), 0.);
    }

    #[test]
    fn a_part_takes_its_group_fill_while_the_pointer_is_on_the_group_above_it() {
        let mut rt = scene(
            vec![
                item(0, &[], &[1]),
                item(1, &[("hoverGroup", "1"), ("width", "100"), ("height", "30")], &[2]),
                item(
                    2,
                    &[("groupFill", "#ff0000"), ("width", "20"), ("height", "20"), ("radius", "10")],
                    &[],
                ),
            ],
            false,
        );
        let wash = |rt: &Runtime<Tree>| shown(rt, "2-group-fill").unwrap();
        assert_eq!(wash(&rt).opacity, 0.);
        assert_eq!(wash(&rt).rect, shown(&rt, "2").unwrap().rect);
        let (x, y) = rt.find("1").unwrap();
        rt.pointer_move(x, y);
        advance(&mut rt, frames(400.));
        assert_eq!(wash(&rt).opacity, 1.);
        rt.pointer_move(x, y + 100.);
        advance(&mut rt, frames(400.));
        assert_eq!(wash(&rt).opacity, 0.);
    }

    #[test]
    fn a_loading_favicon_pulses_from_whole_to_a_third_and_back_in_two_seconds() {
        let favicon = || item(2, &[("pulse", "1"), ("width", "16"), ("height", "16")], &[]);
        for reduced in [false, true] {
            let mut rt = scene(vec![item(0, &[], &[1]), item(1, &[], &[])], reduced);
            send(&mut rt, vec![item(1, &[], &[2]), favicon()]);
            advance(&mut rt, 1);
            let mut seen = vec![];
            for _ in 0..frames(2000.) {
                seen.push(shown(&rt, "2").unwrap().opacity);
                advance(&mut rt, 1);
            }
            if reduced {
                assert!(seen.iter().all(|&o| o == 1.));
                continue;
            }
            assert!(seen[0] > 0.99, "starts at {}", seen[0]);
            let dip = seen[frames(1000.)];
            assert!((0.35..0.36).contains(&dip), "dips to {dip}");
            assert!(seen.iter().all(|&o| o >= 0.35));
            assert!(shown(&rt, "2").unwrap().opacity > 0.99);
        }
    }

    #[test]
    fn a_check_pops_past_its_size_and_settles_in_480ms() {
        let mut rt = scene(vec![item(0, &[], &[1]), item(1, &[], &[])], false);
        let check = item(2, &[("confirm", "1"), ("width", "16"), ("height", "16")], &[]);
        send(&mut rt, vec![item(1, &[], &[2]), check]);
        advance(&mut rt, 1);
        let at = |rt: &mut Runtime<Tree>, ms: f32| {
            advance(rt, frames(ms));
            let glyph = shown(rt, "2").unwrap();
            (glyph.scale, glyph.opacity)
        };
        let (scale, opacity) = at(&mut rt, 0.);
        assert!(scale < 0.35 && opacity < 0.1, "starts at {scale}, {opacity}");
        let (scale, opacity) = at(&mut rt, 120.);
        assert!((1.2..1.23).contains(&scale) && opacity > 0.99, "peaks at {scale}, {opacity}");
        assert!((0.92..0.95).contains(&at(&mut rt, 120.).0));
        assert!((1.01..1.03).contains(&at(&mut rt, 120.).0));
        assert_eq!(at(&mut rt, 130.), (1., 1.));
    }

    #[test]
    fn a_reload_arrow_drawn_anew_turns_once_round() {
        let turn = |rt: &Runtime<Tree>| rt.presented_pose("2").unwrap().rotation();
        let arrow = |id| item(id, &[("reload", "1"), ("width", "16"), ("height", "16")], &[]);
        for reduced in [false, true] {
            let mut rt = scene(vec![item(0, &[], &[1]), item(1, &[], &[2]), arrow(2)], reduced);
            // The arrow that was there when the window opened is upright and still.
            assert_eq!(turn(&rt), 0.);
            let again = Patch {
                put: vec![item(1, &[], &[3]), arrow(3)],
                drop: vec![2],
            };
            rt.update(move |tree, _| tree.receive(again));
            advance(&mut rt, 2);
            let turn = |rt: &Runtime<Tree>| rt.presented_pose("3").unwrap().rotation();
            if reduced {
                assert_eq!(turn(&rt), 0.);
                continue;
            }
            let start = turn(&rt);
            assert!(start < -6., "starts {start} round");
            advance(&mut rt, frames(120.));
            let quick = turn(&rt);
            // `--ease-out` is three quarters of the way there a fifth of the way in.
            assert!((-2.2..-0.8).contains(&quick), "{quick} after 120ms");
            advance(&mut rt, frames(520.));
            assert_eq!(turn(&rt), 0.);
            assert!(rt.state.turning.is_empty());
        }
    }

    #[test]
    fn a_card_drawn_anew_tilts_in_and_settles_upright() {
        let card = |id| item(id, &[("tilt", "-3"), ("width", "200"), ("height", "100")], &[]);
        for reduced in [false, true] {
            let mut rt = scene(vec![item(0, &[], &[1]), item(1, &[], &[])], reduced);
            send(&mut rt, vec![item(1, &[], &[2]), card(2)]);
            let turn = |rt: &Runtime<Tree>| rt.presented_pose("2").unwrap().rotation().to_degrees();
            let mut seen = vec![];
            for _ in 0..frames(900.) {
                advance(&mut rt, 1);
                seen.push(turn(&rt));
            }
            if reduced {
                assert!(seen.iter().all(|&turn| turn == 0.), "{seen:?}");
                continue;
            }
            // Drawn turned, then through the frames between, and upright once the spring is done.
            assert!(seen.iter().any(|&turn| (-3.01..-1.).contains(&turn)), "{seen:?}");
            assert!(seen.last().unwrap().abs() < 0.01, "{seen:?}");
            assert!(rt.state.turning.is_empty());
        }
    }

    #[test]
    fn a_hearts_arrow_plays_once_as_it_is_drawn_and_again_under_the_pointer() {
        let card = || item(2, &[("leans", "1"), ("width", "200"), ("height", "56")], &[3]);
        let arrow = || item(3, &[("bob", "0.11"), ("width", "16"), ("height", "26")], &[]);
        for reduced in [false, true] {
            let mut rt = scene(vec![item(0, &[], &[1]), item(1, &[], &[])], reduced);
            send(&mut rt, vec![item(1, &[], &[2]), card(), arrow()]);
            advance(&mut rt, 1);
            let top = |rt: &Runtime<Tree>| shown(rt, "3").unwrap().rect[1];
            let rest = top(&rt);
            let mut once = vec![];
            for _ in 0..frames(2600.) {
                advance(&mut rt, 1);
                once.push(top(&rt) - rest);
            }
            if reduced {
                assert!(once.iter().all(|&moved| moved == 0.), "{once:?}");
                continue;
            }
            // It lifts a little, dips most of 0.11 of its 26 points, and is home and still at the end.
            let (lift, dip) = once.iter().fold((0f32, 0f32), |(lo, hi), &y| (lo.min(y), hi.max(y)));
            assert!((-2. ..-1.).contains(&lift) && (2.5..3.).contains(&dip), "{lift} {dip}");
            assert!(once.last().unwrap().abs() < 0.01, "{once:?}");
            assert!(rt.state.bobbing.is_empty());
            // The pointer on its card sets it going again.
            let [x, y, w, h] = shown(&rt, "2").unwrap().rect;
            rt.pointer_move(x + w / 2., y + h / 2.);
            let mut hovered = vec![];
            for _ in 0..frames(1000.) {
                advance(&mut rt, 1);
                hovered.push(top(&rt) - rest);
            }
            assert!(hovered.iter().any(|&moved| moved > 1.), "{hovered:?}");
        }
    }

    #[test]
    fn a_reload_arrow_turns_while_patches_stream_in_every_frame() {
        let arrow = |id| item(id, &[("reload", "1"), ("width", "16"), ("height", "16")], &[]);
        let mut rt = scene(vec![item(0, &[], &[1]), item(1, &[], &[2]), arrow(2)], false);
        let again = Patch {
            put: vec![item(1, &[], &[3]), arrow(3)],
            drop: vec![2],
        };
        rt.update(move |tree, _| tree.receive(again));
        let mut turns = vec![];
        for frame in 0..frames(700.) {
            let tick = frame.to_string();
            send(&mut rt, vec![item(4, &[("title", &tick)], &[])]);
            advance(&mut rt, 1);
            turns.push(rt.presented_pose("3").unwrap().rotation());
        }
        // Round from a full turn back, through the frames between, rather than at once.
        assert!(turns.iter().any(|turn| (-6. ..-0.5).contains(turn)), "{turns:?}");
        assert_eq!(*turns.last().unwrap(), 0.);
        assert!(rt.state.turning.is_empty());
    }

    #[test]
    fn a_reload_arrow_leans_under_the_pointer_and_eases_back_from_wherever_it_got() {
        let button = || item(2, &[("leans", "1"), ("width", "28"), ("height", "28")], &[3]);
        let arrow = || {
            item(
                3,
                &[("glyph", "icon-reload"), ("hoverTurn", "40"), ("width", "16"), ("height", "16")],
                &[],
            )
        };
        for reduced in [false, true] {
            let parts = vec![item(0, &[], &[1]), item(1, &[], &[2]), button(), arrow()];
            let mut rt = scene(parts, reduced);
            rt.update(|tree, _| tree.images = Some(super::super::ImageCache::new(std::sync::Arc::new(|| {}))));
            advance(&mut rt, 2);
            let lean = |rt: &Runtime<Tree>| {
                rt.presented_pose("lean")
                    .map_or(0., |pose| pose.rotation().to_degrees())
            };
            assert_eq!(lean(&rt), 0.);
            // On the button's edge, off the arrow itself: the whole button leans it.
            let [x, y, w, h] = shown(&rt, "2").unwrap().rect;
            rt.pointer_move(x + w - 2., y + h - 2.);
            let mut seen = vec![];
            for _ in 0..frames(120.) {
                advance(&mut rt, 1);
                seen.push(lean(&rt));
            }
            if reduced {
                assert!(seen.iter().all(|&turn| turn == 0.), "{seen:?}");
                continue;
            }
            // Through the frames between, not at once, and most of the way there by halfway.
            assert!(seen.iter().any(|&turn| (1. ..30.).contains(&turn)), "{seen:?}");
            assert!(seen.windows(2).all(|pair| pair[1] >= pair[0]), "{seen:?}");
            let midway = *seen.last().unwrap();
            assert!((25. ..40.).contains(&midway), "{midway} at 120ms");
            // Left mid-turn, it goes back from where it is rather than jumping.
            rt.pointer_move(300., 230.);
            advance(&mut rt, 1);
            let back = lean(&rt);
            assert!((midway - 8. ..=midway).contains(&back), "{back} after leaving at {midway}");
            advance(&mut rt, frames(260.));
            assert_eq!(lean(&rt), 0.);
            // And all the way over, given the time.
            rt.pointer_move(x + w / 2., y + h / 2.);
            advance(&mut rt, frames(260.));
            assert!((lean(&rt) - 40.).abs() < 0.01, "{}", lean(&rt));
        }
    }

    #[test]
    fn the_plus_turns_to_a_cross_a_little_past_and_back() {
        let plus = |turn| item(2, &[("turn", turn), ("width", "16"), ("height", "16")], &[]);
        for reduced in [false, true] {
            let mut rt = scene(vec![item(0, &[], &[1]), item(1, &[], &[2]), plus("0")], reduced);
            let turn = |rt: &Runtime<Tree>| rt.presented_pose("2").unwrap().rotation().to_degrees();
            send(&mut rt, vec![plus("135")]);
            let mut peak = 0f32;
            for frame in 0..frames(320.) {
                advance(&mut rt, 1);
                peak = peak.max(turn(&rt));
                if reduced {
                    assert_eq!(turn(&rt), 135.);
                } else if frame == 3 {
                    assert!((1. ..100.).contains(&turn(&rt)), "{} at once", turn(&rt));
                }
            }
            if !reduced {
                assert!((137. ..150.).contains(&peak), "peaks at {peak}");
            }
            advance(&mut rt, 90);
            assert!((turn(&rt) - 135.).abs() < 0.01);
        }
    }

    #[test]
    fn a_part_that_times_its_shift_glides_inside_a_sheet_that_lands_at_once() {
        let indicator = |at: &str| {
            item(
                3,
                &[("width", "100"), ("height", "40"), ("shift", at), ("shiftMs", "230")],
                &[],
            )
        };
        for reduced in [false, true] {
            let mut rt = scene(
                vec![
                    item(0, &[], &[1]),
                    item(1, &[("layer", "1")], &[2]),
                    item(
                        2,
                        &[("class", "palette settings"), ("panel", "1"), ("width", "200")],
                        &[3],
                    ),
                    indicator("0 0"),
                ],
                reduced,
            );
            let top = |rt: &Runtime<Tree>| shown(rt, "3").unwrap().rect[1];
            let from = top(&rt);
            send(&mut rt, vec![indicator("0 84")]);
            advance(&mut rt, 3);
            let moved = top(&rt) - from;
            if reduced {
                assert_eq!(moved, 84.);
            } else {
                assert!(moved > 1. && moved < 83., "{moved} after three frames");
            }
            advance(&mut rt, frames(230.) - 3);
            assert!((top(&rt) - from - 84.).abs() < 0.3, "{} at 230ms", top(&rt) - from);
        }
    }

    #[test]
    fn a_settings_switch_slides_its_knob_inside_a_sheet_that_lands_at_once() {
        let switch = |on: bool| {
            item(
                3,
                &[
                    ("class", "settings-switch"),
                    ("axis", "row"),
                    ("width", "36"),
                    ("height", "21"),
                    ("justify", if on { "end" } else { "start" }),
                ],
                &[4],
            )
        };
        for reduced in [false, true] {
            let mut rt = scene(
                vec![
                    item(0, &[], &[1]),
                    item(1, &[("layer", "1")], &[2]),
                    item(
                        2,
                        &[("class", "palette settings"), ("panel", "1"), ("width", "200")],
                        &[3],
                    ),
                    switch(false),
                    item(4, &[("width", "15"), ("height", "15")], &[]),
                ],
                reduced,
            );
            let knob = |rt: &Runtime<Tree>| shown(rt, "4").unwrap().rect[0];
            let off = knob(&rt);
            send(&mut rt, vec![switch(true)]);
            advance(&mut rt, 6);
            let moving = knob(&rt) - off;
            if reduced {
                assert_eq!(moving, 21.);
            } else {
                assert!(moving > 1. && moving < 20., "{moving} after six frames");
            }
            advance(&mut rt, frames(200.) - 6);
            assert!((knob(&rt) - off - 21.).abs() < 0.3, "{} at 200ms", knob(&rt) - off);
        }
    }

    #[test]
    fn tabs_glide_to_a_new_arrangement_and_land_at_once_otherwise() {
        let list = |order: &[u64], glide: Option<&'static str>| {
            let mut list = item(1, &[("class", "tab-scroll")], order);
            if let Some(glide) = glide {
                list.attrs.insert("glide".into(), glide.into());
            }
            vec![list]
        };
        for reduced in [false, true] {
            let mut put = vec![item(0, &[], &[1])];
            put.extend(list(&[2, 3, 4], None));
            put.extend((2..5).map(|id| item(id, &[("class", "tab"), ("height", "36")], &[])));
            let mut rt = scene(put, reduced);
            let top = |rt: &Runtime<Tree>, key: &str| shown(rt, key).unwrap().rect[1];
            assert_eq!((top(&rt, "2"), top(&rt, "4")), (0., 72.));
            // A list redrawn in another order without the mark is somewhere else at once.
            send(&mut rt, list(&[4, 3, 2], None));
            advance(&mut rt, 1);
            assert_eq!((top(&rt, "2"), top(&rt, "4")), (72., 0.));
            send(&mut rt, list(&[2, 3, 4], Some("1")));
            advance(&mut rt, 6);
            if reduced {
                assert_eq!((top(&rt, "2"), top(&rt, "4")), (0., 72.));
                continue;
            }
            let (up, down) = (top(&rt, "2"), top(&rt, "4"));
            assert!(up > 4. && up < 68., "the row rising is at {up}");
            assert!((up + down - 72.).abs() < 0.01 && top(&rt, "3") == 36.);
            advance(&mut rt, frames(320.) - 6);
            assert!(top(&rt, "2") < 0.2, "{} at 320ms", top(&rt, "2"));
            // The same mark again is the same flush redrawn, not a new arrangement.
            send(&mut rt, list(&[4, 3, 2], Some("1")));
            advance(&mut rt, 1);
            assert_eq!(top(&rt, "2"), 72.);
        }
    }

    #[test]
    fn a_folder_folds_away_in_place_and_the_rows_below_follow_it() {
        let row = |id| item(id, &[("height", "36")], &[]);
        let body = |open: bool| {
            let mut body = item(3, &[("class", "pinned-folder-body")], &[4, 5]);
            if !open {
                body.attrs.insert("hidden".into(), "1".into());
            }
            body
        };
        // Shut, the folder still shows its open tab under its header.
        let shut = || Patch {
            put: vec![
                body(false),
                item(1, &[], &[2, 3, 7, 6]),
                item(7, &[("still", "1")], &[8]),
                row(8),
            ],
            drop: vec![],
        };
        let open = || Patch {
            put: vec![body(true), item(1, &[], &[2, 3, 6])],
            drop: vec![7, 8],
        };
        for reduced in [false, true] {
            let mut rt = scene(
                vec![
                    item(0, &[], &[1]),
                    item(1, &[], &[2, 3, 6]),
                    row(2),
                    body(true),
                    row(4),
                    row(5),
                    row(6),
                ],
                reduced,
            );
            let below = |rt: &Runtime<Tree>| shown(rt, "6").unwrap().rect[1];
            assert_eq!(below(&rt), 108.);
            rt.update(|tree, _| tree.receive(shut()));
            advance(&mut rt, 1);
            assert_eq!(shown(&rt, "8").unwrap().opacity, 1.);
            advance(&mut rt, 5);
            if reduced {
                assert_eq!(below(&rt), 72.);
                assert!(rt.presented("3").is_none());
            } else {
                let fading = rt.presented("3").unwrap().1;
                assert!(fading > 0. && fading < 1., "its rows are at {fading}");
                assert!(below(&rt) > 74. && below(&rt) < 106., "below is at {}", below(&rt));
                advance(&mut rt, frames(260.) - 6);
                assert!(below(&rt) < 72.2, "{} at 260ms", below(&rt));
            }
            advance(&mut rt, 60);
            assert!(rt.presented("3").is_none());
            rt.update(|tree, _| tree.receive(open()));
            advance(&mut rt, 6);
            assert!(rt.presented("8").is_none());
            if !reduced {
                let fading = rt.presented("3").unwrap().1;
                assert!(fading > 0. && fading < 1., "its rows return at {fading}");
                assert!(below(&rt) > 74. && below(&rt) < 106.);
            }
            advance(&mut rt, frames(300.));
            assert!((below(&rt) - 108.).abs() < 0.2);
        }
    }

    #[test]
    fn swiping_tracks_the_fingers_then_springs_to_the_neighbor() {
        let track = |p| {
            item(
                1,
                &[
                    ("class", "profile-track"),
                    ("span", "320"),
                    ("origin", "0"),
                    ("position", p),
                    ("grow", "1"),
                ],
                &[2, 3],
            )
        };
        let mut rt = scene(
            vec![
                item(0, &[], &[1]),
                track("0.25"),
                item(2, &[], &[]),
                item(3, &[("hidden", "1")], &[]),
            ],
            false,
        );
        let left = |rt: &Runtime<Tree>, id| rt.presented(id).unwrap().0[0];
        assert_eq!(left(&rt, "2"), -80.);
        assert_eq!(left(&rt, "3"), 240.);
        let mut land = track("1");
        land.attrs.insert("settle".into(), "1".into());
        change(&mut rt, vec![land]);
        assert!(left(&rt, "3") > 0. && left(&rt, "3") < 240.);
        advance(&mut rt, 90);
        assert_eq!(left(&rt, "3"), 0.);
    }

    #[test]
    fn a_part_that_resizes_glides_to_its_new_size_and_what_it_holds_lands_at_once() {
        let card = |width: &str, height: &str| {
            item(
                2,
                &[
                    ("panel", "1"),
                    ("absolute", "1"),
                    ("left", "8"),
                    ("top", "8"),
                    ("width", width),
                    ("height", height),
                    ("resize", "320"),
                ],
                &[3],
            )
        };
        let held = |width: &str| item(3, &[("still", "1"), ("width", width), ("height", "20")], &[]);
        for reduced in [false, true] {
            let mut rt = scene(
                vec![
                    item(0, &[], &[1]),
                    item(1, &[("layer", "1")], &[2]),
                    card("100", "60"),
                    held("40"),
                ],
                reduced,
            );
            let size = |rt: &Runtime<Tree>, key: &str| {
                let rect = shown(rt, key).unwrap().rect;
                (rect[2], rect[3])
            };
            assert_eq!(size(&rt, "2"), (100., 60.));
            change(&mut rt, vec![card("300", "200"), held("90")]);
            let (w, h) = size(&rt, "2");
            if reduced {
                assert_eq!((w, h), (300., 200.))
            } else {
                assert!(w > 100. && w < 300. && h > 60. && h < 200., "{w} by {h} after six frames");
            }
            assert_eq!(size(&rt, "3").0, 90.);
            // `width 320ms var(--ease-out)`: it is there when the CSS transition ends.
            advance(&mut rt, frames(320.) - 6);
            let (w, h) = size(&rt, "2");
            assert!((w - 300.).abs() < 0.5 && (h - 200.).abs() < 0.5, "{w} by {h} at 320ms");
        }
        // A patch that leaves its size alone starts nothing.
        let rt = scene(vec![item(0, &[], &[2]), card("100", "60"), held("40")], false);
        assert!(!rt.state.moves(&Patch { put: vec![card("100", "60")], drop: vec![] }));
    }

    #[test]
    fn progress_and_toggle_move_and_reverse_in_place() {
        let controls = |percent, mode| {
            vec![
                item(
                    2,
                    &[("progress", percent), ("width", "200"), ("height", "5")],
                    &[],
                ),
                item(
                    3,
                    &[("switch", mode), ("axis", "row"), ("height", "28")],
                    &[],
                ),
            ]
        };
        for reduced in [false, true] {
            let mut put = vec![
                item(0, &[], &[1]),
                item(1, &[("widget", "sidebar")], &[2, 3]),
            ];
            put.extend(controls("25", "off"));
            let mut rt = scene(put, reduced);
            let measure = |rt: &Runtime<Tree>| {
                (
                    rt.presented("progress-fill").unwrap().0[2],
                    rt.presented("switch-thumb").unwrap().0[0],
                )
            };
            let (width, x) = measure(&rt);
            assert_eq!(width, 50.);
            change(&mut rt, controls("75", "on"));
            let (w, y) = measure(&rt);
            if reduced {
                assert_eq!((w, y), (150., x + 12.))
            } else {
                assert!(
                    w > 50. && w < 150. && y > x && y < x + 12.,
                    "{w}, {x} to {y}"
                )
            }
            // `width 200ms var(--ease-out)`: the bar is there when the CSS transition ends.
            advance(&mut rt, frames(200.) - 6);
            assert!((measure(&rt).0 - 150.).abs() < 0.5, "{} at 200ms", measure(&rt).0);
            change(&mut rt, controls("25", "off"));
            advance(&mut rt, 90);
            assert_eq!(measure(&rt), (width, x));
        }
    }
}
