//! What moves in Settings between patches: the highlight behind the chosen row, the tile on the row that is
//! chosen or under the pointer, and each switch's knob. The document sends their size and paint, and the row
//! or switch each goes by. Only their places are kept here, in values Rune plays without a new view.
use crate::contract::motion as m;
use crate::{HashMap, Id, Item, Patch, Tree};
use rune::{Curve, Cx, Easing, El, Live, Spring, Tx};
use std::sync::LazyLock;

// These 28pt tiles move less than 1.5pt at a corner per property. Rune's
// default 1e-5 transform tolerance keeps the window drawing long past that
// movement's visible end. Bake one unit response of the spring. The
// 2% position envelope bounds the remaining travel to 0.03pt per property.
struct TileCurve {
    seconds: f32,
    stops: Vec<[f32; 2]>,
}

impl TileCurve {
    fn new(spring: Spring) -> Self {
        let seconds = spring.settling_duration(0.02);
        // Keep interpolation error low even for springs that finish in 120 ms.
        let steps = (seconds * 360.).ceil().max(1.) as usize;
        let mut stops = Vec::with_capacity(steps + 1);
        for i in 0..steps {
            let t = i as f32 / steps as f32;
            stops.push([t, spring.sample(0., 0., 1., t * seconds).0]);
        }
        stops.push([1., 1.]);
        Self { seconds, stops }
    }

    fn animation(&'static self) -> Curve {
        // Rune adds overlapping target deltas, preserving the previous
        // response on a reversal.
        Curve::tween(self.seconds, Easing::Piecewise(&self.stops))
    }
}

static RAISE: LazyLock<TileCurve> = LazyLock::new(|| TileCurve::new(m::RAISE));

/// Numbers on their way to a target along `EASE_OUT`. The first target, and any `land` asks for, is met at once.
struct Glide<const N: usize> {
    seconds: f64,
    from: [f32; N],
    to: Option<[f32; N]>,
    began: f64,
    seen: f64,
    active: bool,
}

impl<const N: usize> Glide<N> {
    fn new(seconds: f64) -> Self {
        Self { seconds, from: [0.; N], to: None, began: 0., seen: 0., active: false }
    }

    fn at(&self, now: f64) -> [f32; N] {
        let to = self.to.unwrap_or(self.from);
        let t = m::EASE_OUT.eval(((now - self.began) / self.seconds) as f32);
        std::array::from_fn(|i| self.from[i] + (to[i] - self.from[i]) * t)
    }

    fn aim(&mut self, now: f64, to: [f32; N], land: bool) -> [f32; N] {
        if self.to.is_none() || land {
            (self.from, self.to) = (to, Some(to));
        } else if self.to != Some(to) {
            // Rune presents a motion one small step into its way. Begin at most one 120 Hz tick back
            // (Rune FrameClock's resume step), never the whole idle gap.
            let start = (now - 1. / 120.).max(self.seen);
            self.from = self.at(start);
            (self.to, self.began) = (Some(to), start);
        }
        self.seen = now;
        self.active = self.to != Some(self.from) && now - self.began < self.seconds;
        self.at(now)
    }
}

enum Part {
    Indicator {
        list: Id,
        size: [f32; 2],
        glide: Glide<4>,
        rect: Live<[f32; 4]>,
    },
    Tile {
        row: Id,
        raised: Option<bool>,
        scale: Live<f32>,
    },
    Switch {
        glide: Glide<2>,
        knob: Live<[f32; 2]>,
    },
}

impl Part {
    fn owner(&self) -> Option<Id> {
        match *self {
            Part::Indicator { list, .. } => Some(list),
            Part::Tile { row, .. } => Some(row),
            Part::Switch { .. } => None,
        }
    }

    fn named(name: &str, owner: Option<Id>) -> Option<Self> {
        Some(match (name, owner) {
            ("indicator", Some(list)) => Part::Indicator {
                list,
                size: [0.; 2],
                glide: Glide::new(m::ROW_GLIDE),
                rect: Live::new([0.; 4]),
            },
            ("tile", Some(row)) => Part::Tile { row, raised: None, scale: Live::new(1.) },
            ("switch", _) => {
                Part::Switch { glide: Glide::new(m::KNOB_GLIDE), knob: Live::new([0.; 2]) }
            }
            _ => return None,
        })
    }

    fn active(&self) -> bool {
        match self {
            Part::Indicator { glide, .. } => glide.active,
            Part::Switch { glide, .. } => glide.active,
            Part::Tile { .. } => false,
        }
    }

    /// The next frame of a glide under way.
    fn play(&mut self, now: f64) {
        match self {
            Part::Indicator { glide, rect, .. } if glide.active => {
                if let Some(to) = glide.to {
                    rect.set(glide.aim(now, to, false));
                }
            }
            Part::Switch { glide, knob } if glide.active => {
                if let Some(to) = glide.to {
                    knob.set(glide.aim(now, to, false));
                }
            }
            _ => {}
        }
    }
}

#[derive(Default)]
pub(super) struct Player {
    parts: HashMap<Id, Part>,
    knobs: HashMap<Id, Id>,
    now: f64,
    dirty: bool,
    active: bool,
}

impl Player {
    pub(super) fn bind(&mut self, mut patch: Patch) -> Patch {
        for id in &patch.drop {
            self.parts.remove(id);
            self.knobs.remove(id);
        }
        for item in &mut patch.put {
            let id = item.id;
            let owner = item.attrs.get("settingsOwner").and_then(|v| v.parse().ok());
            let name = item.attrs.get("settingsPlayer").cloned().unwrap_or_default();
            self.knobs.remove(&id);
            match (name.as_str(), owner) {
                // A switch elsewhere glides by its layout. Its knob must not be moved twice.
                ("switch", _) => {
                    item.attrs.remove("glidingSwitch");
                    item.attrs.remove("justify");
                }
                ("knob", Some(track)) => {
                    item.attrs.remove("glidingKnob");
                    self.knobs.insert(id, track);
                }
                _ => {}
            }
            match Part::named(&name, owner) {
                Some(part) => {
                    let same = |old: &Part| {
                        std::mem::discriminant(old) == std::mem::discriminant(&part)
                            && old.owner() == part.owner()
                    };
                    if !self.parts.get(&id).is_some_and(same) {
                        self.parts.insert(id, part);
                    }
                }
                None => {
                    self.parts.remove(&id);
                }
            }
        }
        self.dirty = !self.parts.is_empty();
        patch
    }

    pub(super) fn has_tile(&self, row: &Item) -> bool {
        row.children.iter().any(|id| {
            matches!(self.parts.get(id), Some(Part::Tile { row: owner, .. }) if *owner == row.id)
        })
    }

    pub(super) fn poll(&mut self, now: f64, tx: &mut Tx) {
        self.now = now;
        // The document already requests a view for a patch. Only a glide
        // under way needs to be sampled between commits.
        if self.active && !self.dirty {
            self.active = false;
            for part in self.parts.values_mut() {
                part.play(now);
                self.active |= part.active();
            }
        }
        if self.active || self.dirty {
            tx.wake_after(std::time::Duration::ZERO);
        }
        self.dirty = false;
    }

    pub(super) fn sample(&mut self, tree: &Tree, cx: &Cx<Tree>) {
        let (now, reduced) = (self.now, cx.is_reduced_motion());
        self.active = false;
        for (id, part) in &mut self.parts {
            match part {
                Part::Indicator { list, size, glide, rect } => {
                    let Some(list) = tree.nodes.get(list) else {
                        continue;
                    };
                    let chosen = list
                        .children
                        .iter()
                        .filter_map(|id| tree.nodes.get(id))
                        .find(|row| row.tokens("aria")("selected"));
                    // Read both targets before transforms or scroll. They share
                    // one coordinate space, including in the compact sidebar.
                    let (Some([left, top, width, height]), Some([x, y, w, h])) =
                        (cx.layout(&list.key), chosen.and_then(|row| cx.layout(&row.key)))
                    else {
                        continue;
                    };
                    // A sidebar that is sized takes the highlight with it.
                    let sized = std::mem::replace(size, [width, height]) != [width, height];
                    rect.set(glide.aim(now, [x - left, y - top, w, h], reduced || sized));
                }
                Part::Tile { row, raised, scale } => {
                    let Some(tab) = tree.nodes.get(row) else {
                        continue;
                    };
                    let hovered = !reduced && !tree.dragging && tree.hot == Some(*row);
                    let up = hovered || tab.tokens("aria")("selected");
                    let target = if up { m::RAISED_SCALE } else { 1. };
                    if raised.replace(up).is_none() || reduced {
                        scale.snap(target);
                    } else {
                        scale.set(target);
                    }
                }
                Part::Switch { glide, knob } => {
                    let Some(track) = tree.nodes.get(id) else {
                        continue;
                    };
                    let travel = if track.tokens("aria")("checked") { travel(track, tree) } else { 0. };
                    knob.set(glide.aim(now, [travel, 0.], reduced));
                }
            }
            self.active |= part.active();
        }
    }

    pub(super) fn paint(&self, item: &Item, el: El) -> El {
        let owner = self.knobs.get(&item.id);
        match self.parts.get(owner.unwrap_or(&item.id)) {
            Some(Part::Indicator { glide, rect, .. }) => {
                let el = el.instant_changes();
                // Until the rows are measured, it is where the document put it.
                if glide.to.is_some() { el.offset(0., 0.).live_rect(rect) } else { el }
            }
            // A changing static scale keeps Rune rasterizing for an extra 100 ms.
            // A live scale uses the same native curve and rests with its last sample.
            Some(Part::Tile { raised, scale, .. }) => {
                let turn = if *raised == Some(true) { m::RAISED_TURN } else { 0. };
                el.animated_changes()
                    .rotate(turn.to_radians())
                    .rotate_motion(RAISE.animation())
                    .live_scale(scale.smooth_with(RAISE.animation()))
            }
            Some(Part::Switch { knob, .. }) => {
                let el = el.instant_changes();
                if owner.is_some() { el.live_offset(knob) } else { el }
            }
            None => el,
        }
    }
}

/// How far a switch's knob goes: the track's width, less its padding and the knob.
fn travel(track: &Item, tree: &Tree) -> f32 {
    let number = |item: &Item, key: &str| {
        item.attrs.get(key).and_then(|v| v.parse::<f32>().ok()).unwrap_or(0.)
    };
    let knob = track.children.first().and_then(|id| tree.nodes.get(id));
    number(track, "width")
        - number(track, "padding-left")
        - number(track, "padding-right")
        - knob.map_or(0., |knob| number(knob, "width"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use rune::{Env, Runtime};

    fn patch(put: serde_json::Value) -> Patch {
        serde_json::from_value(serde_json::json!({"put":put,"drop":[]})).unwrap()
    }
    fn state(second: bool) -> serde_json::Value {
        serde_json::json!([
            {"id":3,"tag":"div","attrs":{"width":"136","height":"47","aria":if second {"unselected"} else {"selected"}},"children":[]},
            {"id":4,"tag":"div","attrs":{"width":"136","height":"37","hot":"1","aria":if second {"selected"} else {"unselected"}},"children":[5]},
            {"id":6,"tag":"div","attrs":{"width":"36","height":"21","axis":"row","padding-top":"2","padding-right":"2","padding-bottom":"2","padding-left":"2","settingsPlayer":"switch","glidingSwitch":"1","justify":if second {"end"} else {"start"},"aria":if second {"checked"} else {"unchecked"}},"children":[7]}
        ])
    }
    fn fixture(reduce: bool) -> Runtime<Tree> {
        let mut tree = Tree::default();
        tree.apply(patch(serde_json::json!([
            {"id":0,"tag":"root","attrs":{},"children":[1,6]},
            {"id":1,"tag":"div","attrs":{"width":"136","height":"87","gap":"3"},"children":[2,3,4]},
            {"id":2,"tag":"div","attrs":{"width":"100%","height":"40","absolute":"1","top":"0","left":"0","settingsPlayer":"indicator","settingsOwner":"1","shift":"0 42"},"children":[]},
            {"id":5,"tag":"div","attrs":{"settingsPlayer":"tile","settingsOwner":"4"},"children":[]},
            {"id":7,"tag":"div","attrs":{"width":"17","height":"17","settingsPlayer":"knob","settingsOwner":"6","glidingKnob":"1"},"children":[]}
        ])));
        tree.apply(patch(state(false)));
        let mut rt = Runtime::new(tree, crate::view, (320., 240.), Env::new(true, 2.));
        rt.poll = Some(crate::motion::poll);
        rt.set_system_reduced_motion(reduce);
        rt.frame(0.);
        advance(&mut rt, 70);
        rt
    }
    fn advance(rt: &mut Runtime<Tree>, frames: usize) {
        for _ in 0..frames {
            rt.frame(1. / 120.);
        }
    }
    fn get(rt: &Runtime<Tree>, key: &str) -> rune::ElementInfo {
        rt.elements()
            .into_iter()
            .find(|e| e.key.as_deref() == Some(key))
            .unwrap()
    }
    fn change(rt: &mut Runtime<Tree>, second: bool) {
        rt.update(move |tree, _| tree.receive(patch(state(second))));
        advance(rt, 5);
    }
    #[test]
    fn follows_measured_rows_and_checks_the_real_presented_knob() {
        for reduced in [false, true] {
            let mut rt = fixture(reduced);
            let start = get(&rt, "3").rect;
            let target = get(&rt, "4").rect;
            assert_eq!(get(&rt, "2").rect, start);
            assert_eq!(target[1] - start[1], 50.);
            let off = get(&rt, "7").rect[0];
            change(&mut rt, true);
            if !reduced {
                let y = get(&rt, "2").rect[1];
                assert!(start[1] < y && y < target[1], "indicator {y}");
                let dx = get(&rt, "7").rect[0] - off;
                assert!(0. < dx && dx < 15., "knob {dx}");
                advance(&mut rt, 100);
            }
            assert_eq!(get(&rt, "2").rect, target);
            assert_eq!(get(&rt, "7").rect[0] - off, 15.);
            assert!(!rt.state.settings.borrow().active);
        }
    }

    #[test]
    fn switch_ticks_without_a_view_rebuild_and_rests_without_a_timer() {
        let mut rt = fixture(false);
        let x = get(&rt, "7").rect[0];
        let track = state(true)[2].clone();
        rt.update(move |tree, _| {
            tree.receive(patch(serde_json::json!([track])));
            // A fallback switch would start a second, longer color animation.
            assert_eq!(tree.moving, Some(crate::motion::Pace::Still));
        });
        advance(&mut rt, 4);
        let mid = get(&rt, "7").rect[0];
        assert!(x < mid && mid < x + 15.);
        let commits = rt.stats.commits;
        // Allow 250 ms in total for the 200 ms glide and its last wake.
        advance(&mut rt, 26);
        assert!(!rt.animating);
        assert_eq!(commits, rt.stats.commits);
        assert_eq!(get(&rt, "7").rect[0], x + 15.);
        assert!(!rt.state.settings.borrow().active);
        assert!(rt.wake_deadline().is_none());
    }

    #[test]
    fn first_frame_moves_even_after_idle_without_charging_the_idle_gap() {
        let mut rt = fixture(false);
        let x = get(&rt, "7").rect[0];
        let y = get(&rt, "2").rect[1];
        // Like a scheduled patch, commit on the next poll after a long rest.
        rt.state.replay.push_back((1., patch(state(true))));
        rt.frame(5.);
        let dx = get(&rt, "7").rect[0] - x;
        let dy = get(&rt, "2").rect[1] - y;
        assert!(0. < dx && dx < 4., "knob first frame {dx}");
        assert!(0. < dy && dy < 10., "indicator first frame {dy}");
    }

    #[test]
    fn enabling_reduce_motion_during_a_glide_lands_the_current_targets() {
        let mut rt = fixture(false);
        let x = get(&rt, "7").rect[0];
        change(&mut rt, true);
        rt.set_system_reduced_motion(true);
        advance(&mut rt, 2);
        assert!((turn(&rt) + 4.).abs() < 0.001);
        assert!(!rt.presented_pose("5").unwrap().moving());
        assert_eq!(get(&rt, "2").rect, get(&rt, "4").rect);
        assert_eq!(get(&rt, "7").rect[0], x + 15.);
        assert!(!rt.state.settings.borrow().active);
    }

    #[test]
    fn retargets_without_jumping_and_clears_dropped_bindings() {
        let mut rt = fixture(false);
        change(&mut rt, true);
        let y = get(&rt, "2").rect[1];
        rt.update(|tree, _| tree.receive(patch(state(false))));
        advance(&mut rt, 1);
        assert!((get(&rt, "2").rect[1] - y).abs() < 12.);
        advance(&mut rt, 100);
        assert_eq!(get(&rt, "2").rect, get(&rt, "3").rect);
        rt.state.apply(Patch {
            put: vec![],
            drop: vec![1, 2, 3, 4, 5, 6, 7],
        });
        let player = rt.state.settings.borrow();
        assert!(player.parts.is_empty() && player.knobs.is_empty());
    }

    fn turn(rt: &Runtime<Tree>) -> f32 {
        rt.presented_pose("5").unwrap().rotation().to_degrees()
    }

    #[test]
    fn bounded_spring_preserves_the_authored_overshoot_and_settles() {
        let spring = Spring::from_stiffness_damping(5145., 105., 1.);
        let mut peak: f32 = 0.;
        let curve = &*RAISE;
        let easing = Easing::Piecewise(&curve.stops);
        for frame in 0..240 {
            let t = frame as f32 / 240.;
            let expected = spring.sample(0., 0., 1., t).0;
            let actual = easing.eval((t / curve.seconds).min(1.));
            peak = peak.max(actual);
            assert!((expected - actual).abs() < 0.01, "response at {t}s");
        }
        assert!(peak > 1.03 && curve.seconds < 0.125);
    }

    #[test]
    fn selection_runs_native_springs_and_measured_glide_without_rebuilding() {
        let mut rt = fixture(false);
        // Only change the rows. A simultaneous switch or fallback indicator
        // change could otherwise mask a missing selection trigger.
        let mut rows = patch(state(true));
        rows.put.retain(|row| matches!(row.id, 3 | 4));
        rt.update(move |tree, _| tree.receive(rows));
        advance(&mut rt, 5);
        let commits = rt.stats.commits;
        let scale = get(&rt, "5").scale;
        assert!(scale > 1. && scale < 1.06, "scale {scale}");
        assert!((-4.0..0.).contains(&turn(&rt)), "turn {}", turn(&rt));
        advance(&mut rt, 8);
        assert!(get(&rt, "5").scale > scale);
        advance(&mut rt, 35);
        assert!(!rt.presented_pose("5").unwrap().moving());
        assert!((turn(&rt) + 4.).abs() < 0.001);
        assert_eq!(get(&rt, "2").rect, get(&rt, "4").rect);
        assert_eq!(commits, rt.stats.commits);
        assert!(rt.wake_deadline().is_none());
    }

    #[test]
    fn hover_and_leave_rest_with_the_highlight_at_60_and_120_hz() {
        for hz in [60, 120] {
            let mut rt = fixture(false);
            let (x, y) = rt.find("4").unwrap();
            for (px, py, raised) in [(x + 24., y, true), (300., 200., false)] {
                rt.pointer_move(px, py);
                rt.frame(1. / f64::from(hz));
                let commits = rt.stats.commits;
                let mut peak = 0_f32;
                // Allow one frame after the 120 ms highlight, including rounding.
                for _ in 0..(hz * 120 + 999) / 1000 {
                    let rotation = turn(&rt) / -4.;
                    let scale = (get(&rt, "5").scale - 1.) / 0.06;
                    assert!(
                        (scale - rotation).abs() < 0.001,
                        "scale {scale}, turn {rotation}"
                    );
                    peak = peak.max(if raised { rotation } else { 1. - rotation });
                    rt.frame(1. / f64::from(hz));
                }
                assert!(peak > 1.02, "lost overshoot at {hz} Hz");
                assert_eq!(commits, rt.stats.commits);
                assert!(!rt.animating, "extra frames at {hz} Hz");
                assert!(rt.wake_deadline().is_none());
                assert_eq!(get(&rt, "5").scale, if raised { 1.06 } else { 1. });
                assert_eq!(turn(&rt), if raised { -4. } else { 0. });
            }
        }
    }

    #[test]
    fn pointer_hover_springs_locally_and_reverses_without_sampling_the_document() {
        for reduced in [true, false] {
            let mut rt = fixture(reduced);
            // Hover the row away from its tile, as on a Settings label.
            let (x, y) = rt.find("4").unwrap();
            rt.pointer_move(x + 24., y);
            advance(&mut rt, 5);
            assert_eq!(rt.state.hot, Some(4));
            let commits = rt.stats.commits;
            let angle = turn(&rt);
            if reduced {
                assert_eq!(angle, 0.);
                assert_eq!(get(&rt, "5").scale, 1.);
            } else {
                assert!((-4.0..0.).contains(&angle), "turn {angle}");
                assert!(get(&rt, "5").scale > 1.);
            }
            assert!(!rt.state.settings.borrow().active);
            advance(&mut rt, 1);
            assert_eq!(commits, rt.stats.commits);
            let current = turn(&rt);
            if !reduced {
                assert!(current < angle);
            }
            rt.pointer_move(300., 200.);
            advance(&mut rt, 1);
            assert!((current - turn(&rt)).abs() < 1.);
            let commits = rt.stats.commits;
            advance(&mut rt, 16);
            assert!(!rt.animating);
            assert_eq!(get(&rt, "5").scale, 1.);
            assert_eq!(turn(&rt), 0.);
            assert_eq!(commits, rt.stats.commits);
            assert!(rt.wake_deadline().is_none());
        }
    }

    // The corresponding document test records the actual incremental overlay,
    // including the Settings sheet's instant subtree and the application palette.
    #[test]
    #[ignore = "requires BARK_SETTINGS_REPLAY from the Settings document test"]
    fn replay_settings_without_motion_only_commits() {
        let dir = std::path::PathBuf::from(std::env::var_os("BARK_SETTINGS_REPLAY").unwrap());
        for (width, height) in [(1440, 900), (640, 720)] {
            let file = dir.join(format!("{width}x{height}.patch"));
            let mut tree = Tree::default();
            let mut gradients = crate::Gradients::default();
            let mut at = None;
            for line in std::fs::read_to_string(file).unwrap().lines() {
                if let Some(t) = line.strip_prefix("at ") {
                    at = Some(t.parse::<f64>().unwrap());
                } else {
                    let patch = gradients.decode(line).unwrap();
                    if let Some(t) = at {
                        tree.replay.push_back((t, patch));
                    } else {
                        tree.apply(patch);
                    }
                }
            }
            let tile = tree
                .settings
                .borrow()
                .parts
                .iter()
                .find_map(|(&id, part)| {
                    let Part::Tile { row, .. } = part else { return None };
                    (tree.nodes[row].attrs.get("label")? == "Profiles").then(|| id.to_string())
                })
                .expect("Profiles tile");
            let mut rt = Runtime::new(
                tree,
                crate::view,
                (width as f32, height as f32),
                Env::new(false, 1.),
            );
            rt.poll = Some(crate::motion::poll);
            rt.frame(0.);
            let mut extra = 0;
            let mut animating = usize::from(rt.animating);
            let mut moving = false;
            let mut selected = false;
            for _ in 1..432 {
                let revision = rt.state.revision;
                let commits = rt.stats.commits;
                rt.frame(1. / 120.);
                animating += usize::from(rt.animating);
                if rt.state.revision == revision {
                    extra += rt.stats.commits - commits;
                }
                let angle = rt.presented_pose(&tile).unwrap().rotation().to_degrees();
                moving |= (-3.9..-0.1).contains(&angle);
                selected |= (angle + 4.).abs() < 0.001;
            }
            eprintln!(
                "{width}x{height}: {} commits, {extra} between patches, {animating} animating frames",
                rt.stats.commits
            );
            assert!(moving && selected && rt.state.replay.is_empty());
            assert_eq!(extra, 0, "a motion sample rebuilt the Settings document");
            assert!(
                !rt.animating,
                "the document should be at rest after the final patch"
            );
        }
    }
}
