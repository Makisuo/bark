// The overlay owns a monotonic presentation clock. State publications and resizes
// can change the scene, but only a new phase or keyed step starts a new track.
use super::contract::cls;
use super::{DrawEnv, Id, Item, TILE, Tree, paint};
use rune::time::Instant;
use rune::{
    Anim, Color, Curve, Easing, El, ImageCache, LoopSpec, Pixels, Shadow, Spring, TextStyle, col,
    color::hex, text,
};

#[path = "welcome.rs"]
mod welcome;

const MARK: f32 = 144.;
const EYE_X: f32 = 20.29 / 64.;
const EYE_Y: f32 = 17.45 / 64.;
const EYE_R: f32 = 2.21 / 64.;
const RISE: f32 = 0.46;
const STAGGER: f32 = 0.05;
// `.ob-dots` waits for the mark to step up, then fades in. It fades out as the mark steps back.
const DOTS_WAIT: f32 = 0.3;
const DOTS_IN: f32 = 0.4;
const DOTS_OUT: f32 = 0.16;
// How long `Intro.swift` fades the cover for when motion is reduced.
const FADE: f32 = 0.3;
const DOG: &str = include_str!("../../../../../assets/brand/mark-color.svg");

// The elapsed fraction is the x coordinate of the curve. Leave y unclamped for overshoot.
fn bezier(t: f32, x1: f32, y1: f32, x2: f32, y2: f32) -> f32 {
    if t <= 0. || t >= 1. {
        return t.clamp(0., 1.);
    }
    let at = |u: f32, a: f32, b: f32| {
        let v = 1. - u;
        u * (3. * v * (v * a + u * b) + u * u)
    };
    let (mut lo, mut hi) = (0., 1.);
    for _ in 0..18 {
        let mid = (lo + hi) * 0.5;
        if at(mid, x1, x2) < t {
            lo = mid
        } else {
            hi = mid
        }
    }
    at((lo + hi) * 0.5, y1, y2)
}
fn ease(t: f32) -> f32 {
    bezier(t, 0.32, 0.72, 0., 1.)
}
fn pop(t: f32) -> f32 {
    bezier(t, 0.34, 1.56, 0.64, 1.)
}
// CSS `ease-out`, which the plain fades run on.
fn fade(t: f32) -> f32 {
    bezier(t, 0., 0., 0.58, 1.)
}
fn num(n: &Item, k: &str) -> f32 {
    n.attrs
        .get(k)
        .and_then(|v| v.parse().ok())
        .unwrap_or_default()
}
fn ink(dark: bool) -> &'static str {
    if dark { "#fbf7f2" } else { "#1c1c1e" }
}
fn paper(dark: bool) -> &'static str {
    if dark { "#161413" } else { "#f6eee4" }
}

// A small filtered field beneath a separate Retina grain layer. The four corners
// retain their own hue. All animation happens on cached textures.
fn fields(dark: bool) -> (Pixels, Pixels) {
    let colors = if dark {
        [
            [226., 96., 28.],
            [210., 56., 122.],
            [219., 163., 28.],
            [90., 68., 230.],
        ]
    } else {
        [
            [255., 171., 115.],
            [249., 138., 164.],
            [255., 208., 113.],
            [179., 161., 255.],
        ]
    };
    let (w, h) = (192, 120);
    let mut bytes = Vec::with_capacity(w * h * 4);
    let mut wave = Vec::with_capacity(w * h * 4);
    for j in 0..h {
        for i in 0..w {
            let (x, y) = (i as f32 / w as f32, j as f32 / h as f32);
            let weights = [(0.06, 0.07), (1.02, 0.04), (0.96, 1.05), (-0.02, 0.94)]
                .map(|(u, v)| (-1.55 * ((1.6 * (x - u)).powi(2) + (y - v).powi(2))).exp());
            let sum = weights.iter().sum::<f32>();
            let mut rgb = [0.; 3];
            for (color, k) in colors.iter().zip(weights) {
                for c in 0..3 {
                    rgb[c] += color[c] * k / sum;
                }
            }
            let grey = rgb.iter().sum::<f32>() / 3.;
            let alpha = 1. - (-1.6 * sum).exp();
            for v in rgb {
                bytes.push(
                    (v + (v - grey) * 0.28 + 9. * (1. - y))
                        .clamp(0., 255.)
                        .round() as u8,
                )
            }
            wave.extend_from_slice(&bytes[bytes.len() - 3..]);
            let edge = ((1. - 2. * (x - 0.5).hypot(y - 0.5)) / 0.42).clamp(0., 1.);
            wave.push((alpha * 255. * edge * edge * (3. - 2. * edge)) as u8);
            bytes.push((alpha * 255.) as u8);
        }
    }
    let out = Pixels::new();
    out.set(w as u32, h as u32, bytes);
    let front = Pixels::new();
    front.set(w as u32, h as u32, wave);
    (out, front)
}

struct Art {
    dark: bool,
    mark_ink: String,
    bloom: Pixels,
    wave: Pixels,
    dog: Pixels,
}
impl Art {
    fn new(cache: Option<&ImageCache>, dark: bool, mark_ink: &str) -> Self {
        let dog = cache.map_or_else(Pixels::new, |c| {
            c.svg(DOG.replace("#1C1C1E", mark_ink).into_bytes(), 180., 2.)
                .pixels()
                .clone()
        });
        static FIELDS: [std::sync::OnceLock<(Pixels, Pixels)>; 2] =
            [const { std::sync::OnceLock::new() }; 2];
        let (bloom, wave) = FIELDS[dark as usize].get_or_init(|| fields(dark)).clone();
        Self {
            dark,
            mark_ink: mark_ink.to_owned(),
            bloom,
            wave,
            dog,
        }
    }
}

pub(super) struct Scene {
    pub id: Id,
    pub phase: String,
    frame_at: Instant,
    leave_at: Instant,
    build_duration: f32,
    reveal_length: f32,
    reveal_radius: f32,
    size: [f32; 2],
    first_beat: f32,
    start: Instant,
    phase_at: Instant,
    step: Id,
    step_at: Instant,
    step_delay: f32,
    step_duration: f32,
    leaving: bool,
    art: Art,
    welcome: Option<welcome::Artwork>,
    pub ticking: bool,
    pub ready: bool,
    // A fixture has no system setting to read.
    pub reduced: bool,
    // Reduce Motion as the last frame knew it.
    calm: bool,
}
impl Scene {
    pub fn new(item: &Item, cache: Option<&ImageCache>) -> Self {
        let now = Instant::now();
        Self {
            id: item.id,
            phase: String::new(),
            frame_at: now,
            leave_at: now,
            build_duration: num(item, "reveal"),
            welcome: None,
            reveal_length: num(item, "revealLength"),
            reveal_radius: 0.,
            size: [0.; 2],
            first_beat: num(item, "dot"),
            start: now,
            phase_at: now,
            step: 0,
            step_at: now,
            step_delay: 0.,
            step_duration: 0.,
            leaving: false,
            art: Art::new(cache, item.class(cls::DARK), ink(item.class(cls::DARK))),
            ticking: true,
            ready: false,
            reduced: false,
            calm: false,
        }
    }
    pub fn observe(&mut self, item: &Item, cache: Option<&ImageCache>) {
        if item.id == self.id {
            self.size = [num(item, "width"), num(item, "height")];
            if item.attrs.get("tour").is_some_and(|v| v == "1") {
                self.welcome
                    .get_or_insert_with(|| welcome::Artwork::new(cache, DOG));
                self.build_duration = num(item, "invitation");
            } else {
                self.welcome = None;
                self.build_duration = num(item, "reveal");
            }
            self.reveal_radius = 0.8 * self.size[0].max(self.size[1]);
            let Some(phase) = item.attrs.get("phase") else {
                return;
            };
            if phase != &self.phase {
                self.phase = phase.clone();
                self.ready = false;
                self.phase_at = Instant::now();
                self.ticking = true;
                if self.building() {
                    self.start = self.phase_at;
                    self.step = 0;
                    self.leaving = false;
                }
            }
            let dark = item.class(cls::DARK);
            let mark_ink = item.attrs.get("markInk").map_or(ink(dark), String::as_str);
            if self.art.dark != dark || self.art.mark_ink != mark_ink {
                self.art = Art::new(cache, dark, mark_ink);
            }
        }
        if item.class(cls::OB_STEP) {
            if self.step != item.id {
                self.step = item.id;
                self.step_at = Instant::now();
                self.ticking = true;
            }
            // Only the welcome waits for its panel to slide in. Stop submitting
            // once the last staggered child settles on each subsequent step.
            self.step_delay = if item.attrs.contains_key("welcomeDelay") {
                0.22
            } else {
                0.
            };
            let last = item.children.len().saturating_sub(1).min(4);
            self.step_duration = self.step_delay + last as f32 * STAGGER + RISE;
        }
        if item.class(cls::OB) && self.leaving != item.class(cls::LEAVING) {
            self.leaving = item.class(cls::LEAVING);
            self.leave_at = Instant::now();
            self.ticking = true;
        }
    }
    pub fn textures(&self) -> impl Iterator<Item = &Pixels> {
        [&self.art.bloom, &self.art.wave, &self.art.dog]
            .into_iter()
            .chain(self.welcome.iter().map(|w| &w.mark))
    }
    pub fn building(&self) -> bool {
        matches!(self.phase.as_str(), "Building" | "Covering")
    }
    // The cover rests briefly before the first note. Core Animation handles the
    // replay fade. Give variable refresh displays time to ramp up before motion.
    //
    // It is still again once the clear middle of the mask has passed the farthest corner of
    // the enlarged mark, and all through the fade that stands in for the reveal. Core
    // Animation finishes either alone, and Rune wakes once to take the cover away.
    pub fn idle_delay(&self) -> Option<f64> {
        if self.phase == "Opening" {
            return self.clears_in().map(f64::from);
        }
        let delay = self.first_beat - self.elapsed(self.start) - 0.1;
        (self.phase == "Building" && delay > 0.).then_some(f64::from(delay))
    }
    // How long the cover has left once nothing on it moves, if it is that far along.
    fn clears_in(&self) -> Option<f32> {
        let p = self.elapsed(self.phase_at);
        if self.opened(p, self.calm) {
            return None;
        }
        if self.calm || self.reveal_length <= 0. {
            return Some(FADE - p);
        }
        if self.clear(p) < MARK * 1.22 {
            return None;
        }
        let (mut still, mut gone) = (p, self.reveal_length);
        for _ in 0..12 {
            let mid = (still + gone) / 2.;
            if self.opened(mid, false) {
                gone = mid
            } else {
                still = mid
            }
        }
        Some(gone - p)
    }
    pub fn advance(&mut self, reduced: bool, lead: f32) {
        let reduced = reduced || self.reduced;
        self.calm = reduced;
        // Sample every track once at the expected presentation time. Uneven
        // main-queue wakeups must not change the spacing between poses.
        self.frame_at = Instant::now() + std::time::Duration::from_secs_f32(lead.clamp(0., 0.05));
        let duration = match self.phase.as_str() {
            "Building" if reduced => self.first_beat + 0.4,
            "Invitation" => 0.65,
            "Onboarding" if self.welcome.is_some() && !reduced => 1.35,
            "Building" => self.build_duration,
            "Onboarding" => DOTS_WAIT + DOTS_IN,
            "Returning" => 0.48,
            // Until the frame after the window is clear, which draws nothing: whenever the
            // mask comes off after that, there is no cover under it to show for a frame.
            // `idle_delay` rests most of the way there.
            "Opening" if !self.opened(self.elapsed(self.phase_at), reduced) => f32::INFINITY,
            _ => 0.,
        };
        let entering = self.phase == "Onboarding"
            && self.step > 0
            && self.elapsed(self.step_at) < if reduced { 0.2 } else { self.step_duration };
        let leaving = self.leaving && self.elapsed(self.leave_at) < 0.15;
        self.ticking = self.elapsed(self.phase_at) < duration
            || (if self.leaving { leaving } else { entering });
    }
    // Whether the opening has left none of the cover in the window: the clear middle of the
    // mask has passed the corner farthest from the eye (`reveal` in `Intro.swift`), or the
    // fade that stands in for it has run out.
    fn opened(&self, p: f32, reduced: bool) -> bool {
        if reduced || self.reveal_length <= 0. {
            return p >= FADE;
        }
        let [w, h] = self.size;
        let corner = (w / 2. + MARK * (0.5 - EYE_X)).hypot(h / 2. + MARK * (0.5 - EYE_Y));
        p >= self.reveal_length || self.clear(p) >= corner
    }
    /// The ink that reads on the scene's top right: the welcome's light is over black in either scheme, and
    /// everything else is on its paper.
    #[cfg(target_os = "windows")]
    pub fn caption_ink(&self) -> Option<Color> {
        if matches!(self.phase.as_str(), "" | "Idle") {
            return None;
        }
        hex(ink(self.art.dark || (self.welcome.is_some() && self.phase != "Opening")))
    }
    // The radius of the mask's clear middle, which starts as the eye.
    fn clear(&self, p: f32) -> f32 {
        let hole = MARK * EYE_R;
        hole + (self.reveal_radius - hole) * bezier(p / self.reveal_length, 0.7, 0., 0.25, 1.)
    }
    fn elapsed(&self, at: Instant) -> f32 {
        self.frame_at.saturating_duration_since(at).as_secs_f32()
    }
    // What the `.ob-*` parts draw beyond a box, a fill and a font: the paper's
    // own shadows, rings and washes, and how each thing on a step comes and goes.
    pub fn dress(&self, item: &Item, mut el: El, reduced: bool) -> El {
        let Some(welcome) = item.attrs.get("welcome") else {
            return el;
        };
        let reduced = reduced || self.reduced;
        let dark = welcome == "dark";
        let attr = |k: &str| item.attrs.get(k).map(String::as_str);
        let tint = |k: &str| attr(k).and_then(hex);
        let ink = hex(ink(dark)).unwrap();
        // `.ob :focus-visible`.
        let ring = ink.alpha(0.7);
        let drop = |y: f32, blur: f32, alpha: f32| Shadow {
            y,
            blur,
            color: Color::BLACK.alpha(alpha),
            ..Shadow::default()
        };
        let inset = |y: f32, spread: f32, color: Color| Shadow {
            y,
            spread,
            color,
            inset: true,
            ..Shadow::default()
        };
        let slides = if reduced {
            Anim::INSTANT
        } else {
            Curve::tween(0.32, Easing::cubic(0.32, 0.72, 0., 1.)).into()
        };
        if item.class(cls::OB) {
            // The step takes the keyboard so Tab starts from it. It shows no ring for that.
            el = el.no_focus_ring();
        }
        if item.class(cls::OB_PRIVACY)
            || (item.class(cls::OB_PART) && !item.class(cls::OB_PART_USAGE))
        {
            el = el.box_shadow(drop(1., 2., 0.05));
        }
        if item.class(cls::OB_PART) {
            el = el
                .focus_ring(2., -2., ring)
                .press_scale(0.985)
                .checked(attr("checked") == Some("1"));
            if item.class(cls::OB_PART_USAGE) {
                el = el.role("switch");
            }
            // While its things are brought over, a row is only a line of the list.
            if attr("still").is_some() {
                el = el.inert();
            }
        }
        if let Some((start, end)) = attr("wash").and_then(|v| v.split_once(' '))
            && let (Some(start), Some(end)) = (hex(start), hex(end))
        {
            el = el
                .linear_gradient(150f32.to_radians(), [(0., start), (1., end)])
                .box_shadow(inset(1., 0., Color::WHITE.alpha(0.28)))
                .box_shadow(inset(0., 0.5, Color::BLACK.alpha(0.12)));
        }
        if let Some(light) = tint("shimmer") {
            el = el.clip_rounded(num(item, "radius"));
            // With motion reduced the light waits outside the bone and never crosses it.
            if !reduced {
                el = el.child(
                    col()
                        .absolute(0., 0.)
                        .w_full()
                        .h_full()
                        .inert()
                        .linear_gradient(
                            100f32.to_radians(),
                            [(0.3, light.alpha(0.)), (0.5, light), (0.7, light.alpha(0.))],
                        )
                        .looping(LoopSpec::slide(1.1, [-1., 0.], [1., 0.]).easing(Easing::LINEAR)),
                );
            }
        }
        if item.class(cls::OB_BAR) {
            el = el
                .role("progressbar")
                .label(attr("label").unwrap_or_default());
        }
        if let Some(part) = attr("fraction").and_then(|v| v.parse::<f32>().ok()) {
            el = el.w_frac(part.clamp(0., 1.)).h_full();
            if !reduced {
                el = el.animate_layout().motion(Spring::new(0.42, 0.));
            }
        }
        if let Some(dot) = tint("bullet") {
            // Where a browser hangs a disc: two thirds of the letters' height out from the
            // words, half that across, in the middle of the first line.
            let font = paint::font(item);
            let out = font.size * 0.64;
            let across = out / 2.;
            el = el.child(
                col()
                    .absolute(-out - 2., (font.line_px() - across) / 2.)
                    .w(across)
                    .h(across)
                    .radius(across / 2.)
                    .fill(dot)
                    .inert(),
            );
        }
        if item.class(cls::OB_BUTTON) {
            el = el.focus_ring(2., 2., ring);
            if attr("disabled").is_none() {
                el = el.press_scale(0.97);
                if item.class(cls::PRIMARY) {
                    el = el
                        .box_shadow(drop(1., 2., 0.14))
                        .box_shadow(drop(6., 16., 0.14));
                }
            }
        }
        if item.class(cls::OB_LOGO) {
            el = el.pixels(&self.art.dog);
        }
        if item.class(cls::OB_INVITATION) {
            let v = fade(self.elapsed(self.phase_at) / 0.6);
            el = el
                .opacity(v)
                .offset(0., if reduced { 0. } else { 14. * (1. - v) });
        }
        if item.class(cls::OB_NEXT) {
            el = el.focus_ring(2., 3., Color::WHITE).press_scale(0.96);
        }
        if attr("usageSwitch").is_some() {
            let x = if attr("checked") == Some("1") {
                16.
            } else {
                2.
            };
            el = el.child(
                col()
                    .absolute(x, 2.)
                    .w(16.)
                    .h(16.)
                    .radius(8.)
                    .fill(Color::WHITE)
                    .inert(),
            );
        }
        if attr("radio").is_some() && attr("checked") == Some("1") {
            el = el.child(
                col()
                    .absolute(6., 6.)
                    .w(9.)
                    .h(9.)
                    .radius(5.)
                    .fill(hex(paper(dark)).unwrap())
                    .inert(),
            );
        }
        if item.class(cls::OB_WINDOW)
            && let Some(art) = &self.welcome
        {
            let progress = if reduced || self.phase == "Returning" {
                1.
            } else {
                ease((self.elapsed(self.phase_at) - 0.42) / 0.9)
            };
            el = art
                .preview(el, item, progress)
                .box_shadow(Shadow {
                    spread: 0.5,
                    ..drop(0., 0., 0.2)
                })
                .box_shadow(drop(2., 4., 0.06))
                .box_shadow(drop(18., 44., 0.2));
        }
        if item.class(cls::OB_SWATCH) {
            // Keep the selection stroke and its two-point gutter inside the hit target.
            // Draw the hairline over the gradient so it remains visible along all four edges.
            let (w, h) = (num(item, "width"), num(item, "height"));
            let radius = num(item, "radius");
            let inset = 4.;
            let tile = || {
                col()
                    .absolute(inset, inset)
                    .w(w - 2. * inset)
                    .h(h - 2. * inset)
                    .radius(radius - inset)
                    .inert()
            };
            if let Some(image) = &item.gradient {
                el = el.child(tile().clip_rounded(radius - inset).pixels(image.at(1.)));
            } else if let Some(look) = item.texture() {
                el = el.child(tile().clip_rounded(radius - inset).child(look.layer(false)));
            }
            if let Some(edge) = tint("swatchEdge") {
                el = el.child(tile().border(1., edge));
            }
            if let Some(line) = tint("picked") {
                el = el
                    .child(
                        col()
                            .absolute(0., 0.)
                            .w_full()
                            .h_full()
                            .radius(radius)
                            .border(2., line)
                            .inert(),
                    )
                    .child(
                        col()
                            .absolute((w - 22.) / 2., (h - 22.) / 2.)
                            .w(22.)
                            .h(22.)
                            .radius(11.)
                            .fill(Color::BLACK.alpha(0.65))
                            .center()
                            .child(
                                text("✓")
                                    .font(TextStyle::new(13., 600.))
                                    .color(Color::WHITE),
                            )
                            .inert(),
                    );
            }
            el = el.focus_ring(2., 1., ring).press_scale(0.96);
        }
        if let Some(x) = attr("slide").and_then(|v| v.parse::<f32>().ok()) {
            el = el.offset(x, 0.).offset_motion(slides);
        }
        if item.class(cls::OB_DOTS) {
            let p = self.elapsed(self.phase_at);
            el = el.opacity(match self.phase.as_str() {
                "Onboarding" => fade((p - DOTS_WAIT) / DOTS_IN),
                "Returning" => 1. - fade(p / DOTS_OUT),
                _ => 1.,
            });
        }
        let t = self.elapsed(self.step_at);
        if self.leaving && item.class(cls::OB) {
            let v = fade(self.elapsed(self.leave_at) / 0.15);
            return el
                .inert()
                .opacity(1. - v)
                .offset(0., if reduced { 0. } else { -8. * v });
        }
        if item.attrs.contains_key("stagger") {
            // With motion reduced everything on a step fades in at once.
            let v = if reduced {
                fade(t / 0.2)
            } else {
                ease((t - self.step_delay - num(item, "stagger") * STAGGER) / RISE)
            };
            return el
                .opacity(v)
                .offset(0., if reduced { 0. } else { 10. * (1. - v) });
        }
        el
    }
    // Pose is a pure function of the two clocks so input can skip the build and
    // delayed/dropped frames always land on the correct note.
    fn pose(&self, item: &Item, t: f32, p: f32, reduced: bool) -> Pose {
        let opening = self.phase == "Opening";
        // From the first step on the dog is whole, however much of its build was skipped.
        // Opened with no steps to come, the build plays on under the opening.
        let settled = item.class(cls::SETTLED);
        let whole = if reduced && !settled {
            fade((t - self.first_beat) / 0.4)
        } else {
            1.
        };
        let scale = if settled || reduced {
            1.
        } else {
            pop((t - num(item, "dot")) / 0.52)
        };
        let hop = if settled || reduced {
            0.
        } else {
            ((t - num(item, "ear")) / 0.56).clamp(0., 1.)
        };
        let (sx, sy, dy) = hop_pose(hop);
        // Ink grows from 60% down the body. The parent hop pivots at
        // the paws (85%). Translate only during flight, after the squash.
        let dy = MARK * (dy + 0.35 * (1. - sy) + sy * 0.1 * (1. - scale));
        let lean = if opening && !reduced && self.reveal_length > 0. {
            0.22 * bezier(p / self.reveal_length, 0.3, 0., 0.6, 1.)
        } else {
            0.
        };
        let size = MARK * (1. + lean) * scale;
        let rise = if reduced || settled {
            1.
        } else {
            ease((t - num(item, "wordmark")) / 0.7)
        };
        let name = if reduced { whole } else { rise };
        let bloom = if reduced {
            whole
        } else if settled {
            1.
        } else {
            ease((t - num(item, "bloom")) / (self.build_duration - num(item, "bloom")).max(0.01))
        };
        Pose {
            w: size * sx,
            h: size * sy,
            x: MARK * (0.5 - EYE_X) * lean,
            y: dy + MARK * (0.5 - EYE_Y) * lean,
            whole,
            name,
            rise,
            bloom,
        }
    }
    pub fn view(&self, tree: &Tree, item: &Item, env: DrawEnv) -> El {
        let id = item.id;
        let (w, h) = (num(item, "width"), num(item, "height"));
        let t = if self.phase == "Covering" {
            0.
        } else {
            self.elapsed(self.start)
        };
        let p = self.elapsed(self.phase_at);
        let reduced = env.reduced_motion || self.reduced;
        if self.phase == "Opening" && self.opened(p, reduced) {
            return col().key(id.to_string()).w_full().h_full().inert();
        }
        let mut setup = None;
        let dark = self.art.dark;
        let base = hex(paper(dark)).unwrap();
        let mut page = col()
            .key(id.to_string())
            .w_full()
            .h_full()
            .fill(base)
            .clip_rounded(0.)
            .instant_changes();
        #[cfg(target_os = "windows")]
        {
            // While it builds a press anywhere goes on to the end, as the page's own does.
            let skips = self.welcome.is_some() && self.building();
            page = page.children(super::desktop::title_strip(tree, move |tree| {
                if skips {
                    tree.event(id, "pointerdown")
                }
            }))
        }
        if let Some(art) = &self.welcome
            && self.phase != "Opening"
        {
            let building = self.building();
            let returning = self.phase == "Returning";
            let time = if reduced || !building {
                self.build_duration
            } else {
                t.min(self.build_duration)
            };
            // RGB24 is exactly representable in a float. Zero selects the original launch palette.
            let stop = |key: &str| {
                item.attrs
                    .get(key)
                    .and_then(|v| v.strip_prefix('#'))
                    .and_then(|v| u32::from_str_radix(v, 16).ok())
                    .unwrap_or_default() as f32
            };
            page = page.fill(hex("#0a090b").unwrap()).child(
                col()
                    .absolute(0., 0.)
                    .w(w)
                    .h(h)
                    .effect(super::metal::RIBBON)
                    .effect_data([
                        time,
                        self.build_duration,
                        stop("ribbonStart"),
                        stop("ribbonEnd"),
                    ])
                    .inert(),
            );
            if building {
                let v = if reduced {
                    fade((t - self.first_beat) / 0.4)
                } else {
                    fade((t - 0.66) / 1.7) * (1. - fade((t - 4.05) / 1.02))
                };
                let side = (w.min(h) * 0.24).clamp(148., 320.);
                page = page
                    .child(
                        col()
                            .absolute((w - side) / 2., (h - side) / 2.)
                            .w(side)
                            .h(side)
                            .pixels(&art.mark)
                            .opacity(v)
                            .inert(),
                    )
                    .press_on_down()
                    .on_press(move |s: &mut Tree, tx: &mut rune::Tx| {
                        s.event(id, "pointerdown");
                        tx.live_only()
                    });
            }
            for key in &item.children {
                if tree.nodes[key].class(cls::OB_LAYER) || tree.nodes[key].class(cls::OB_INVITATION)
                {
                    let mut child = tree.element(*key, env);
                    if self.phase == "Onboarding" && !reduced {
                        child = child.offset(-w * 0.5 * (1. - ease(p / 0.55)), 0.);
                    }
                    page = page.child(child);
                }
            }
            if !returning {
                return page;
            }
            // The very same paper, grain and complete mark continue under the opening mask.
            setup = Some(page);
            page = col()
                .absolute(0., 0.)
                .w(w)
                .h(h)
                .fill(base)
                .layer_opacity(fade(p / 0.48))
                .inert();
        }
        let pose = self.pose(item, t, p, reduced);
        // Shape the wordmark and compile the blur pipeline on the still
        // cover, in the paper colour under the grain, before the first note.
        let wordmark = |rise: f32| {
            text("Bark")
                .key("intro-wordmark")
                .absolute(
                    (w - 120.) / 2.,
                    h / 2. + MARK * 0.35 + 26. + 10. * (1. - rise),
                )
                .w(120.)
                .align(rune::Align::Center)
                .font(TextStyle::new(28., 600.).tracking(-0.28))
                .blur(6. * (1. - rise))
                .inert()
        };
        if !reduced && self.building() && t == 0. {
            page = page.child(wordmark(0.).color(base));
        }
        if pose.bloom > 0. {
            let fade = if reduced {
                pose.bloom
            } else {
                pose.bloom.powi(3)
            };
            page = page.child(
                col()
                    .absolute(0., 0.)
                    .w(w)
                    .h(h)
                    .pixels(&self.art.bloom)
                    .opacity(fade)
                    .inert(),
            );
            if !reduced && pose.bloom < 1. {
                let grow = 0.28 + 1.25 * pose.bloom;
                page = page.child(
                    col()
                        .absolute(w * (1. - grow) * 0.5, h * (1. - grow) * 0.5)
                        .w(w * grow)
                        .h(h * grow)
                        .pixels(&self.art.wave)
                        .opacity(pose.bloom * (1. - fade))
                        .inert(),
                );
            }
        }
        if let Some(grain) = &tree.grain {
            for y in 0..(h / TILE).ceil() as usize {
                for x in 0..(w / TILE).ceil() as usize {
                    page = page.child(
                        col()
                            .absolute(x as f32 * TILE, y as f32 * TILE)
                            .w(TILE)
                            .h(TILE)
                            .pixels(grain)
                            .opacity(0.38 * env.grain_scale)
                            .inert(),
                    );
                }
            }
        }
        if pose.w > 0.01 {
            page = page.child(
                col()
                    .key("intro-dog")
                    .absolute((w - pose.w) / 2. + pose.x, (h - pose.h) / 2. + pose.y)
                    .w(pose.w)
                    .h(pose.h)
                    .pixels(&self.art.dog)
                    .opacity(pose.whole)
                    .inert(),
            );
        }
        if pose.name > 0. {
            page = page.child(
                wordmark(pose.rise)
                    .color(hex(ink(dark)).unwrap())
                    .opacity(pose.name),
            );
        }
        if self.building() {
            page = page.press_on_down().on_press(move |s: &mut Tree, tx: &mut rune::Tx| {
                s.event(id, "pointerdown");
                tx.live_only()
            })
        }
        if let Some(setup) = setup {
            setup.child(page)
        } else {
            page
        }
    }
}
struct Pose {
    w: f32,
    h: f32,
    x: f32,
    y: f32,
    whole: f32,
    name: f32,
    rise: f32,
    bloom: f32,
}

fn hop_pose(t: f32) -> (f32, f32, f32) {
    let mut last = (0., 1., 1., 0.);
    for next in [
        (0.22, 1.07, 0.90, 0.),
        (0.55, 0.96, 1.05, -0.09),
        (0.80, 1.03, 0.97, 0.),
        (1., 1., 1., 0.),
    ] {
        if t <= next.0 {
            let v = (t - last.0) / (next.0 - last.0);
            let v = bezier(v, 0.3, 0., 0.3, 1.);
            let mix = |a: f32, b: f32| a + (b - a) * v;
            return (
                mix(last.1, next.1),
                mix(last.2, next.2),
                mix(last.3, next.3),
            );
        }
        last = next
    }
    (1., 1., 0.)
}

// Snapshots and hit tests consume complete patch logs in one turn. Sample the
// requested instant without sleeping or depending on shader compilation time:
// `build` seconds after the first frame of the build, `phase` into the phase.
impl Scene {
    // The offscreen tools' alone (`--fixture`, `--stream`), and the tests'.
    #[cfg_attr(not(feature = "offscreen"), allow(dead_code))]
    pub fn sample_at(&mut self, build: f32, phase: f32) {
        let now = Instant::now();
        let ago = |seconds: f32| {
            now.checked_sub(std::time::Duration::from_secs_f32(seconds.clamp(0., 10.)))
                .unwrap_or(now)
        };
        self.frame_at = now;
        self.start = ago(build);
        self.phase_at = ago(phase);
        // A step comes in with the steps and is long gone by the time the mark steps back.
        self.step_at = if self.phase == "Onboarding" {
            self.phase_at
        } else {
            self.start
        };
        self.leave_at = self.step_at;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn replay_beats_and_reveal_keep_the_eye_anchored() {
        let mut item = Item {
            id: 1,
            tag: "div".into(),
            text: None,
            version: 0,
            gradient: None,
            key: String::new(),
            parsed: None,
            children: vec![],
            attrs: [
                ("phase", "Building"),
                ("dot", "0.3"),
                ("ear", "1.15"),
                ("bloom", "1.57"),
                ("wordmark", "1.9"),
                ("reveal", "2.6"),
                ("revealLength", "0.8"),
                ("width", "1440"),
                ("height", "900"),
            ]
            .into_iter()
            .map(|(k, v)| (k.into(), v.into()))
            .collect(),
        };
        let mut scene = Scene::new(&item, None);
        scene.observe(&item, None);
        assert!((scene.idle_delay().unwrap() - 0.2).abs() < 0.001);
        scene.sample_at(0.8, 0.8);
        assert!(scene.idle_delay().is_none());
        scene.advance(true, 0.);
        assert!(!scene.ticking);
        scene.advance(false, 0.);
        assert!(scene.ticking);
        let sample = |t| scene.pose(&item, t, t, false);
        assert!(sample(0.2).w.abs() < 0.001);
        let growing = sample(0.56);
        assert!((growing.w / MARK - 1.087401).abs() < 0.0001);
        assert!((growing.y + 0.1 * growing.h - 0.1 * MARK).abs() < 0.001);
        assert_eq!(growing.whole, 1.);
        let crouch = sample(1.15 + 0.56 * 0.22);
        assert!((crouch.w - 1.07 * MARK).abs() < 0.001);
        assert!((crouch.y + 0.35 * crouch.h - 0.35 * MARK).abs() < 0.001);
        let apex = sample(1.15 + 0.56 * 0.55);
        assert!((apex.y + 0.35 * apex.h - 0.26 * MARK).abs() < 0.001);
        assert_eq!(apex.whole, 1.);
        assert!((sample(2.25).rise - 0.95481).abs() < 0.0001);
        assert_eq!(sample(1.46).bloom, 0.);
        assert!(sample(2.6).name > 0.99);
        assert_eq!(scene.pose(&item, 1.46, 1.46, true).y, 0.);
        item.attrs.insert("phase".into(), "Opening".into());
        scene.observe(&item, None);
        scene.advance(false, 0.);
        assert!(scene.ticking);
        for frame in 0..=116 {
            let p = frame as f32 / 144.;
            let pose = scene.pose(&item, 5., p, false);
            assert!((pose.x + (EYE_X - 0.5) * pose.w + 26.3475).abs() < 0.001);
            assert!((pose.y + (EYE_Y - 0.5) * pose.h + 32.7375).abs() < 0.001);
            assert_eq!(pose.rise, 1.);
        }
        assert!((scene.pose(&item, 5., 0.8, false).w - 1.22 * MARK).abs() < 0.001);
        assert_eq!(scene.pose(&item, 5., 0.5, true).w, MARK);
        // It draws every frame while any of the mark is still under the mask.
        scene.sample_at(5., 0.2);
        scene.advance(false, 0.);
        assert!(scene.ticking && scene.idle_delay().is_none());
        // Once the mask has passed the mark it rests, and wakes as the window clears.
        scene.sample_at(5., 0.4);
        scene.advance(false, 0.);
        let rest = scene.idle_delay().unwrap() as f32;
        assert!(
            scene.ticking
                && !scene.opened(0.399 + rest, false)
                && scene.opened(0.401 + rest, false)
        );
        scene.sample_at(5., 0.401 + rest);
        scene.advance(false, 0.);
        assert!(!scene.ticking && scene.idle_delay().is_none());
        // The fade that stands in for the reveal is shorter, and still from its start.
        assert!(!scene.opened(0.25, true) && scene.opened(0.3, true));
        scene.sample_at(5., 0.1);
        scene.advance(true, 0.);
        assert!(scene.ticking && (scene.idle_delay().unwrap() - 0.2).abs() < 0.001);
        scene.sample_at(5., 0.35);
        scene.advance(true, 0.);
        assert!(!scene.ticking && scene.idle_delay().is_none());
    }

    #[test]
    fn a_skipped_build_never_pops() {
        let mut item: Item = serde_json::from_value(serde_json::json!({
            "id": 1, "tag": "div", "children": [],
            "attrs": {
                "class": "intro replay opening", "phase": "Building", "dot": "0.3",
                "ear": "1.15", "bloom": "1.57", "wordmark": "1.9", "reveal": "2.6",
                "revealLength": "0.8", "width": "1440", "height": "900"
            }
        }))
        .unwrap();
        let mut scene = Scene::new(&item, None);
        scene.observe(&item, None);
        let building = scene.pose(&item, 0.4, 0.4, false);
        // An early replay skip continues the scale of the full mark through the opening.
        scene.phase = "Opening".into();
        let opening = scene.pose(&item, 0.4, 0., false);
        assert_eq!(opening.w, building.w);
        assert_eq!((opening.whole, opening.name, opening.bloom), (1., 0., 0.));
        assert!(scene.pose(&item, 0.5, 0.1, false).w > opening.w);
        // Returning from setup always opens on the complete, settled mark.
        item.attrs.insert("class".into(), "intro settled".into());
        let settled = scene.pose(&item, 0.4, 0., false);
        assert_eq!((settled.w, settled.whole, settled.name), (MARK, 1., 1.));
    }

    #[test]
    fn welcome_holds_the_invitation_and_rests_after_the_gallery_slides_in() {
        let mut item:Item=serde_json::from_value(serde_json::json!({
            "id":1,"tag":"div","children":[],
            "attrs":{"class":"intro tour","tour":"1","phase":"Building","invitation":"5.13","dot":"0.3","reveal":"2.6"}
        })).unwrap();
        let mut scene = Scene::new(&item, None);
        scene.observe(&item, None);
        scene.sample_at(4., 4.);
        scene.advance(false, 0.);
        assert!(scene.ticking);
        scene.advance(true, 0.);
        assert!(!scene.ticking);
        for (phase, duration) in [("Invitation", 0.65), ("Onboarding", 1.35)] {
            item.attrs.insert("phase".into(), phase.into());
            scene.observe(&item, None);
            scene.sample_at(6., duration - 0.1);
            scene.advance(false, 0.);
            assert!(scene.ticking);
            scene.sample_at(7., duration + 0.1);
            scene.advance(false, 0.);
            assert!(!scene.ticking);
        }
    }

    #[test]
    fn onboarding_rests_after_the_last_child() {
        let mut step: Item = serde_json::from_value(serde_json::json!({
            "id": 2, "tag":"div", "attrs":{"class":"ob-step","welcomeDelay":"1"}, "children":[3,4,5,6,7,8]
        })).unwrap();
        let mut scene = Scene::new(&step, None);
        scene.id = 1;
        scene.phase = "Onboarding".into();
        scene.observe(&step, None);
        scene.sample_at(0.75, 0.75);
        scene.advance(false, 0.);
        assert!(scene.ticking);
        step.id = 9;
        step.attrs.remove("welcomeDelay");
        step.children.truncate(3);
        scene.observe(&step, None);
        assert!((scene.step_duration - 0.56).abs() < 0.001);
        // The step has settled, but the dots at the window's foot are still fading in.
        scene.sample_at(0.6, 0.6);
        scene.advance(false, 0.);
        assert!(scene.ticking);
        scene.sample_at(0.75, 0.75);
        scene.advance(false, 0.);
        assert!(!scene.ticking);
    }

    #[test]
    fn full_cut_keeps_the_ear_and_hind_leg_open() {
        let pixels = rune::image::svg_rgba_cover(DOG.as_bytes(), 256).unwrap();
        let alpha = |x: usize, y: usize| pixels[4 * (y * 256 + x) + 3];
        assert_eq!(alpha(81, 70), 0, "eye");
        assert_eq!(alpha(129, 90), 255, "ear");
        assert_eq!(alpha(110, 90), 0, "gap around ear");
        assert_eq!(alpha(128, 198), 0, "hind leg");
    }
}
