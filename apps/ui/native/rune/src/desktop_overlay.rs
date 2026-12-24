//! Child windows are opaque on X11 and Windows. Limit an overlay to the panels Rune drew, in device
//! pixels. The frame includes moving and exiting panels, even after a patch drops them. X11 cuts every
//! overlay so, and Windows the one that shows a tab dragged over the page (`cut`).
use crate::contract::cls;
use crate::{Tree, paint};
use rune::{Cx, El, Runtime};
use rune::render::{Instance, Kind};
use std::f32::consts::{FRAC_1_SQRT_2, FRAC_PI_4};

// The window has no alpha, so what fades in it fades over the colour the frame is cleared to, which is the
// root's own and black without one. The fill itself is clear, and so is no panel.
pub(super) fn view(tree: &Tree, cx: &mut Cx<Tree>) -> El {
    let root = crate::view(tree, cx);
    match tree.tint("sheet") {
        Some(sheet) => root.fill(sheet.alpha(0.)),
        None => root,
    }
}

/// Whether a tab is dragged over the page, which must stay in sight under what the drag shows.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub(super) fn carries(tree: &Tree) -> bool {
    tree.nodes
        .values()
        .any(|item| item.class(cls::SPLIT_DROP_SURFACE))
}

/// What Windows cuts the overlay to, or `None` for the whole of it: what a dragged tab draws, but for the
/// page `carried` on the pointer, which leans and has a window of its own (`carry.rs`), and nothing
/// while the overlay draws nothing, or it would be a blank sheet over the page from when it is raised until
/// its first frame.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub(super) fn cut(rt: &Runtime<Tree>, carried: bool) -> Option<Vec<[i32; 4]>> {
    if carries(&rt.state) {
        return Some(shape_of(rt, !carried));
    }
    let (width, height) = (
        rt.viewport.0 * rt.env.scale,
        rt.viewport.1 * rt.env.scale,
    );
    let sheet = |paint: &Instance| {
        let [x, y, w, h] = paint.rect;
        x <= 0. && y <= 0. && x + w >= width && y + h >= height
    };
    let blank = rt.state.intro.is_none()
        && rt.instances.iter().all(|paint| {
            matches!(paint.kind(), Some(Kind::Layer | Kind::LayerEnd)) || sheet(paint)
        });
    blank.then(Vec::new)
}

// A backdrop fills its parent, which may itself be just a card. Only the
// frontmost backdrop under the pointer gets the press.
#[cfg(any(target_os = "linux", test))]
pub(super) fn outside_press(tree: &Tree, x: f32, y: f32, secondary: bool) {
    let scale = tree.scale.get();
    let (x, y) = (x / scale, y / scale);
    for (id, bounds) in tree.backdrops.borrow().iter().rev() {
        let [l, t, w, h] = bounds.get();
        if x < l || x >= l + w || y < t || y >= t + h {
            continue;
        }
        let Some(item) = tree.nodes.get(id) else {
            continue;
        };
        let hears = item.tokens("events");
        if secondary {
            if hears("contextmenu") {
                tree.context_menu(item.id, x, y);
            }
        } else if item.attrs.contains_key("select") && item.attrs.contains_key("expanded") {
            tree.key(item.id, "Escape", rune::Mods::default());
        } else if hears("pointerdown") {
            tree.event(item.id, "pointerdown");
        } else if hears("click") {
            tree.activate(item.id);
        }
        break;
    }
}

// Left, top, right, bottom. Only the rectangles returned to X use width and height.
type Bounds = [i32; 4];

pub(super) fn shape(rt: &Runtime<Tree>) -> Vec<[i32; 4]> {
    shape_of(rt, true)
}

fn shape_of(rt: &Runtime<Tree>, leaning: bool) -> Vec<[i32; 4]> {
    let width = (rt.viewport.0 * rt.env.scale).round() as i32;
    let height = (rt.viewport.1 * rt.env.scale).round() as i32;
    let mut clip = [0., 0., width as f32, height as f32];
    // How what is drawn now is turned: by how much, and around which point.
    let mut turn = None;
    // Over a page, what is more gone than there as it fades is left out: it fades over the sheet's colour.
    let fades = carries(&rt.state);
    let mut faint = false;
    let mut layers = Vec::new();
    let mut panels: Vec<Bounds> = Vec::new();
    let mut boxes = Vec::new();
    for paint in &rt.instances {
        let kind = match paint.kind() {
            Some(Kind::LayerEnd) => {
                (clip, turn, faint) = layers.pop().unwrap_or((clip, None, false));
                continue;
            }
            Some(kind @ (Kind::Layer | Kind::Rect | Kind::Gradient | Kind::Image)) => kind,
            _ => continue,
        };
        // Grain tiles and scrolled content can extend far beyond the layer
        // that finally clips them (notably the Settings sidebar).
        let [l, t, r, b] = paint.clip;
        let [l, t, r, b] = [
            l.max(clip[0]),
            t.max(clip[1]),
            r.min(clip[2]),
            b.min(clip[3]),
        ];
        if kind == Kind::Layer {
            layers.push((clip, turn, faint));
            faint |= fades && paint.fill[3] < 0.5;
            let [_, angle, px, py] = paint.border;
            // What a turned layer holds is placed upright, so only what clips the layer clips it.
            if angle == 0. {
                clip = [l, t, r, b];
            } else {
                turn = Some((angle, [px, py]));
            }
            continue;
        }
        if faint {
            continue;
        }
        let [x, y, w, h] = paint.rect;
        let ring = kind == Kind::Rect
            && paint.fill[3] == 0.
            && paint.border[3] > 0.
            && paint.params[0] > 0.;
        if (paint.fill[3] == 0. && !ring) || w <= 0. || h <= 0. {
            continue;
        }
        if let Some((angle, pivot)) = turn {
            if !leaning {
                continue;
            }
            if angle.abs() == FRAC_PI_4 && w == h {
                tip(paint.rect, clip, &mut boxes);
            } else {
                turned(paint.rect, paint.radii[0], angle, pivot, clip, &mut boxes);
            }
            continue;
        }
        let left = x.max(l).floor() as i32;
        let top = y.max(t).floor() as i32;
        let right = (x + w).min(r).ceil() as i32;
        let bottom = (y + h).min(b).ceil() as i32;
        if right <= left || bottom <= top {
            continue;
        }
        // A translucent window-wide scrim would obscure everything below it.
        let bounds = [left, top, right, bottom];
        if kind == Kind::Rect
            && paint.fill[3] < 1.
            && paint.radii == [0.; 4]
            && bounds == [0, 0, width, height]
        {
            continue;
        }
        if panels
            .iter()
            .any(|&[l, t, r, b]| left >= l && top >= t && right <= r && bottom <= b)
        {
            continue;
        }
        if ring {
            hollow(bounds, paint.radii[0], paint.params[0], &mut boxes);
        } else if kind == Kind::Image {
            image_rows(rt, paint, bounds, &mut boxes);
        } else {
            panels.push(bounds);
            panel(bounds, paint.radii[0], &mut boxes);
        }
    }
    boxes
}

// Rune's corner as a radius and the power of its curve: round, or continuous, which it writes below 0.
fn corner(radius: f32) -> (f32, f32) {
    if radius < 0. {
        (-radius / paint::SQUIRCLE, 4.)
    } else {
        (radius, 2.)
    }
}

// How far in a corner's row of pixels starts, counted from the edge it curves to.
fn inset(r: i32, power: f32, row: i32) -> i32 {
    if row >= r {
        return 0;
    }
    let dy = 1. - (row as f32 + 0.5) / r as f32;
    (r as f32 * (1. - (1. - dy.powf(power)).powf(1. / power))).round() as i32
}

// A ring with nothing in it, as round the pane a drop would take the place of, leaves its inside in sight.
fn hollow(bounds: Bounds, radius: f32, width: f32, boxes: &mut Vec<[i32; 4]>) {
    let [x, y, right, bottom] = bounds;
    let (w, h) = (right - x, bottom - y);
    let width = width.ceil() as i32;
    if w.min(h) <= 2 * width {
        return panel(bounds, radius, boxes);
    }
    let (radius, power) = corner(radius);
    let r = (radius.round() as i32).min(w.min(h) / 2);
    let ends = r.max(width);
    for row in 0..ends {
        let out = inset(r, power, row);
        for y in [y + row, bottom - 1 - row] {
            if row < width {
                boxes.push([x + out, y, w - 2 * out, 1]);
            } else {
                let reach = width + inset(r - width, power, row - width);
                boxes.push([x + out, y, reach - out, 1]);
                boxes.push([right - reach, y, reach - out, 1]);
            }
        }
    }
    if h > 2 * ends {
        boxes.push([x, y + ends, width, h - 2 * ends]);
        boxes.push([right - width, y + ends, width, h - 2 * ends]);
    }
}

// The page a dragged tab carries leans. Turned around `pivot` it is still convex, so each row of pixels
// has one span of it.
fn turned(
    [x, y, w, h]: [f32; 4],
    radius: f32,
    angle: f32,
    pivot: [f32; 2],
    [l, t, r, b]: [f32; 4],
    boxes: &mut Vec<[i32; 4]>,
) {
    const STEPS: usize = 6;
    let (radius, power) = corner(radius);
    // A slanted edge fades out over a pixel, into the colour of the sheet: leave that out.
    let [x, y, w, h] = [x + 1., y + 1., w - 2., h - 2.];
    let radius = (radius - 1.).min(w.min(h) / 2.).max(0.);
    let (sin, cos) = angle.sin_cos();
    let mut outline = Vec::with_capacity(4 * (STEPS + 1));
    // Clockwise from the top right: where each corner's curve is centred, and the way it faces.
    for (cx, cy, across, down) in [
        (x + w - radius, y + radius, 1., -1.),
        (x + w - radius, y + h - radius, 1., 1.),
        (x + radius, y + h - radius, -1., 1.),
        (x + radius, y + radius, -1., -1.),
    ] {
        for step in 0..=STEPS {
            let along = step as f32 / STEPS as f32 * std::f32::consts::FRAC_PI_2;
            let reach = |share: f32| share.max(0.).powf(2. / power) * radius;
            // Each curve starts where the last one's side ends: at the top or foot, or at a side.
            let (dx, dy) = if across * down < 0. {
                (reach(along.sin()), reach(along.cos()))
            } else {
                (reach(along.cos()), reach(along.sin()))
            };
            let (px, py) = (cx + across * dx - pivot[0], cy + down * dy - pivot[1]);
            outline.push((
                pivot[0] + cos * px - sin * py,
                pivot[1] + sin * px + cos * py,
            ));
        }
    }
    let top = outline.iter().map(|p| p.1).fold(f32::INFINITY, f32::min);
    let foot = outline.iter().map(|p| p.1).fold(f32::NEG_INFINITY, f32::max);
    for row in top.max(t).floor() as i32..foot.min(b).ceil() as i32 {
        let level = row as f32 + 0.5;
        let (mut start, mut end) = (f32::INFINITY, f32::NEG_INFINITY);
        for (index, &(ax, ay)) in outline.iter().enumerate() {
            let (bx, by) = outline[(index + 1) % outline.len()];
            if (ay <= level) == (by <= level) {
                continue;
            }
            let crossing = ax + (level - ay) / (by - ay) * (bx - ax);
            start = start.min(crossing);
            end = end.max(crossing);
        }
        let (start, end) = (start.max(l).round() as i32, end.min(r).round() as i32);
        if end > start {
            boxes.push([start, row, end - start, 1]);
        }
    }
}

// Match Rune's round and continuous corners with horizontal strips. The window takes their
// union; one middle strip covers the flat sides.
fn panel([x, y, right, bottom]: Bounds, radius: f32, boxes: &mut Vec<[i32; 4]>) {
    let (w, h) = (right - x, bottom - y);
    let (radius, power) = corner(radius);
    let r = (radius.round() as i32).min(w.min(h) / 2);
    for row in 0..r {
        let inset = inset(r, power, row);
        boxes.push([x + inset, y + row, w - 2 * inset, 1]);
        boxes.push([x + inset, bottom - 1 - row, w - 2 * inset, 1]);
    }
    if h > 2 * r {
        boxes.push([x, y + r, w, h - 2 * r]);
    }
}

// The plus menu's tip is a square turned 45° around its centre.
fn tip([x, y, w, h]: [f32; 4], [l, t, r, b]: [f32; 4], boxes: &mut Vec<[i32; 4]>) {
    let radius = w * FRAC_1_SQRT_2;
    let (cx, cy) = (x + w / 2., y + h / 2.);
    for row in (cy - radius).max(t).round() as i32..(cy + radius).min(b).round() as i32 {
        let half = radius - (row as f32 + 0.5 - cy).abs();
        let start = (cx - half).max(l).round() as i32;
        let end = (cx + half).min(r).round() as i32;
        if end > start {
            boxes.push([start, row, end - start, 1]);
        }
    }
}

// An image outside a panel (such as the anchor arrow) has transparent
// margins. Only include the span of visible pixels on each row.
fn image_rows(
    rt: &Runtime<Tree>,
    paint: &Instance,
    [left, top, right, bottom]: Bounds,
    boxes: &mut Vec<[i32; 4]>,
) {
    let Some(page) = rt.images.pages.get(paint.params[0] as usize) else {
        return;
    };
    let [x, y, w, h] = paint.rect;
    let [u, v, tw, th] = paint.uv;
    if tw < 1. || th < 1. {
        return;
    }
    for row in top..bottom {
        let ty = (v + ((row as f32 + 0.5 - y) * th / h).clamp(0., th - 1.)) as usize;
        let visible = |col: &i32| {
            let tx = (u + ((*col as f32 + 0.5 - x) * tw / w).clamp(0., tw - 1.)) as usize;
            page.data
                .get((ty * page.width as usize + tx) * 4 + 3)
                .is_some_and(|&a| a >= 128)
        };
        let mut cols = left..right;
        if let Some(start) = cols.find(visible) {
            let end = cols.rfind(visible).unwrap_or(start);
            boxes.push([start, row, end - start + 1, 1]);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rune::Env;
    use serde_json::{Value, json};

    fn overlay(patch: Value, scale: f32) -> Runtime<Tree> {
        let mut tree = Tree {
            surface: 1,
            ..Tree::default()
        };
        tree.apply(serde_json::from_value(patch).unwrap());
        let mut rt = Runtime::new(tree, view, (320., 240.), Env::new(false, scale));
        rt.frame(1. / 60.);
        rt
    }

    #[test]
    fn a_menu_over_a_sheet_leaves_the_browser_visible_and_dismisses_first() {
        let backdrop = |id, fill| {
            json!({"id":id,"tag":"div","children":[],"attrs":{
                "absolute":"1","width":"100%","height":"100%","events":"pointerdown","fill":fill
            }})
        };
        let panel = |id, left, children: &[i32]| {
            json!({"id":id,"tag":"div","children":children,"attrs":{
                "absolute":"1","left":left,"top":"40","width":"100","height":"80",
                "fill":"#ffffff","radius":"10","shadow":"site"
            }})
        };
        let patch = json!({"put":[
            {"id":0,"tag":"root","children":[1,2,3,4],"attrs":{
                "class":"overlay","sheet":"#ffffff","sheet-end":"#eeeeee"
            }},
            backdrop(1, "#00000066"), panel(2, "20", &[]),
            backdrop(3, "#00000000"), panel(4, "160", &[5]), backdrop(5, "#00000000")
        ],"drop":[]});
        let rt = overlay(patch, 2.);
        let boxes = shape(&rt);
        let covered = |px, py| {
            boxes
                .iter()
                .any(|&[x, y, w, h]| x <= px && px < x + w && y <= py && py < y + h)
        };
        assert!(covered(100, 160) && covered(400, 160));
        assert!(!covered(280, 160) && !covered(600, 400));
        assert!(
            !covered(40, 80),
            "the rounded corner should reveal the page"
        );
        outside_press(&rt.state, 600., 400., false);
        assert_eq!(*rt.state.sent.borrow(), ["pointerdown 3"]);
    }

    fn covers(boxes: &[[i32; 4]], px: i32, py: i32) -> bool {
        boxes
            .iter()
            .any(|&[x, y, w, h]| x <= px && px < x + w && y <= py && py < y + h)
    }

    fn part(id: u32, class: &str, mut attrs: Value) -> Value {
        attrs["class"] = class.into();
        attrs["absolute"] = "1".into();
        json!({"id":id,"tag":"div","children":[],"attrs":attrs})
    }

    /// A tab dragged over the page, showing `shown`.
    fn dragging(shown: Value) -> Runtime<Tree> {
        let surface = json!({"left":"0","top":"0","width":"320","height":"240"});
        let patch = json!({"put":[
            {"id":0,"tag":"root","children":[1,2],"attrs":{
                "class":"overlay","sheet":"#ffffff","sheet-end":"#eeeeee","focus":"#ff0000"
            }},
            shown, part(2, "split-drop-surface", surface)
        ],"drop":[]});
        let mut rt = overlay(patch, 1.);
        // Past the preview's fade in.
        for _ in 0..20 {
            rt.frame(1. / 60.);
        }
        rt
    }

    #[test]
    fn a_carried_page_leans_and_the_page_under_it_stays_in_sight() {
        let rt = dragging(part(
            1,
            "split-drop-card",
            json!({"left":"60","top":"60","width":"200","height":"120","fill":"#123456","radius":"10"}),
        ));
        let own = cut(&rt, true).expect("a drag cuts the overlay");
        assert!(own.is_empty(), "the card is in a window of its own");
        // Let into a pane, it still leans at first, and is the overlay's again.
        let boxes = cut(&rt, false).unwrap();
        assert!(covers(&boxes, 160, 120), "the card itself");
        assert!(!covers(&boxes, 20, 20) && !covers(&boxes, 300, 220));
        // Leaning 2.5° to the left, it is higher at its right end than at its left: 170 across, 7.4 up.
        let top_at = |x| (0..240).find(|&y| covers(&boxes, x, y)).unwrap();
        let rise = top_at(75) - top_at(245);
        assert!((6..=9).contains(&rise), "{rise}");
    }

    #[test]
    fn a_pane_to_be_replaced_is_ringed_and_stays_in_sight() {
        let rt = dragging(part(
            1,
            "split-drop-preview replace",
            json!({"left":"10","top":"10","width":"140","height":"200","radius":"10"}),
        ));
        let boxes = cut(&rt, false).unwrap();
        for (x, y) in [(80, 11), (80, 208), (11, 110), (148, 110)] {
            assert!(covers(&boxes, x, y), "the ring at {x}, {y}");
        }
        for (x, y) in [(80, 110), (20, 25), (80, 20), (10, 10), (200, 110)] {
            assert!(!covers(&boxes, x, y), "the page at {x}, {y}");
        }
    }

    #[test]
    fn an_overlay_is_whole_unless_it_draws_nothing() {
        let root = |children: &[u32]| {
            json!({"id":0,"tag":"root","children":children,"attrs":{
                "class":"overlay","sheet":"#ffffff","sheet-end":"#eeeeee"
            }})
        };
        let empty = overlay(json!({"put":[root(&[])],"drop":[]}), 1.);
        assert_eq!(cut(&empty, false), Some(vec![]));
        let panel = json!({"left":"20","top":"40","width":"100","height":"80","fill":"#ffffff"});
        let menu = overlay(json!({"put":[root(&[1]), part(1, "", panel)],"drop":[]}), 1.);
        assert_eq!(cut(&menu, false), None);
    }

    #[test]
    fn a_press_outside_an_open_select_closes_just_its_list() {
        let patch = json!({"put":[
            {"id":0,"tag":"root","attrs":{},"children":[1,2]},
            {"id":1,"tag":"div","children":[],"attrs":{
                "absolute":"1","width":"100%","height":"100%","events":"pointerdown"
            }},
            {"id":2,"tag":"select","children":[3],"attrs":{
                "select":"12 20 6","expanded":"1","width":"100","height":"24"
            }},
            {"id":3,"tag":"option","children":[],"attrs":{"option":"1","height":"24"}}
        ],"drop":[]});
        let rt = overlay(patch, 1.);
        outside_press(&rt.state, 300., 200., false);
        assert_eq!(*rt.state.values.borrow(), ["keydown 2 Escape"]);
        assert!(rt.state.sent.borrow().is_empty());
    }

    #[test]
    fn a_panel_fading_in_comes_up_from_the_sheets_colour_and_not_black() {
        let patch = json!({"put":[{"id":0,"tag":"root","children":[],"attrs":{
            "class":"overlay","sheet":"#ffffff","sheet-end":"#eeeeee"
        }}],"drop":[]});
        let rt = overlay(patch, 1.);
        assert_eq!(rt.clear_color(), [1.; 4]);
        assert!(shape(&rt).is_empty(), "the colour itself is no panel");
    }
}
