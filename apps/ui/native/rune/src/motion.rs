use super::contract::{cls, motion as m};
use super::{Item, Patch, Tree, rows};
use rune::{Effect, El, Spring, SpringPair, Transition, Vec2};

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
// How much a patch asks of the frame that draws it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(super) enum Pace {
    Still,
    // A `fades` part changed its fill, or a part its `scale`: `background-color 120ms`
    // and the scale's own spring, with everything else in the patch landing at once.
    Fades,
    // A profile slides in (`sliding_track`), with everything else in the patch landing at once.
    Slides,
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
        .rotate_motion(m::RELOAD)
}

// `tilt`: a part drawn anew is drawn turned that many degrees for a frame, and then settles upright
// on the spring Arc's updated card pops in on (stiffness 220, damping 16).
pub(super) fn tilted(el: El, degrees: f32, waiting: bool) -> El {
    el.rotate(if waiting { degrees.to_radians() } else { 0. })
        .rotate_motion(m::TILT)
}

// `hoverTurn`: a glyph that leans `turn` degrees while the pointer is on its `leans` part, and
// stands upright again when it leaves. It animates in a frame that lands the rest at once.
pub(super) fn lean(el: El, turn: Option<f32>) -> El {
    el.key("lean")
        .w_full()
        .h_full()
        .rotate(turn.unwrap_or(0.).to_radians())
        .rotate_motion(m::LEAN)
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

    // Rune supplies the live dimensions and arrow tip. The linked sheet owns both
    // poses, the response curves, and the timing relative to shell dismissal.
    fn surface(&self) -> Option<(Effect, Spring, Effect, Spring)> {
        let class = self.tokens("class");
        let surface = match self.attrs.get("surfaceMotion").map(String::as_str) {
            Some("sheet") => m::SHEET,
            Some("palette") => m::PALETTE,
            Some("scrim") => m::SCRIM,
            _ if class(cls::SITE_POPOVER) => m::SITE,
            _ if class(cls::ICON_PICKER) => m::PICKER,
            _ if class(cls::NEW_MENU) => m::NEW_MENU,
            _ if class(cls::FOLDER_PREVIEW) => m::FOLDER,
            _ if class(cls::BARK_MENU) || self.attrs.contains_key("actions") => m::MENU,
            _ if class(cls::DL_CARD) => m::DOWNLOADS,
            _ if class(cls::TE_POPOVER) => m::THEME,
            _ if class(cls::TE_PAGE_BLANK) => m::THEME_BLANK,
            _ if class(cls::FIND_BAR) => m::FIND,
            _ if class(cls::PEEK_CARD) => m::PEEK,
            _ if class(cls::PEEK_SCRIM) => m::PEEK_SCRIM,
            _ if class(cls::ARC_SHEET) => m::IMPORT_SHEET,
            _ if class(cls::ARC_SCRIM) => m::IMPORT_SCRIM,
            _ if class(cls::LITTLE_ARC_TOAST) => m::LITTLE_TOAST,
            _ if class(cls::LITTLE_ARC_PAGE) => m::LITTLE_PAGE,
            _ if class(cls::LITTLE_ARC_SAID) => m::LITTLE_SAID,
            _ if self.attrs.contains_key("panel") => m::PALETTE,
            _ => return None,
        };
        let number = |key: &str| self.attrs.get(key).and_then(|v| v.parse::<f32>().ok());
        let mut at = surface.at;
        if surface.pivot {
            let input = self.attrs.get("pivot").map(String::as_str);
            if let Some(row) = rows::attr::<f32, 2>(super::contract::rows::PIVOT, input) {
                at = row.all().into();
            }
        }
        if surface.offset.0 != 0. {
            at.0 += surface.offset.0 / number("width").unwrap_or(1.).max(1.);
        }
        if surface.offset.1 != 0. {
            at.1 += surface.offset.1 / number("height").unwrap_or(1.).max(1.);
        }
        let rise = if surface.rise { number("rise").unwrap_or(0.) } else { 0. };
        let effect = |p: m::Pose| Effect {
            opacity: p.opacity,
            ..pose(p.scale, at, p.y - (1. - p.scale) * rise)
        };
        Some((effect(surface.from), surface.enter, effect(surface.to), surface.exit))
    }

    pub(super) fn with_motion(&self, mut el: El, reduced: bool) -> El {
        let class = self.tokens("class");
        // The page card follows the pointer directly, then glides into the proposed pane.
        // Leave the snapshot mounted so the same decoded image rides the spring.
        if class(cls::SPLIT_DROP_CARD) {
            if reduced {
                return el.instant_changes();
            }
            return if self.attrs.contains_key("settle") {
                el.animated_changes().motion(m::GLIDE)
            } else {
                el.rotate(-2.5_f32.to_radians()).instant_changes()
            };
        }
        if self.tag == "root" {
            el = el.hover_motion_within(m::HOVER, m::HOVER);
        }
        if !reduced {
            if self.attrs.contains_key("confirm") {
                el = el.sequence(rune::Sequence::new(m::CONFIRM));
            }
            if self.attrs.contains_key("pulse") {
                el = el.looping(m::PULSE);
            }
        }
        // `.new-button.open .icon`: `transform 320ms cubic-bezier(0.34, 1.56, 0.64, 1)`, which
        // a spring 0.6 as long with a quarter bounce follows. Reduce Motion lands the turn.
        if let Some(degrees) = self.attrs.get("turn").and_then(|v| v.parse::<f32>().ok()) {
            el = el
                .rotate(degrees.to_radians())
                .rotate_motion(m::TURN);
            // It turns inside a sheet too, whose other changes land at once.
            if !reduced {
                el = el.animated_changes();
            }
        }
        // The title gives up space for Close immediately. Let the agent move across
        // that space in either direction, including inside the tab list's growth rows.
        if class(cls::TAB_AGENT) && !reduced {
            return el.animated_changes().animate_layout().motion(m::TAB_AGENT);
        }
        // A switch (`glidingSwitch`) glides its knob from end to end in 200ms, inside a sheet whose other
        // changes land at once, and not at all under Reduce Motion. A switch that arrives with its
        // section is there at once: only a flip moves.
        if self.attrs.contains_key("glidingSwitch") && !reduced {
            return el
                .transition(Transition::none())
                .animated_changes()
                .motion(m::TOGGLE);
        }
        if self.attrs.contains_key("glidingKnob") {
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
                    springs: m::FOLDS,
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
                    springs: SpringPair::new(m::SECTION_IN, m::SECTION_OUT),
                })
                .enter_delay(wait / 1000.)
                .instant_changes();
        }
        if self.attrs.contains_key("widget") {
            return el.animated_changes().motion(m::WIDGET);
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
            el.animated_changes().motion(Spring::new(ms * m::RESIZE, 0.))
        } else {
            el.instant_changes()
        }
    }
}
impl Tree {
    // The profiles' panes side by side on one strip, which alone moves: under the fingers, or on its
    // spring to the profile switched to. A pane that joins it mid-slide comes in beside the last.
    // Only the panes the slide passes are drawn, and at rest the shown one alone. The outgoing
    // profile stays mounted and inert until the strip has settled.
    pub(super) fn sliding_track(&self, item: &Item, env: super::DrawEnv) -> El {
        let number = |key: &str| item.attrs.get(key).and_then(|v| v.parse::<f32>().ok());
        let hidden = |key| self.nodes.get(&key).is_some_and(|n| n.attrs.contains_key("hidden"));
        let span = number("span").filter(|_| !env.reduced_motion);
        let origin = number("origin").unwrap_or_default();
        let position = span.map_or(0., |_| number("position").unwrap_or(origin));
        let listed = item.attrs.get("panes");
        let place = |i: usize, key: u64| {
            if span.is_none() {
                return (!hidden(key)).then_some(0.);
            }
            if let Some(listed) = listed {
                return listed.split(' ').find_map(|pane| {
                    let (id, place) = pane.split_once(':')?;
                    (id.parse() == Ok(key)).then(|| place.parse().ok())?
                });
            }
            let i = i as f32;
            ((i - origin).abs() <= 1. && (i - origin) * (position - origin) >= 0.).then_some(i)
        };
        let span = span.unwrap_or_default();
        let settles = item.attrs.contains_key("settle");
        let mut strip = rune::col()
            .key("strip")
            .absolute(0., 0.)
            .w_full()
            .h_full()
            .offset(-position * span, 0.)
            .offset_motion(m::SWIPE)
            .animated_changes();
        for (i, &key) in item.children.iter().enumerate() {
            let Some(place) = place(i, key) else { continue };
            // It comes in whole: the travel is its entrance, with no fade over it.
            let mut pane = self.element(key, env).w_full().h_full().transition(Transition::none());
            if hidden(key) {
                pane = pane.inert();
            }
            if settles {
                pane = pane.instant_changes();
            }
            // On the strip's own spring, so the two cancel out should its places be numbered anew
            // in a frame that moves.
            strip = strip.child(
                rune::col()
                    .key(format!("pane-{key}"))
                    .absolute(0., 0.)
                    .w_full()
                    .h_full()
                    .offset(place * span, 0.)
                    .offset_motion(m::SWIPE)
                    .transition(Transition::none())
                    .child(pane),
            );
        }
        rune::col().clip_rounded(0.).child(strip)
    }

    // Animate changes to surface visibility and live controls. Typing, scroll
    // and high-frequency data patches must not restart presence or ease layout.
    pub(super) fn prepare_motion(&mut self, patch: &Patch) {
        // Core Animation fades the cover and a closing palette's last frame as one picture.
        let composited = patch.put.iter().any(|item| {
            item.class(cls::INTRO_LAYER)
                || item.class(cls::INTRO)
                || item.attrs.contains_key("pictureExit")
        });
        let pace = if composited {
            Pace::Still
        } else {
            self.pace(patch).max(self.moving.unwrap_or(Pace::Still))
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
        } else if patch
            .put
            .iter()
            .any(|next| next.class(cls::PROFILE_TRACK) && next.attrs.contains_key("settle"))
        {
            Pace::Slides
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
            // A row chosen raises its tile (`settings_player.rs`), whatever else the patch holds.
            if prev.is_some_and(|old| old.tokens("aria")("selected") != next.tokens("aria")("selected"))
                && self.settings.borrow().has_tile(next)
            {
                return true;
            }
            (next.attrs.contains_key("settle") && !next.class(cls::PROFILE_TRACK))
                // A grid that takes another number of columns, as the Favorites do as the sidebar
                // is sized, moves its tiles to their new rows rather than landing them there.
                || (next.attrs.contains_key("columns")
                    && prev.is_some_and(|old| old.attrs.get("columns") != next.attrs.get("columns")))
                || (next.attrs.contains_key("glidingSwitch")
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
        tree.bobbing.insert(id, now + m::BOB_DELAY + m::BOB_DURATION);
    }
    let playing = tree.bobbing.len();
    tree.bobbing.retain(|_, until| *until > now);
    let ended = tree.bobbing.len() < playing;
    if let Some(next) = tree.bobbing.values().copied().reduce(f64::min) {
        tx.wake_after(std::time::Duration::from_secs_f64((next - now).max(0.)));
    }
    tree.settings.get_mut().poll(now, tx);
    // A ring that has turned its rounds is drawn at rest. No wake is asked for that: a turning ring
    // draws frames of its own, and one that draws none has nothing to stop.
    let ringing = tree.rings.len();
    tree.rings
        .retain(|_, began| now - *began.get_or_insert(now) < super::metal::SHOW);
    let rested = tree.rings.len() < ringing;
    // The theme's texture, as a ring, draws its own frames while it flows, and is then drawn at rest.
    let settled = tree
        .flow
        .take_if(|began| now - *began.get_or_insert(now) >= super::texture::FLOW)
        .is_some();
    let rested = rested || settled;
    let turns = due > 0 || ended;
    tree.sliding = tree.moving == Some(Pace::Slides);
    match tree.moving.take() {
        Some(Pace::Glides) => {
            tx.animated();
            tx.motion(m::GLIDE)
        }
        Some(Pace::Unfolds) => {
            tx.animated();
            tx.motion(m::FOLDS.enter)
        }
        Some(Pace::Folds) => {
            tx.animated();
            tx.motion(m::FOLDS.exit)
        }
        Some(Pace::Moves) => tx.animated(),
        Some(Pace::Fades) => {
            tx.animated();
            tx.motion(Spring::NONE);
            tx.color_motion(m::TINT)
        }
        // An instant frame would land the turn, or the list's glide to the open row, at once. Its
        // layout and colours still snap.
        Some(Pace::Slides) => {
            tx.animated();
            tx.motion(Spring::NONE);
            tx.color_motion(Spring::NONE)
        }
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
        None => return revealed || rested,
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
            springs: SpringPair::new(m::TIP_IN, m::TIP_OUT),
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
    overlay.child(rays.key("rays").sequence(rune::Sequence::new(m::SPARK)))
}

/// What a part that flew in (`matched`) draws outside its box, which its flight would cut: it
/// fades in once the flight has landed (the tabs' glide, `GLIDE`).
pub(super) fn after_flight(el: El) -> El {
    el.transition(Transition {
        insertion: FADE,
        removal: Effect::IDENTITY,
        pop_layout: false,
        springs: SpringPair::new(m::AFTER_FLIGHT, Spring::NONE),
    })
    .enter_delay(m::FLIGHT_DELAY)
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
        springs: SpringPair::new(m::CARRY_IN, m::CARRY_OUT),
    });
    if reduced {
        return el.instant_changes();
    }
    el.scale(if tile { m::LIFT_TILE } else { m::LIFT_ROW })
        .scale_motion(m::LIFT)
        .animated_changes()
        .motion(m::MORPH)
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
            key: String::new(),
            parsed: None,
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
                ("events", "pointerenter pointerleave click"),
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
        // What names it in an assertion, and the class it has unless it declares its motion.
        class: &'static str,
        // The motion it declares (`surfaceMotion`), in place of a class.
        surface_motion: Option<&'static str>,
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
            surface_motion: Some("palette"),
            pivot: None,
            from: (0.96, 0.),
            origin: (0.5, 0.),
            open_ms: 200.,
            to: (1., 0.),
            exit_ms: 120.,
        },
        Rule {
            class: "palette settings",
            surface_motion: Some("sheet"),
            pivot: None,
            from: (0.96, 0.),
            origin: (0.5, 0.5),
            open_ms: 200.,
            to: (1., 0.),
            exit_ms: 120.,
        },
        Rule {
            class: "site-popover",
            surface_motion: None,
            pivot: Some("0.25 -0.14"),
            from: (0.92, 0.),
            origin: (0.25, -0.14),
            open_ms: 220.,
            to: (0.95, 0.),
            exit_ms: 150.,
        },
        Rule {
            class: "icon-picker",
            surface_motion: None,
            pivot: None,
            from: (0.9, 0.),
            origin: (0.06, 0.5),
            open_ms: 220.,
            to: (0.95, 0.),
            exit_ms: 150.,
        },
        Rule {
            class: "new-menu",
            surface_motion: None,
            pivot: Some("0.9 1.08"),
            from: (0.85, 0.),
            origin: (0.9, 1.08),
            open_ms: 260.,
            to: (0.9, 0.),
            exit_ms: 150.,
        },
        Rule {
            class: "bark-menu",
            surface_motion: None,
            pivot: None,
            from: (0.96, 0.),
            origin: (0., 0.),
            open_ms: 180.,
            to: (1., 0.),
            exit_ms: 150.,
        },
        Rule {
            class: "dl-card",
            surface_motion: None,
            pivot: None,
            from: (0.94, 6.),
            origin: (0.07, 1.22),
            open_ms: 220.,
            to: (0.96, 6.),
            exit_ms: 160.,
        },
        Rule {
            class: "te-popover",
            surface_motion: None,
            pivot: None,
            from: (0.96, 6.),
            origin: (0.2, 1.),
            open_ms: 220.,
            to: (0.96, 6.),
            exit_ms: 150.,
        },
        Rule {
            class: "find-bar",
            surface_motion: None,
            pivot: None,
            from: (0.97, -6.),
            origin: (0.5, 0.),
            open_ms: 200.,
            to: (0.98, -4.),
            exit_ms: 130.,
        },
        Rule {
            class: "peek-card",
            surface_motion: None,
            pivot: None,
            from: (0.98, 12.),
            origin: (0.5, 0.5),
            open_ms: 220.,
            to: (1., 0.),
            exit_ms: 150.,
        },
        Rule {
            class: "arc-sheet",
            surface_motion: None,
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
            match rule.surface_motion {
                Some(motion) => ("surfaceMotion", motion),
                None => ("class", rule.class),
            },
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
        let mut wider = item(2, &[("surfaceMotion", "palette"), ("panel", "1"), ("absolute", "1")], &[3]);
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
                        &[("surfaceMotion", "sheet"), ("panel", "1"), ("width", "200")],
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
                    ("glidingSwitch", "1"),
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
                        &[("surfaceMotion", "sheet"), ("panel", "1"), ("width", "200")],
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
    fn tab_agent_glides_as_the_close_button_takes_and_releases_room() {
        let row = &[("class", "tab"), ("axis", "row"), ("hot", "1"), ("width", "240"), ("height", "38")];
        let select = &[("class", "tab-select"), ("axis", "row"), ("grow", "1"), ("height", "38")];
        let agent = &[("class", "tab-agent"), ("width", "16"), ("height", "16")];
        let close = &[
            ("collapse", "4"), ("reveal", "1"), ("width", "24"), ("height", "24"), ("margin-right", "6"),
        ];
        for reduced in [false, true] {
            let mut rt = scene(
                vec![
                    item(0, &[], &[1]),
                    item(1, row, &[2, 5]),
                    item(2, select, &[3, 4]),
                    item(3, &[("grow", "1")], &[]),
                    item(4, agent, &[]),
                    item(5, close, &[]),
                ],
                reduced,
            );
            let orb = |rt: &Runtime<Tree>| shown(rt, "4").unwrap().rect[0];
            let rest = orb(&rt);
            for (over, x) in [(true, 50.), (false, 300.)] {
                rt.pointer_move(x, 15.);
                advance(&mut rt, 1);
                let width = shown(&rt, "5").unwrap().rect[2].round();
                assert_eq!(width, if over { 24. } else { 0. });
                advance(&mut rt, 4);
                let during = orb(&rt);
                advance(&mut rt, frames(200.) - 5);
                let end = orb(&rt);
                // Close takes 24 + 6 points in place of its collapsed margin of 4.
                let expected = if over { rest - 26. } else { rest };
                assert!((end - expected).abs() < 0.3, "from {rest} to {end}");
                if reduced {
                    assert_eq!(during, end);
                } else {
                    assert!(during > rest - 25. && during < rest - 1., "through {during} to {end}");
                }
            }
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
        send(&mut rt, vec![land]);
        advance(&mut rt, 6);
        assert!(left(&rt, "3") > 0. && left(&rt, "3") < 240.);
        advance(&mut rt, 90);
        assert_eq!(left(&rt, "3"), 0.);
    }

    #[test]
    fn a_switch_slides_the_next_pane_in_beside_the_last_and_turns_back_mid_way() {
        let track = |attrs: &[(&str, &str)]| {
            let mut all = vec![("class", "profile-track"), ("grow", "1")];
            all.extend(attrs);
            item(1, &all, &[2, 3, 4])
        };
        let to = |panes, position| {
            track(&[("span", "320"), ("panes", panes), ("position", position), ("settle", "1")])
        };
        let pane = |id, shown: bool| item(id, if shown { &[] } else { &[("hidden", "1")] }, &[]);
        for reduced in [false, true] {
            let mut rt = scene(
                vec![
                    item(0, &[], &[1, 5]),
                    item(5, &[], &[6]),
                    item(6, &[("width", "16"), ("height", "16")], &[]),
                    track(&[]),
                    pane(2, true),
                    pane(3, false),
                    pane(4, false),
                ],
                reduced,
            );
            let at = |rt: &Runtime<Tree>, id| rt.presented(id).map(|(rect, alpha)| (rect[0], alpha));
            assert_eq!(at(&rt, "2"), Some((0., 1.)));
            assert_eq!(at(&rt, "4"), None);
            // Past the profile between, which is never drawn.
            // The bottom bar's icon, drawn anew by the same patch, does not fade in.
            send(
                &mut rt,
                vec![
                    to("2:0 4:1", "1"),
                    pane(2, false),
                    pane(4, true),
                    item(5, &[], &[7]),
                    item(7, &[("width", "16"), ("height", "16")], &[]),
                ],
            );
            advance(&mut rt, 1);
            assert_eq!(at(&rt, "7").unwrap().1, 1.);
            if reduced {
                assert_eq!(at(&rt, "4"), Some((0., 1.)));
                continue;
            }
            let (first, alpha) = at(&rt, "4").unwrap();
            assert!(first > 280. && first < 320. && alpha == 1., "starts at {first}, {alpha}");
            assert_eq!(at(&rt, "3"), None);
            advance(&mut rt, 7);
            let (mid, _) = at(&rt, "4").unwrap();
            assert!(mid > 20. && mid < first);
            assert!((at(&rt, "2").unwrap().0 - (mid - 320.)).abs() < 0.01);
            // A page's title landing now neither stops the slide nor ends it.
            send(&mut rt, vec![item(3, &[("hidden", "1"), ("label", "Loaded")], &[])]);
            advance(&mut rt, 1);
            let (next, _) = at(&rt, "4").unwrap();
            assert!(next > 1. && next < mid, "from {mid} to {next}");
            // Another switch: the pane it brings joins the strip where that has got to.
            send(&mut rt, vec![to("2:0 4:1 3:2", "2"), pane(4, false), pane(3, true)]);
            advance(&mut rt, 1);
            let (left, right) = (at(&rt, "4").unwrap().0, at(&rt, "3").unwrap().0);
            assert!(left < next && left > next - 60., "from {next} to {left}");
            assert!((right - left - 320.).abs() < 0.01);
            // And back, from there.
            send(&mut rt, vec![to("4:1 3:2", "1"), pane(4, true), pane(3, false)]);
            advance(&mut rt, frames(380.));
            assert!(at(&rt, "4").unwrap().0.abs() < 0.5);
            // Let go, the shown pane alone is drawn, where it was.
            send(&mut rt, vec![track(&[])]);
            advance(&mut rt, 1);
            assert_eq!(at(&rt, "4"), Some((0., 1.)));
            assert_eq!(at(&rt, "3"), None);
        }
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
