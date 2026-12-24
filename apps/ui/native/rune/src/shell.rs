use super::contract::cls;
use super::contract::rows as forms;
use super::{DrawEnv, Glyph, Item, Tree, glyph, paint, rows};
use rune::{Beat, Color, Curve, Easing, El, ImageCache, LoopSpec, Pixels, Sequence, Span, col, rich, row};

// `.window-button::before` and `::after`, each its own shape at 55% black, so they darken where
// they cross. Close: two 8 by 1.2 bars with round ends, a quarter turn apart.
const CLOSE: &[u8] = br#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 14 14" stroke="black" stroke-opacity="0.55" stroke-width="1.2" stroke-linecap="round"><path d="M4.6 4.6L9.4 9.4"/><path d="M4.6 9.4L9.4 4.6"/></svg>"#;
// Zoom: two 4 point triangles pointing in, each 1.3 from the middle, as the system's "exit full screen".
const ZOOM: &[u8] = br#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 14 14" fill-opacity="0.55"><path d="M7.7 3.7V7.7H3.7Z"/><path d="M6.3 10.3V6.3H10.3Z"/></svg>"#;
// How many inks and sizes of one glyph stay rendered. A theme being dragged repaints each
// glyph in a new ink on every step, so the oldest goes.
const GLYPH_INKS: usize = 8;

impl Tree {
    /// A bundled glyph's pixels `width` points across in `ink`, its outline in `line` where it
    /// names a second ink (`silver`).
    pub(super) fn glyph(
        &self,
        cache: &ImageCache,
        name: &str,
        width: f32,
        ink: &str,
        line: Option<&str>,
    ) -> Pixels {
        let mut glyphs = self.glyphs.borrow_mut();
        if let Some(hit) = glyphs.get(name).and_then(|drawn| {
            drawn
                .iter()
                .find(|g| g.width == width && g.ink == ink && g.line.as_deref() == line)
        }) {
            return hit.pixels.clone();
        }
        // A bundled glyph by its name, or an icon's own markup, drawn in the ink it leaves to its part.
        let mut source = if name.starts_with("<svg") {
            name.replace("currentColor", ink)
        } else {
            glyph(name).replace("black", ink)
        };
        if let Some(line) = line {
            source = source.replace("silver", line);
        }
        let pixels = cache.svg(source.as_bytes(), width, 2.).pixels().clone();
        let drawn = glyphs.entry(name.to_owned()).or_default();
        if drawn.len() == GLYPH_INKS {
            drawn.remove(0);
        }
        drawn.push(Glyph {
            ink: ink.to_owned(),
            line: line.map(str::to_owned),
            width,
            pixels: pixels.clone(),
        });
        pixels
    }
}

impl Tree {
    /// `.address:is(:hover, :focus-within)`: the pointer on it, or the keyboard's ring inside it.
    pub(super) fn address_open(&self) -> bool {
        self.address_hover || self.keyed.address
    }

    /// A `swap` child shows only at rest or only under the pointer (`rest`, `hover`): the top
    /// bar's address reads as the page's title until the pointer is on it, and as its path then.
    pub(super) fn swapped_out(&self, child: &Item) -> bool {
        match child.attrs.get("swap").map(String::as_str) {
            Some("rest") => self.address_open(),
            Some("hover") => !self.address_open(),
            _ => false,
        }
    }

    /// `line`: a part whose `run` children read on as one line of text that ends in an
    /// ellipsis, as a `nowrap` block with `text-overflow: ellipsis` sets its spans. Each run
    /// keeps its own ink. A child that is not a run (a chip) stays a box before the text.
    pub(super) fn line(&self, item: &Item, env: DrawEnv) -> El {
        fn gather(tree: &Tree, item: &Item, into: &mut String) {
            if let Some(text) = &item.text {
                into.push_str(text);
            }
            for child in item.children.iter().filter_map(|id| tree.nodes.get(id)) {
                gather(tree, child, into);
            }
        }
        let ink = |item: &Item| item.attrs.get("color").and_then(|v| self.tint(v));
        let mut boxes = row();
        let mut content = String::new();
        let mut spans = Vec::new();
        for (&id, child) in item
            .children
            .iter()
            .filter_map(|id| Some((id, self.nodes.get(id)?)))
            .filter(|(_, child)| !child.attrs.contains_key("hidden") && !self.swapped_out(child))
        {
            if !child.attrs.contains_key("run") {
                boxes = boxes.child(self.element(id, env));
                continue;
            }
            let start = content.len();
            gather(self, child, &mut content);
            let mut span = Span::new(start, content.len());
            span.color = ink(child);
            spans.push(span);
        }
        let text = rich(content, spans)
            .key("runs")
            .truncate()
            .shrink()
            .color(ink(item).unwrap_or(Color::BLACK))
            .font(paint::font(item));
        boxes.child(text)
    }
}

/// One picture at rest and another while the hover group it is in is hovered, each fading as
/// the other shows: a glyph whose ink follows `:hover { color }`.
pub(super) fn crossfade(rest: &Pixels, hovered: &Pixels) -> El {
    let layer = |pixels: &Pixels, at_rest: f32, under: f32| {
        col()
            .absolute(0., 0.)
            .w_full()
            .h_full()
            .pixels(pixels)
            .group_opacity(at_rest, under)
            .a11y_hidden()
    };
    // Dissolving adds the two, so the glyph keeps its weight halfway between its inks.
    col()
        .dissolve()
        .child(layer(rest, 1., 0.).key("rest"))
        .child(layer(hovered, 0., 1.).key("hovered"))
}

// `--address-reveal`: `220ms cubic-bezier(0.32, 0.72, 0, 1)`.
const REVEAL: f32 = 0.22;
const EASE: Easing = Easing::cubic(0.32, 0.72, 0., 1.);
// `shine-orbit`: once round the pill in 1.8s.
const ORBIT: f64 = 1.8;
// `.address-rim > i` and `.address-shine > b`: a round light 72 points across.
const GLOW: f32 = 36.;

/// A track along one long edge of the pill and the two lights that cross it: one, and a dimmer
/// one half a turn behind (`:last-child`). A light crosses the top edge in half a turn and
/// comes back along the bottom in the other half, so the four loops read as two lights going
/// round. `middle` is the edge's distance from the track's top.
fn lights(track: El, middle: f32, back: bool, stops: [(f32, Color); 3]) -> El {
    let light = |name: &'static str, from: f32, strength: f32| {
        let to = if back { from - 2. } else { from + 2. };
        col()
            .key(name)
            .absolute(0., 0.)
            .w_full()
            .h_full()
            .opacity(strength)
            .child(
                col()
                    .absolute(-GLOW, middle - GLOW)
                    .w(2. * GLOW)
                    .h(2. * GLOW)
                    .radial_gradient([0.5, 0.5], GLOW, stops),
            )
            .looping(LoopSpec::slide(ORBIT, [from, 0.], [to, 0.]).easing(Easing::LINEAR))
    };
    let start = if back { 2. } else { 0. };
    track
        .child(light("lead", start, 1.))
        .child(light("trail", start - 1., 0.45))
}

/// `.address-shine`: while the page loads, the sidebar's address catches the light. A faint
/// hairline all the way round, a streak that glides along the rim with a dimmer one opposite
/// it, and a soft bloom inside under each. The streaks light the pill's long edges; they do
/// not follow its short rounded ends, which the bloom carries them across.
fn shine(color: Color, radius: f32, corner: paint::Corner, reduced: bool) -> El {
    let frame = corner.on(col().key("shine").absolute(0., 0.).w_full().h_full())
        .inert()
        .a11y_hidden();
    let frame = paint::hairline(frame, 1., color.alpha(0.14));
    // `prefers-reduced-motion`: the lights go and the hairline stays.
    if reduced {
        return frame;
    }
    let clear = color.alpha(0.);
    let streak = [(0., color), (0.45, color.alpha(0.4)), (1., clear)];
    let bloom = [
        (0., color.alpha(0.22)),
        (0.5, color.alpha(0.11)),
        (1., clear),
    ];
    let edge = |name: &'static str, bottom: bool, height: f32| {
        let (top, foot) = if bottom {
            (None, Some(0.))
        } else {
            (Some(0.), None)
        };
        col()
            .key(name)
            .pin(Some(radius), top, Some(radius), foot)
            .h(height)
    };
    const FADE: &[Beat] = &[Beat::new(0.).opacity(0.), Beat::new(0.18)];
    frame
        .clip_rounded(corner.radius)
        .sequence(Sequence::new(FADE))
        .child(lights(edge("bloom-top", false, 1.), 0., false, bloom))
        .child(lights(edge("bloom-foot", true, 1.), 1., true, bloom))
        .child(lights(
            edge("rim-top", false, 1.2).clip_rounded(0.),
            0.6,
            false,
            streak,
        ))
        .child(lights(
            edge("rim-foot", true, 1.2).clip_rounded(0.),
            0.6,
            true,
            streak,
        ))
}

/// `.address.loading::after`: a light gliding along the field's bottom edge while the page
/// loads, half the field wide, from off one end to off the other every 1.1s.
fn loading_bar(color: Color) -> El {
    let clear = color.alpha(0.);
    let light = col()
        .key("light")
        .w_frac(0.5)
        .h_full()
        .linear_gradient(
            std::f32::consts::FRAC_PI_2,
            [(0., clear), (0.5, color), (1., clear)],
        )
        .looping(LoopSpec::slide(1.1, [-1., 0.], [2., 0.]));
    col()
        .key("loading")
        .pin(Some(8.), None, Some(8.), Some(0.))
        .h(2.)
        .radius(1.)
        .clip_rounded(1.)
        .inert()
        .a11y_hidden()
        .child(light)
}

/// `card`, "top right bottom radius": a frame out of flow that casts the page's shadow round
/// parts that read as one card (`.app::before` round the top bar and the page). It starts at
/// `left`, where the part's own content does.
fn card([top, right, bottom, radius]: [f32; 4], left: f32, dark: bool) -> El {
    let frame = col()
        .key("card")
        .pin(Some(left), Some(top), Some(right), Some(bottom))
        .fill(paint::CLEAR)
        .inert()
        .a11y_hidden();
    // The page's own corners are the same squircle (`squircle` in `Host.swift`).
    paint::elevate(paint::Corner::of(radius, None, false).on(frame), "page", dark, &|_| None)
}

pub(super) fn decorate(mut el: El, item: &Item, tree: &Tree, env: DrawEnv) -> El {
    let class = item.tokens("class");
    if let Some(card_row) =
        rows::attr::<f32, 4>(forms::CARD, item.attrs.get("card").map(String::as_str))
    {
        let padding = || item.attrs.get("padding-left")?.parse::<f32>().ok();
        // The page's left edge follows the sidebar while it slides.
        let left = match tree.sidebar_left {
            Some(x) if class(cls::CONTENT) => x,
            _ => padding().unwrap_or(0.),
        };
        let dark = tree.palette.get("scheme").is_some_and(|s| s == "dark");
        el = el.child(card(card_row.all(), left, dark));
    }
    let number = |key: &str| item.attrs.get(key)?.parse::<f32>().ok();
    let color = |key: &str| item.attrs.get(key).and_then(|v| tree.tint(v));
    // `tucked`, "right slide": buttons that take room at the address's end only while the
    // pointer is on it. Until then they wait there out of flow, `right` from its right edge,
    // so the text runs on under them. They fade `slide` further along and glide in from there.
    if let Some(tucked) =
        rows::attr::<f32, 2>(forms::TUCKED, item.attrs.get("tucked").map(String::as_str))
    {
        let [right, slide] = tucked.numbers;
        let mut buttons = item.children.iter().filter_map(|id| tree.nodes.get(id));
        // `:has(.copied)`: they stay, and keep their room, while Copy Link shows its check.
        let copied = buttons.any(|button| button.class(cls::COPIED));
        let shown = copied || tree.address_open();
        if copied {
            el = el.group_opacity(1., 1.);
        } else if !shown {
            el = el.pin(None, Some(0.), right, Some(0.));
        }
        if let Some(slide) = slide {
            el = el.offset(if shown { 0. } else { slide }, 0.);
            if !env.reduced_motion {
                el = el.offset_motion(Curve::tween(REVEAL, EASE));
            }
        }
    }
    if let Some(light) = color("shine") {
        let radius = number("radius").unwrap_or(0.);
        let corner = item.corner().unwrap_or(paint::Corner::of(radius, None, false));
        el = el.child(shine(light, radius, corner, env.reduced_motion));
    }
    if let Some(light) = color("loadingBar") {
        el = el.child(loading_bar(light));
    }
    if class(cls::FAVORITES_ZONE) && !class(cls::EMPTY) {
        // Preserve room for New Tab and at least one row in short windows.
        el = el.shrink().min_h(48.);
    } else if class(cls::TAB_SCROLL) {
        el = el.min_h(108.);
    } else if class(cls::WINDOW_BUTTONS) {
        el = el.hover_group()
    } else if class(cls::WINDOW_BUTTON) {
        el = paint::hairline(el, 0.5, Color::BLACK.alpha(0.18));
        // As the system's: hovering the group shows the glyph of each button that does something.
        if let Some(cache) = &tree.images
            && !class(cls::MINIMIZE)
            && !item.attrs.contains_key("disabled")
        {
            let icon = cache.svg(if class(cls::CLOSE) { CLOSE } else { ZOOM }, 14., 2.);
            el = el.child(
                col()
                    .absolute(0., 0.)
                    .w(14.)
                    .h(14.)
                    .pixels(icon.pixels())
                    .group_opacity(0., 1.)
                    .a11y_hidden(),
            );
        }
    } else if class(cls::SPLIT_DROP_PREVIEW) || (class(cls::SPLIT_PANE) && class(cls::FOCUSED)) {
        if let Some(color) = tree.palette_color("focus") {
            el = if class(cls::SPLIT_DROP_PREVIEW)
                && (class(cls::REPLACE) || item.attrs.contains_key("snapshot"))
            {
                // Keep the preview image or the pane being replaced visible inside the ring.
                el.outline(2., -2., color)
            } else if class(cls::SPLIT_DROP_PREVIEW) {
                el.fill(color.alpha(0.22)).outline(2., -2., color)
            } else {
                // `.split-pane.focused::before`: 2 wide, 3 clear of the pane. Only macOS rounds its
                // pages: round a square one, a rounded ring would run under its corners.
                #[cfg(not(target_os = "macos"))]
                let el = el.radius(0.);
                el.outline(2., 3., color)
            };
        }
        if class(cls::SPLIT_DROP_PREVIEW) && !env.reduced_motion {
            const FADE: &[Beat] = &[Beat::new(0.).opacity(0.), Beat::new(0.14)];
            el = el.sequence(Sequence::new(FADE));
        }
    } else if class(cls::EMPTY_START) && !env.reduced_motion {
        const APPEAR: &[Beat] = &[Beat::new(0.).opacity(0.).scale(0.985), Beat::new(0.42)];
        el = el.sequence(Sequence::new(APPEAR));
    }
    el
}

#[cfg(test)]
mod tests {
    use super::super::{Patch, Tree, view};
    use super::GLYPH_INKS;
    use rune::{Env, ImageCache, Runtime};
    use serde_json::json;
    use std::sync::Arc;

    // The top bar's address: host, title and path as runs of one line, then its buttons.
    fn address(hover: bool) -> Runtime<Tree> {
        shown(hover, "address-button")
    }

    fn shown(hover: bool, copy: &str) -> Runtime<Tree> {
        let mut tree = Tree::default();
        tree.apply(Patch {
            put: serde_json::from_value(json!([
                {"id":0,"tag":"root","attrs":{},"children":[1]},
                {"id":1,"tag":"div","attrs":{"class":"address","axis":"row","width":"300","height":"28"},
                    "children":[2,9]},
                {"id":2,"tag":"button","attrs":{"line":"1","grow":"1","height":"28"},"children":[3,5,7]},
                {"id":3,"tag":"span","attrs":{"run":"1"},"children":[4]},
                {"id":4,"tag":"text","text":"example.org","attrs":{},"children":[]},
                {"id":5,"tag":"span","attrs":{"run":"1","swap":"rest"},"children":[6]},
                {"id":6,"tag":"text","text":" / Title","attrs":{},"children":[]},
                {"id":7,"tag":"span","attrs":{"run":"1","swap":"hover"},"children":[8]},
                {"id":8,"tag":"text","text":"/path","attrs":{},"children":[]},
                {"id":9,"tag":"div","attrs":{"tucked":"3 6","reveal":"1","width":"58","height":"28"},
                    "children":[10]},
                {"id":10,"tag":"button","attrs":{"class":copy,"width":"28","height":"28"},"children":[]},
            ]))
            .unwrap(),
            drop: vec![],
        });
        tree.address_hover = hover;
        let mut rt = Runtime::new(tree, view, (320., 240.), Env::new(false, 2.));
        rt.frame(1. / 60.);
        rt
    }

    fn part(rt: &Runtime<Tree>, key: &str) -> rune::ElementInfo {
        let found = rt
            .elements()
            .into_iter()
            .find(|e| e.key.as_deref() == Some(key));
        found.unwrap_or_else(|| panic!("no element {key}"))
    }

    #[test]
    fn the_address_reads_as_one_line_with_its_title_at_rest_and_its_path_under_the_pointer() {
        let rest = address(false);
        assert_eq!(
            part(&rest, "runs").text.as_deref(),
            Some("example.org / Title")
        );
        let over = address(true);
        assert_eq!(
            part(&over, "runs").text.as_deref(),
            Some("example.org/path")
        );
    }

    #[test]
    fn tucked_buttons_take_room_only_while_the_pointer_is_on_the_address() {
        // At rest the text has the whole field and the buttons wait over it, 3 from its end
        // and drawn 6 further along, where they glide in from.
        let rest = address(false);
        assert_eq!(part(&rest, "2").rect[2], 300.);
        assert_eq!(part(&rest, "9").rect[0], 300. - 3. - 58. + 6.);
        let over = address(true);
        assert_eq!(part(&over, "2").rect[2], 300. - 58.);
        assert_eq!(part(&over, "9").rect[0], 300. - 58.);
        assert_eq!(part(&rest, "9").opacity, 0.);
        // While Copy Link shows its check they stay, in their room, with the pointer away.
        let copied = shown(false, "address-button copied");
        assert_eq!(part(&copied, "2").rect[2], 300. - 58.);
        assert_eq!(part(&copied, "9").opacity, 1.);
    }

    // The tab list: what is above Today `above` tall, then Today (`flex: 1 0 auto`) with `rows` tabs.
    fn today(above: f32, rows: u64) -> f32 {
        let ids: Vec<u64> = (5..5 + rows).collect();
        let mut put = vec![
            json!({"id":0,"tag":"root","attrs":{},"children":[1]}),
            json!({"id":1,"tag":"div","attrs":{"class":"tab-scroll","grow":"1"},"children":[2,3]}),
            json!({"id":2,"tag":"div","attrs":{"height":above.to_string()},"children":[]}),
            json!({"id":3,"tag":"div","attrs":{"grow":"1","rigid":"1"},"children":[4]}),
            json!({"id":4,"tag":"ul","attrs":{"minHeight":"36"},"children":ids}),
        ];
        put.extend(ids.iter().map(|id| json!({"id":id,"tag":"li","attrs":{"height":"36"},"children":[]})));
        let mut tree = Tree::default();
        tree.apply(Patch {
            put: serde_json::from_value(json!(put)).unwrap(),
            drop: vec![],
        });
        let mut rt = Runtime::new(tree, view, (320., 240.), Env::new(false, 2.));
        rt.frame(1. / 60.);
        part(&rt, "3").rect[3]
    }

    #[test]
    fn today_takes_the_room_under_its_tabs_and_keeps_their_height_under_a_long_list() {
        // The list is 240 tall: Today has what the rows above it leave, to drop a tab on.
        assert_eq!(today(40., 2), 200.);
        assert_eq!(today(40., 0), 200.);
        // With no room left it is as tall as its tabs, and a row's height with none.
        assert_eq!(today(300., 3), 108.);
        assert_eq!(today(300., 0), 36.);
    }

    #[test]
    fn the_sidebar_s_edges_and_title_bar_move_the_window_and_what_is_in_it_does_not() {
        let mut tree = Tree::default();
        tree.apply(Patch {
            put: serde_json::from_value(json!([
                {"id":0,"tag":"root","attrs":{},"children":[1]},
                {"id":1,"tag":"aside","children":[2,4],"attrs":{"drag":"drag","width":"200",
                    "height":"200","padding-left":"8","padding-right":"8","padding-bottom":"6"}},
                {"id":2,"tag":"div","children":[3],"attrs":{"drag":"drag","axis":"row","height":"44"}},
                {"id":3,"tag":"button","children":[],
                    "attrs":{"events":"click","width":"28","height":"28"}},
                {"id":4,"tag":"div","children":[],"attrs":{"drag":"none","grow":"1"}},
            ]))
            .unwrap(),
            drop: vec![],
        });
        let mut rt = Runtime::new(tree, view, (320., 240.), Env::new(false, 2.));
        rt.frame(1. / 60.);
        let mut moves = |x: f32, y: f32| {
            rt.pointer_move(x, y);
            rt.pointer_down(x, y);
            let moved = rt.take_titlebar_action().is_some();
            rt.pointer_up(x, y);
            rt.frame(1. / 60.);
            moved
        };
        // `.sidebar` and `.titlebar` are `-webkit-app-region: drag`.
        assert!(moves(4., 120.), "the sidebar's own edge");
        assert!(moves(120., 20.), "the title bar between its buttons");
        // `button` and `.sidebar > *` are `no-drag`: the tabs' blank space is theirs to drop on.
        assert!(!moves(20., 14.), "a button in the title bar");
        assert!(!moves(100., 120.), "blank space in the sidebar's list");
    }

    #[test]
    fn a_glyph_is_drawn_once_for_each_ink_and_the_oldest_ink_goes() {
        let cache = ImageCache::new(Arc::new(|| {}));
        let tree = Tree::default();
        let drawn = |name: &str| tree.glyphs.borrow().get(name).map_or(0, Vec::len);
        tree.glyph(&cache, "icon-back", 16., "#111111", None);
        tree.glyph(&cache, "icon-back", 16., "#111111", None);
        assert_eq!(drawn("icon-back"), 1);
        // The ink under the pointer is its own picture, and so is another size.
        tree.glyph(&cache, "icon-back", 16., "#eeeeee", None);
        tree.glyph(&cache, "icon-back", 12., "#111111", None);
        assert_eq!(drawn("icon-back"), 3);
        for step in 0..GLYPH_INKS {
            tree.glyph(&cache, "icon-back", 16., &format!("#0000{step:02x}"), None);
        }
        assert_eq!(drawn("icon-back"), GLYPH_INKS);
        let kept = tree.glyphs.borrow();
        assert!(kept["icon-back"].iter().all(|glyph| glyph.ink != "#111111"));
    }
}
