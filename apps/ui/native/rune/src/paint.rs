// Shared paint for every surface: the elevation tokens and the default text style.
// Both follow the web renderer's root tokens, so a part needs no shadow or font of its own.
use super::{Item, Tree};
use rune::{Color, El, Shadow, Span, TextStyle, color::hex, rich};

// A layer's colour: a fixed one, or a site role (`--site-edge` and the rest, turned to the theme's
// hue in `themedSitePaint`) with Bark's own colour where the tree has none.
#[derive(Clone, Copy)]
enum Ink {
    Hex(&'static str),
    Role(&'static str, &'static str),
}

struct Layer {
    y: f32,
    blur: f32,
    spread: f32,
    inset: bool,
    light: (Ink, f32),
    dark: (Ink, f32),
}

const fn drop(y: f32, blur: f32, light: (Ink, f32), dark: (Ink, f32)) -> Layer {
    Layer {
        y,
        blur,
        spread: 0.,
        inset: false,
        light,
        dark,
    }
}
// A hairline outside the box. Rune draws it as a ring, so a translucent fill stays clean.
const fn edge(light: (Ink, f32), dark: (Ink, f32)) -> Layer {
    Layer {
        y: 0.,
        blur: 0.,
        spread: 0.5,
        inset: false,
        light,
        dark,
    }
}
const fn inner(y: f32, spread: f32, light: (Ink, f32), dark: (Ink, f32)) -> Layer {
    Layer {
        y,
        blur: 0.,
        spread,
        inset: true,
        light,
        dark,
    }
}

const BLACK: Ink = Ink::Hex("#000000");
const WHITE: Ink = Ink::Hex("#ffffff");
// Bark's own umber and bark, which the site roles below turn to the theme's hue. A role gives
// the colour and the layer its alpha, the role's own in Bark's tables.
const UMBER: &str = "#281208";
const BARK: &str = "#421e0c";
const SHADE: Ink = Ink::Role("shade", UMBER);
const RIM_LIGHT: Ink = Ink::Role("rim", "#ffffff");
const RIM_DARK: Ink = Ink::Role("rim", "#ffe2d0");
const EDGE_LIGHT: Ink = Ink::Role("edge", BARK);
const EDGE_DARK: Ink = Ink::Role("edge", "#000000");
const NEAR_LIGHT: Ink = Ink::Role("drop-near", UMBER);
const NEAR_DARK: Ink = Ink::Role("drop-near", "#000000");
const MID_LIGHT: Ink = Ink::Role("drop-mid", UMBER);
const MID_DARK: Ink = Ink::Role("drop-mid", "#000000");
const FAR_LIGHT: Ink = Ink::Role("drop-far", UMBER);
const FAR_DARK: Ink = Ink::Role("drop-far", "#000000");

// `--card-shadow`: the active tab, a selected segment, the media card.
const CARD: &[Layer] = &[
    drop(1., 3., (BLACK, 0.08), (BLACK, 0.22)),
    edge((BLACK, 0.06), (WHITE, 0.10)),
    inner(0.5, 0., (WHITE, 0.70), (WHITE, 0.14)),
];
// `--field-shadow`: a resting field or tile on the backdrop. An edge and a sheen, no drop.
const FIELD: &[Layer] = &[
    edge((BLACK, 0.06), (WHITE, 0.08)),
    inner(0.5, 0., (WHITE, 0.55), (WHITE, 0.10)),
];
// `--page-shadow`: the page and anything that floats on the backdrop as one.
const PAGE: &[Layer] = &[
    edge((BLACK, 0.10), (WHITE, 0.12)),
    drop(1., 3., (BLACK, 0.08), (BLACK, 0.28)),
    drop(4., 14., (BLACK, 0.07), (BLACK, 0.24)),
];
// `--palette-shadow`: sheets in the palette colour (palette, settings, theme editor, downloads, Peek).
const PALETTE: &[Layer] = &[
    edge((EDGE_LIGHT, 0.14), (WHITE, 0.14)),
    drop(4., 12., (SHADE, 0.10), (SHADE, 0.10)),
    drop(24., 64., (SHADE, 0.28), (SHADE, 0.28)),
];
// `--site-rim`, `--site-edge` and `--site-shadow`: popovers and menus on the site surface.
const SITE: &[Layer] = &[
    inner(0., 0.5, (RIM_LIGHT, 0.85), (RIM_DARK, 0.20)),
    edge((EDGE_LIGHT, 0.20), (EDGE_DARK, 0.50)),
    drop(1., 2., (NEAR_LIGHT, 0.08), (NEAR_DARK, 0.28)),
    drop(8., 22., (MID_LIGHT, 0.13), (MID_DARK, 0.32)),
    drop(28., 64., (FAR_LIGHT, 0.22), (FAR_DARK, 0.46)),
];
const SHEEN: Layer = inner(
    1.,
    0.,
    (Ink::Role("raised-sheen", "#ffffff"), 1.),
    (Ink::Role("raised-sheen", "#ffece0"), 0.11),
);
const KEY_EDGE: Layer = edge(
    (Ink::Role("raised-edge", BARK), 0.15),
    (Ink::Role("raised-edge", "#000000"), 0.55),
);
const KEY_DROP_LIGHT: Ink = Ink::Role("raised-shadow", BARK);
const KEY_DROP_DARK: Ink = Ink::Role("raised-shadow", "#000000");
// `.site-action`: a raised key on the site surface, lit along its top edge, on a short shadow.
const KEY: &[Layer] = &[
    SHEEN,
    KEY_EDGE,
    drop(1., 1., (KEY_DROP_LIGHT, 0.10), (KEY_DROP_DARK, 0.32)),
    drop(2., 5., (KEY_DROP_LIGHT, 0.10), (KEY_DROP_DARK, 0.32)),
];
// `.prompt-button`: the same key, flatter.
const BUTTON: &[Layer] = &[
    SHEEN,
    KEY_EDGE,
    drop(1., 2., (KEY_DROP_LIGHT, 0.10), (KEY_DROP_DARK, 0.32)),
];
// `.find-bar`: the site surface's rim and edge over one soft drop.
const BAR: &[Layer] = &[
    inner(0., 0.5, (RIM_LIGHT, 0.85), (RIM_DARK, 0.20)),
    edge((EDGE_LIGHT, 0.20), (EDGE_DARK, 0.50)),
    drop(4., 12., (BLACK, 0.14), (BLACK, 0.14)),
];
// `.site-action::after`, a key's label under it.
const TIP: &[Layer] = &[drop(2., 8., (BLACK, 0.18), (BLACK, 0.18))];
// `.boost-switch::after`, a switch's thumb.
const KNOB: &[Layer] = &[drop(1., 2., (BLACK, 0.20), (BLACK, 0.20))];
// `.new-menu`: a lit rim and a dark edge over two drops. The card is dark in either scheme.
const NEW_MENU: &[Layer] = &[
    inner(0., 0.5, (WHITE, 0.10), (WHITE, 0.10)),
    edge((BLACK, 0.50), (BLACK, 0.50)),
    drop(10., 30., (BLACK, 0.35), (BLACK, 0.35)),
    drop(2., 6., (BLACK, 0.25), (BLACK, 0.25)),
];

fn layers(token: &str) -> &'static [Layer] {
    match token {
        "field" => FIELD,
        "page" => PAGE,
        "palette" => PALETTE,
        "site" => SITE,
        "key" => KEY,
        "button" => BUTTON,
        "bar" => BAR,
        "tip" => TIP,
        "knob" => KNOB,
        "new-menu" => NEW_MENU,
        _ => CARD,
    }
}

// A fill too faint to see. Rune keeps a box's outer shadows outside it, as CSS does, only
// when its fill is translucent: with no fill at all the blur shows through the middle.
pub(super) const CLEAR: Color = Color {
    r: 1.,
    g: 1.,
    b: 1.,
    a: 1. / 4096.,
};

impl Item {
    /// Whether the part casts a shadow outside its box: an elevation, or an outer layer of
    /// its `shadows`. CSS never paints one inside the box, so such a part needs a fill.
    pub(super) fn casts(&self) -> bool {
        if let Some(parsed) = &self.parsed {
            return parsed.casts;
        }
        let outer = |layers: &String| layers.split(';').any(|layer| !layer.ends_with(" inset"));
        self.attrs.contains_key("shadow") || self.attrs.get("shadows").is_some_and(outer)
    }
}

// A token's layers in the order Rune paints them, which puts the last one added on top. A
// token lists them as its CSS does, where the first is on top: a card's drop falls over its
// hairline, a page's hairline lies over its drops. `roles` gives a site role's colour in the
// scheme drawn, or nothing for Bark's own.
fn shadows<'a>(
    token: &str,
    dark: bool,
    roles: &'a dyn Fn(&str) -> Option<Color>,
) -> impl Iterator<Item = Shadow> + 'a {
    layers(token).iter().rev().map(move |layer| {
        let (ink, alpha) = if dark { layer.dark } else { layer.light };
        let color = match ink {
            Ink::Hex(color) => hex(color),
            Ink::Role(role, bark) => roles(role).or_else(|| hex(bark)),
        };
        Shadow {
            x: 0.,
            y: layer.y,
            blur: layer.blur,
            spread: layer.spread,
            color: color.unwrap_or(Color::BLACK).alpha(alpha),
            inset: layer.inset,
        }
    })
}

pub(super) fn elevate(
    el: El,
    token: &str,
    dark: bool,
    roles: &dyn Fn(&str) -> Option<Color>,
) -> El {
    shadows(token, dark, roles).fold(el, El::box_shadow)
}

impl Tree {
    /// A part raised by `token` in the scheme `dark`, its site roles in the theme's colours where
    /// the tree's palette is drawn in that scheme, and Bark's where a part casts the other's.
    pub(super) fn elevate(&self, el: El, token: &str, dark: bool) -> El {
        let ours = self.palette.get("scheme").is_some_and(|s| s == "dark") == dark;
        let roles = |role: &str| ours.then(|| self.palette_color(role)).flatten();
        elevate(el, token, dark, &roles)
    }
}

// A ring just inside the box at its exact width, as CSS `box-shadow: inset 0 0 0 0.5px` draws.
pub(super) fn hairline(el: El, width: f32, color: Color) -> El {
    el.box_shadow(Shadow {
        spread: width,
        color,
        inset: true,
        ..Shadow::default()
    })
}

// `box-shadow: 0 1px 0 <colour>`: the hard lip under a key cap.
pub(super) fn lip(el: El, color: Color) -> El {
    el.box_shadow(Shadow {
        y: 1.,
        color,
        ..Shadow::default()
    })
}

// `arrow`, "left top": a 12 point square turned on its corner in the card's own fill, as the
// web draws the tip of a card that points at what opened it (`.new-menu::after`).
pub(super) fn arrow(el: El, [left, top]: [f32; 2], fill: Color) -> El {
    let tip = rune::col()
        .key("arrow")
        .absolute(left, top)
        .w(12.)
        .h(12.)
        .rotate(std::f32::consts::FRAC_PI_4)
        .fill(fill)
        .a11y_hidden();
    el.child(corners(tip, [0., 0., 3., 0.], false))
}

// A field's own `caret-color` and `::selection` (its highlight and the ink of what is selected),
// where its rule names them. The rest keep Rune's.
pub(super) fn marks(
    field: El,
    caret: Option<Color>,
    highlight: Option<Color>,
    ink: Option<Color>,
) -> El {
    let Some(highlight) = highlight else {
        return field;
    };
    let field = field.caret(caret.unwrap_or(highlight), highlight);
    match ink {
        Some(ink) => field.selection_style(
            rune::SelectionStyle::new(highlight)
                .ink(ink)
                .inactive(highlight, Some(ink)),
        ),
        None => field,
    }
}

// The web rounds every corner as a squircle (`corner-shape: squircle`, the superellipse
// x⁴ + y⁴ = r⁴), which cuts far less off a corner than a circle of the same radius. Apple's
// continuous curve at this share of the CSS radius follows it to within 0.6% of that radius.
pub(super) const SQUIRCLE: f32 = 0.56;
// `border-radius: 999px`: a pill, however tall it turns out.
const PILL: f32 = 500.;

/// How a part's corners are drawn: the radius Rune takes, and whether as its continuous curve.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct Corner {
    pub radius: f32,
    pub continuous: bool,
}

impl Corner {
    /// A CSS `border-radius` on a box whose shorter side is `side`, where its rule sizes it.
    /// `round` is `corner-shape: round`. A circle or a pill is round without it, as the rules
    /// that draw one say: a squircle would square it off.
    pub(super) fn of(radius: f32, side: Option<f32>, round: bool) -> Self {
        let pill = radius >= PILL || side.is_some_and(|side| radius * 2. >= side);
        if round || pill {
            Self { radius, continuous: false }
        } else {
            Self { radius: radius * SQUIRCLE, continuous: true }
        }
    }

    pub(super) fn on(self, el: El) -> El {
        let el = el.radius(self.radius);
        if self.continuous { el.continuous_corners() } else { el }
    }

    /// Cuts the part and its children to these corners, as `overflow: hidden` cuts a rounded box.
    pub(super) fn clip(self, el: El) -> El {
        self.on(el).clip_rounded(self.radius)
    }
}

impl Item {
    /// Whether the part's rule keeps circular arcs (`corner-shape: round`).
    pub(super) fn round(&self) -> bool {
        self.attrs.get("corners").is_some_and(|shape| shape == "round")
    }

    /// The part's own corners, from its `radius`, the size its rule gives it and `corners`.
    pub(super) fn corner(&self) -> Option<Corner> {
        if let Some(parsed) = &self.parsed {
            return parsed.corner;
        }
        let number = |key: &str| self.attrs.get(key).and_then(|v| v.parse::<f32>().ok());
        let side = match (number("width"), number("height")) {
            (Some(w), Some(h)) => Some(w.min(h)),
            (w, h) => w.or(h),
        };
        Some(Corner::of(number("radius")?, side, self.round()))
    }
}

// `radii`, "top-left top-right bottom-right bottom-left": a radius for each corner where they differ.
pub(super) fn corners(el: El, radii: [f32; 4], round: bool) -> El {
    let share = if round { 1. } else { SQUIRCLE };
    let el = el.corners(radii.map(|radius| radius * share));
    if round { el } else { el.continuous_corners() }
}

// The web root is `500 13px/1.3 system-ui`. `leading` multiplies the size, as a unitless
// CSS line height does, so it inherits across sizes.
pub(super) fn font(item: &Item) -> TextStyle {
    if let Some(parsed) = &item.parsed {
        return parsed.font;
    }
    compute_font(item)
}

pub(super) fn compute_font(item: &Item) -> TextStyle {
    let number = |key: &str| item.attrs.get(key).and_then(|v| v.parse::<f32>().ok());
    let size = number("size").unwrap_or(13.);
    let style = TextStyle::new(size, number("weight").unwrap_or(500.))
        .tracking(number("tracking").unwrap_or(0.))
        .lh(size * number("leading").unwrap_or(1.3));
    let style = match item.attrs.get("numeric").map(String::as_str) {
        Some("tabular") => style.features("'tnum' 1"),
        _ => style,
    };
    let style = if item.attrs.contains_key("italic") { style.italic() } else { style };
    match item.attrs.get("family").map(String::as_str) {
        Some("mono") => style.mono(),
        // The web's serif list, short of the generic it ends in.
        Some("serif") => style.family(rune::Family::Named("\"New York\", \"Iowan Old Style\", Georgia")),
        // `ui-rounded, "SF Pro Rounded"`, which the web's import sheets set their headings in.
        // Chromium has no `ui-rounded` and takes the installed face, so that one comes first
        // here too; without it the system's own rounded cut stands in.
        Some("rounded") => style.family(rune::Family::Named("SF Pro Rounded, .SF NS Rounded")),
        _ => style,
    }
}

// A paragraph whose inline children run on as one wrapped text, as HTML lays out
// `<p><strong>a</strong> b</p>`. A child element marks its range with its own weight.
pub(super) fn paragraph(tree: &Tree, item: &Item) -> El {
    let (content, marks) = runs(&tree.nodes, item);
    let spans = marks
        .into_iter()
        .map(|(start, end, weight)| Span::new(start, end).weight(weight))
        .collect();
    item.text_layout(rich(content, spans))
}

type Nodes = super::HashMap<super::Id, Item>;

fn runs(nodes: &Nodes, item: &Item) -> (String, Vec<(usize, usize, f32)>) {
    fn gather(nodes: &Nodes, item: &Item, into: &mut String) {
        if let Some(text) = &item.text {
            into.push_str(text);
        }
        for child in item.children.iter().filter_map(|id| nodes.get(id)) {
            gather(nodes, child, into);
        }
    }
    let mut content = String::new();
    let mut marks = Vec::new();
    for child in item.children.iter().filter_map(|id| nodes.get(id)) {
        let start = content.len();
        gather(nodes, child, &mut content);
        let weight = child.attrs.get("weight").and_then(|v| v.parse().ok());
        if let Some(weight) = weight.filter(|_| child.tag != "text" && content.len() > start) {
            marks.push((start, content.len(), weight));
        }
    }
    (content, marks)
}

#[cfg(test)]
mod tests {
    use super::*;
    use rune::col;

    fn item(attrs: &[(&str, &str)]) -> Item {
        serde_json::from_value(serde_json::json!({
            "id": 1,
            "tag": "text",
            "attrs": attrs.iter().copied().collect::<std::collections::HashMap<_, _>>(),
            "children": [],
        }))
        .unwrap()
    }

    #[test]
    fn text_defaults_to_the_web_root_font() {
        let plain = font(&item(&[]));
        assert_eq!((plain.size, plain.weight, plain.tracking), (13., 500., 0.));
        assert!((plain.line_px() - 16.9).abs() < 0.001);
        let small = font(&item(&[
            ("size", "11"),
            ("weight", "600"),
            ("leading", "1.45"),
            ("numeric", "tabular"),
        ]));
        assert_eq!((small.size, small.weight), (11., 600.));
        assert!((small.line_px() - 15.95).abs() < 0.001);
        assert_eq!(small.features, "'tnum' 1");
        assert_eq!(
            font(&item(&[("family", "mono")])).family,
            rune::Family::Mono
        );
    }

    #[test]
    fn a_face_can_be_serif_or_italic() {
        assert!(matches!(
            font(&item(&[("family", "serif")])).family,
            rune::Family::Named(list) if list.contains("New York")
        ));
        assert!(font(&item(&[("italic", "1")])).italic);
        assert!(!font(&item(&[])).italic);
    }

    #[test]
    fn a_paragraph_runs_its_inline_children_together_and_marks_the_weighted_ones() {
        let node = |id: u64, tag: &str, text: Option<&str>, weight: Option<&str>, children: &[u64]| {
            let item: Item = serde_json::from_value(serde_json::json!({
                "id": id,
                "tag": tag,
                "text": text,
                "attrs": weight.map(|w| ("weight", w)).into_iter().collect::<std::collections::HashMap<_, _>>(),
                "children": children,
            }))
            .unwrap();
            (id, item)
        };
        let nodes: Nodes = [
            node(1, "p", None, Some("500"), &[2, 4, 5]),
            node(2, "strong", None, Some("700"), &[3]),
            // The text inside takes the weight it inherited, and is not marked twice.
            node(3, "text", Some("münchen.example"), Some("700"), &[]),
            node(4, "text", Some(" wants to "), Some("500"), &[]),
            node(5, "strong", None, Some("700"), &[]),
        ]
        .into_iter()
        .collect();
        let (content, marks) = runs(&nodes, &nodes[&1]);
        assert_eq!(content, "münchen.example wants to ");
        // Byte offsets, as `Span` counts them: the name's ü is two bytes.
        assert_eq!(marks, vec![(0, 16, 700.)]);
    }

    #[test]
    fn every_elevation_token_resolves_in_both_schemes() {
        let tokens = [
            "card", "field", "page", "palette", "site", "key", "button", "bar", "tip", "knob",
            "new-menu", "1",
        ];
        for token in tokens {
            for layer in layers(token) {
                for (ink, _) in [layer.light, layer.dark] {
                    let (Ink::Hex(color) | Ink::Role(_, color)) = ink;
                    assert!(hex(color).is_some());
                }
            }
            for dark in [false, true] {
                let _ = elevate(col(), token, dark, &|_| None);
            }
        }
        assert_eq!(layers("1").len(), CARD.len());
        assert_eq!(layers("site").len(), 5);
    }

    #[test]
    fn a_token_paints_its_first_css_layer_on_top() {
        // `--page-shadow` starts with its hairline, `--card-shadow` with its drop.
        let top = |token: &str| shadows(token, true, &|_| None).last().unwrap();
        assert_eq!((top("page").spread, top("page").blur), (0.5, 0.));
        assert_eq!(
            (top("card").y, top("card").blur, top("card").inset),
            (1., 3., false)
        );
        assert_eq!(shadows("site", false, &|_| None).count(), 5);
    }

    #[test]
    fn a_site_shadow_takes_the_themes_roles_and_keeps_its_own_alpha() {
        let bark: Vec<Shadow> = shadows("site", false, &|_| None).collect();
        let ocean = |role: &str| (role == "edge").then(|| hex("#0c2a42").unwrap());
        let themed: Vec<Shadow> = shadows("site", false, &ocean).collect();
        // The edge, second from the top, is the role's colour at the layer's alpha.
        let edge = themed[3];
        assert_eq!(edge.color, hex("#0c2a42").unwrap().alpha(0.20));
        assert_eq!(bark[3].color, hex(BARK).unwrap().alpha(0.20));
        // Every other layer, with no role in the tree, keeps Bark's own.
        for (i, (a, b)) in bark.iter().zip(&themed).enumerate() {
            if i != 3 {
                assert_eq!(a.color, b.color);
            }
        }
    }

    #[test]
    fn a_corner_is_the_webs_squircle_unless_its_rule_draws_it_round() {
        let squircle = |radius: f32| Corner { radius: radius * SQUIRCLE, continuous: true };
        let arc = |radius: f32| Corner { radius, continuous: false };
        // `border-radius: 18px` under the root's `corner-shape: squircle`, whatever its size.
        assert_eq!(Corner::of(18., None, false), squircle(18.));
        assert_eq!(Corner::of(18., Some(64.), false), squircle(18.));
        // `corner-shape: round` keeps the arc at its CSS radius.
        assert_eq!(Corner::of(18., None, true), arc(18.));
        // A circle, and a pill by its size or by `999px`, are round without saying so.
        assert_eq!(Corner::of(10.5, Some(21.), false), arc(10.5));
        assert_eq!(Corner::of(999., None, false), arc(999.));

        let card = item(&[("radius", "15"), ("width", "320")]);
        assert_eq!(card.corner(), Some(squircle(15.)));
        let switch = item(&[("radius", "10.5"), ("width", "36"), ("height", "21")]);
        assert_eq!(switch.corner(), Some(arc(10.5)));
        let page = item(&[("radius", "10"), ("corners", "round")]);
        assert!(page.round());
        assert_eq!(page.corner(), Some(arc(10.)));
        assert_eq!(item(&[("width", "20")]).corner(), None);
    }

    #[test]
    fn a_part_casts_when_a_shadow_of_its_falls_outside_its_box() {
        assert!(item(&[("shadow", "page")]).casts());
        assert!(item(&[("shadows", "0 0 0 1 #00000020 inset;0 1 2 0 #00000040")]).casts());
        // A ring inside the box darkens nothing behind it, so it needs no fill to hide under.
        assert!(!item(&[("shadows", "0 0 0 1 #00000020 inset")]).casts());
        assert!(!item(&[("fill", "#ffffff")]).casts());
        // Rune leaves the middle of a shadow clear only under a fill it can see through.
        const { assert!(CLEAR.a > 0. && CLEAR.a < 1. / 255.) };
    }
}
