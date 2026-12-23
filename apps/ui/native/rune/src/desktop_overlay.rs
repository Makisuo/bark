//! X11 child windows are opaque. Limit an overlay to the panels Rune drew, in device
//! pixels. The frame includes moving and exiting panels, even after a patch drops them.
use crate::{Tree, paint};
use rune::{Cx, El, Runtime};
use rune::render::{Instance, Kind};
use std::collections::HashMap;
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

// A backdrop fills its parent, which may itself be just a card. Only the
// frontmost backdrop under the pointer gets the press.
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
    let width = (rt.viewport.0 * rt.env.scale).round() as i32;
    let height = (rt.viewport.1 * rt.env.scale).round() as i32;
    let mut clip = [0., 0., width as f32, height as f32];
    let mut diamond = false;
    let mut layers = Vec::new();
    let mut panels: Vec<Bounds> = Vec::new();
    let mut boxes = Vec::new();
    let mut pages = HashMap::new();
    for paint in &rt.instances {
        let kind = match paint.kind() {
            Some(Kind::LayerEnd) => {
                (clip, diamond) = layers.pop().unwrap_or((clip, false));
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
            layers.push((clip, diamond));
            clip = [l, t, r, b];
            diamond = paint.border[1].abs() == FRAC_PI_4;
            continue;
        }
        let [x, y, w, h] = paint.rect;
        if paint.fill[3] == 0. || w <= 0. || h <= 0. {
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
        if kind == Kind::Image {
            image_rows(rt, paint, bounds, &mut pages, &mut boxes);
        } else if diamond && w == h {
            tip(paint.rect, [l, t, r, b], &mut boxes);
        } else {
            panels.push(bounds);
            panel(bounds, paint.radii[0], &mut boxes);
        }
    }
    boxes
}

// Match Rune's round and continuous corners with horizontal strips. X takes their
// union; one middle strip covers the flat sides.
fn panel([x, y, right, bottom]: Bounds, radius: f32, boxes: &mut Vec<[i32; 4]>) {
    let (w, h) = (right - x, bottom - y);
    let (radius, power) = if radius < 0. {
        (-radius / paint::SQUIRCLE, 4.)
    } else {
        (radius, 2.)
    };
    let r = (radius.round() as i32).min(w.min(h) / 2);
    for row in 0..r {
        let dy = 1. - (row as f32 + 0.5) / r as f32;
        let inset = (r as f32 * (1. - (1. - dy.powf(power)).powf(1. / power))).round() as i32;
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
    pages: &mut HashMap<usize, Vec<u8>>,
    boxes: &mut Vec<[i32; 4]>,
) {
    let page = paint.params[0] as usize;
    let Some(width) = rt.images.pages.get(page).map(|page| page.width as usize) else {
        return;
    };
    // A copy, once for all of a frame's images: the atlas lets its own pixels go once the GPU has them.
    let pixels = pages.entry(page).or_insert_with(|| rt.images.read_page_rgba(page));
    let [x, y, w, h] = paint.rect;
    let [u, v, tw, th] = paint.uv;
    if tw < 1. || th < 1. {
        return;
    }
    for row in top..bottom {
        let ty = (v + ((row as f32 + 0.5 - y) * th / h).clamp(0., th - 1.)) as usize;
        let visible = |col: &i32| {
            let tx = (u + ((*col as f32 + 0.5 - x) * tw / w).clamp(0., tw - 1.)) as usize;
            pixels
                .get((ty * width + tx) * 4 + 3)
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
        assert_eq!(rt.clear_color().map(|c| (c * 255.).round()), [255.; 4]);
        assert!(shape(&rt).is_empty(), "the colour itself is no panel");
    }
}
