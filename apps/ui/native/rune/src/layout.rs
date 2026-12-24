use crate::backdrop::TILE;
use crate::contract::cls;
use crate::{
    EPOCH, Id, Tree, a11y, backdrop, cards, contract, fields, images, motion, paint, pseudo, rows,
    shell, sideways, widget, write_line,
};
use rune::color::hex;
use rune::{
    Cursor, Cx, El, GrowthSpec, Key, Live, Phase, Pixels, ScrollSpec, TextStyle, col, row, text,
};
use serde_json::json;

// The web renderer sets `system-ui` with `-webkit-font-smoothing: antialiased`. Draw the same
// face without the smoothing dilation, keeping Inter where the system font is missing.
pub(crate) const FAMILIES: (&str, &str) = ("System Font, Inter", "ui-monospace, Inter");
pub(crate) const SMOOTHING: rune::FontSmoothing = rune::FontSmoothing::Off;

// A list a component declares `virtual` (Today's tabs, `App.ts`) lays out only the rows in view
// once it holds more than `VIRTUAL_AFTER` rows (or its `virtualAfter`): a shorter list is as
// cheap laid out whole, and a row keeps its real height. A row not yet laid out counts as
// `ROW_ESTIMATE` points (or the list's `rowEstimate`), a tab row's height.
pub(crate) const VIRTUAL_AFTER: usize = 40;
pub(crate) const ROW_ESTIMATE: f32 = 36.;

#[derive(Clone, Copy)]
pub(crate) struct DrawEnv {
    pub(crate) tiles: (usize, usize),
    pub(crate) grain_scale: f32,
    pub(crate) reduced_motion: bool,
}

// Keep each bundled glyph's recent renderings, one for each ink and size it is drawn in.
// Looking up the pixels avoids allocating, recoloring and hashing the same SVG for every
// visible row, and a glyph drawn in two inks at once (at rest and under the pointer) keeps both.
pub(crate) struct Glyph {
    pub(crate) ink: String,
    pub(crate) line: Option<String>,
    pub(crate) width: f32,
    pub(crate) pixels: Pixels,
}

impl Tree {
    pub(crate) fn element(&self, id: Id, env: DrawEnv) -> El {
        let Some(item) = self.nodes.get(&id) else {
            return col().key(id.to_string());
        };
        let attr = |k: &str| item.attrs.get(k).map(String::as_str);
        let class = item.tokens("class");
        let handles = item.tokens("events");
        let number = |k: &str| attr(k).and_then(|v| v.parse::<f32>().ok());
        let glass = self.glass_enabled && item.native_material();
        #[cfg(target_os = "macos")]
        if glass {
            // AppKit takes points directly. The squircle conversion belongs to Rune only.
            let radius = number("radius").unwrap_or_default();
            let dark = attr("appearance") == Some("dark");
            let panel = super::surface::Glass { id, radius, dark };
            let mut panels = self.glass.borrow_mut();
            if let Some(current) = panels.iter_mut().find(|p| p.id == id) {
                *current = panel;
            } else {
                panels.push(panel);
            }
        }
        #[cfg(any(target_os = "macos", target_arch = "wasm32"))]
        if self.plays_orbs && attr("orb").is_some() {
            let size = number("width").unwrap_or_default();
            let mut orbs = self.orbs.borrow_mut();
            match orbs.iter_mut().find(|orb| orb.id == id) {
                Some(orb) => orb.size = size,
                None => orbs.push(super::orb::Orb::new(id, size)),
            }
        }
        let ink = |k: &str| attr(k).map(|name| self.glyph_ink(name));
        let color = |k: &str| attr(k).and_then(|value| self.tint(value));
        // The grain over the theme, where this part draws it.
        let film = if glass { None } else { item.film(env.grain_scale) };
        // Text and glyphs with no colour of their own take the theme's ink, never a fixed grey.
        let ink_text = || {
            self.palette
                .get("ink-text")
                .map_or("#222222", String::as_str)
        };
        let bounds = || {
            self.anchors
                .get(&id)
                .cloned()
                .unwrap_or_else(|| Live::new([0.; 4]))
        };
        // The first move and release can precede the drag's first layout. The page already
        // tracks its drawn bounds for the dividers, so keep that target ready at rest too.
        let target = if (self.dragging || class(cls::SPLIT_PANES)) && item.drop_value().is_some() {
            let bounds = bounds();
            let inset = number("dropInset").unwrap_or(0.);
            self.targets.borrow_mut().push((id, bounds.clone(), inset));
            Some(bounds)
        } else {
            None
        };
        #[cfg(any(target_os = "linux", test))]
        let target = target.or_else(|| {
            (self.surface != 0 && fields::backdrop(item)).then(|| {
                let bounds = bounds();
                self.backdrops.borrow_mut().push((id, bounds.clone()));
                bounds
            })
        });
        if class(cls::INTRO)
            && let Some(scene) = &self.intro
        {
            return scene.view(self, item, env);
        }
        if class(cls::SPARK) {
            return motion::burst(
                color("color").unwrap_or(rune::Color::BLACK),
                env.reduced_motion,
            )
            .key(id.to_string());
        }
        // Set when the part is drawn as a plain box, with no content of its own.
        let boxed = std::cell::Cell::new(false);
        // Set when the part is a text field: a box round an editor that has the padding.
        let fielded = std::cell::Cell::new(false);
        let children = || {
            // A DOM press lands on what is drawn on top, never on a sibling beneath. Rune looks
            // for a handler under the pointer instead, so a sheet with none of its own let the
            // backdrop behind it hear the press and close. What covers a backdrop takes it.
            let covered = std::cell::Cell::new(false);
            let (seen, size) = (std::cell::Cell::new(0), a11y::set_size(item, &self.nodes));
            item.children
                .iter()
                .filter_map(move |&n| {
                    let node = self.nodes.get(&n)?;
                    if !(!(item.attrs.contains_key("layer") && attr("hidden").is_some())
                        // A paragraph set as one text (`words`) is its children, links and all.
                        && !item.attrs.contains_key("words")
                        && (!node.attrs.contains_key("hidden")
                            || node.attrs.contains_key("layer")
                            || (self.sidebar_left.is_some() && node.class(cls::SIDEBAR))
                            || (self.resizing && node.class(cls::SIDEBAR_EDGE)))
                        && !self.swapped_out(node))
                    {
                        return None;
                    }
                    let child = a11y::placed(self.element(n, env), item, node, &seen, size);
                    let child = self.among(child, node, id);
                    let child = self.piled(child, item, n);
                    let over = covered.replace(covered.get() || fields::backdrop(node));
                    Some(if over && !fields::pressable(node) {
                        child
                            .on_press_tx(|_: &mut Tree, tx| tx.live_only())
                            .on_secondary_press(|_: &mut Tree, _, tx| tx.live_only())
                    } else {
                        child
                    })
                })
        };
        let picture = self
            .pictures
            .get(&id)
            .filter(|image| image.error().is_none());
        let scrolls = class(cls::TAB_SCROLL) || attr("scroll").is_some();
        let end_room = std::cell::Cell::new(false);
        let mut el = if let Some(image) = picture {
            images::element(item, image)
        } else if let Some(initial) = attr("monogram") {
            col().child(
                text(initial.to_owned())
                    .font(TextStyle::new(10., 700.))
                    .color(color("color").unwrap_or(rune::Color::WHITE)),
            )
        } else if attr("rich").is_some() {
            fields::breaks(item, paint::paragraph(self, item))
                .shrink()
                .color(
                    color("color")
                        .or_else(|| hex(ink_text()))
                        .unwrap_or(rune::Color::BLACK),
                )
                .font(paint::font(item))
        } else if let Some(value) = &item.text {
            let label = text(fields::collapsed(value, attr("pre")).into_owned());
            let label = if attr("wrap").is_some() {
                fields::breaks(item, label.wrap())
            } else if let Some(fade) = number("fade") {
                label.truncate_fade_width(fade / number("size").unwrap_or(13.))
            } else {
                label.truncate()
            };
            let label = if attr("centerText").is_some() {
                label.align(rune::Align::Center)
            } else {
                label
            };
            let label = item.text_layout(label);
            label
                .shrink()
                .color(
                    color("color")
                        .or_else(|| hex(ink_text()))
                        .unwrap_or(rune::Color::BLACK),
                )
                .font(paint::font(item))
        } else if let Some(edit) = self.edits.get(&id) {
            fielded.set(true);
            self.field(id, item, edit)
        } else if let Some(svg) = attr("glyph")
            && let Some(cache) = &self.images
        {
            let line = ink("line");
            let rest = ink("color").unwrap_or_else(|| ink_text().to_owned());
            let width = number("width").unwrap_or(16.);
            let drawn = self.glyph(cache, svg, width, &rest, line.as_deref());
            // `:hover { color }` reaches a glyph as its other ink, shown while its group is hovered.
            let inked = match ink("hoverColor").filter(|over| *over != rest) {
                Some(over) => {
                    shell::crossfade(&drawn, &self.glyph(cache, svg, width, &over, line.as_deref()))
                }
                None => col().pixels(&drawn),
            };
            // `hoverTurn`: it leans so many degrees while the pointer is on the `leans` part it
            // is in (`a:hover b { rotate; transition }`). An inner layer leans, so a turn the
            // part itself takes (`reload`) goes round on top of it.
            match number("hoverTurn").filter(|_| !env.reduced_motion) {
                Some(turn) => col().child(motion::lean(inked, self.leans(id).then_some(turn))),
                None => inked,
            }
        } else if attr("line").is_some() {
            self.line(item, env)
        } else if let Some(image) = &item.gradient
            && class(cls::OB_WINDOW)
        {
            col().child(
                col()
                    .absolute(0., 0.)
                    .w_full()
                    .h_full()
                    .clip_rounded(number("radius").unwrap_or(0.))
                    .pixels(image.at(1.))
                    .inert(),
            )
        } else if let Some(look) = item.texture().filter(|_| class(cls::OB_WINDOW)) {
            col().child(
                col()
                    .absolute(0., 0.)
                    .w_full()
                    .h_full()
                    .clip_rounded(number("radius").unwrap_or(0.))
                    .child(look.layer(self.flow.is_some() && !env.reduced_motion))
                    .inert(),
            )
        } else if attr("select").is_some() {
            self.select(id, item, env)
        } else if class(cls::PROFILE_TRACK) {
            self.sliding_track(item, env)
        } else if attr("virtual").is_some()
            && item.children.len()
                > number("virtualAfter").map_or(VIRTUAL_AFTER, |after| after as usize)
        {
            col()
                .w_full()
                .growth(GrowthSpec::default())
                // The list's own gap parts the rows: a row's margin is left out of its measure.
                .gap(number("gap").unwrap_or_default())
                .virtual_rows(
                    item.children.len(),
                    number("rowEstimate").unwrap_or(ROW_ESTIMATE),
                    move |tree: &Tree, i| {
                        let Some(row) = tree.nodes.get(&id).and_then(|n| n.children.get(i).copied()) else {
                            return format!("{id}-{i}").into();
                        };
                        tree.nodes
                            .get(&row)
                            .map(|n| n.key.as_str().into())
                            .unwrap_or_else(|| format!("{row}").into())
                    },
                    move |tree: &Tree, i| {
                        let Some(row) = tree.nodes.get(&id).and_then(|n| n.children.get(i).copied()) else {
                            return col().key(format!("{id}-{i}"));
                        };
                        let build = || tree.element(row, env);
                        // Drag targets are collected during the build and text edits
                        // can update locally before the next Effect patch arrives.
                        if tree.dragging || !tree.edits.is_empty() {
                            build()
                        } else {
                            let version = (
                                tree.row_version(row),
                                tree.ink_version,
                                env.reduced_motion,
                                tree.address_hover,
                                tree.holds_pointer(row),
                            );
                            rune::memo(row.to_string(), version, build)
                        }
                    },
                )
                .virtual_rows_version(item.version)
        } else {
            boxed.set(true);
            let mut wrap = if attr("axis") == Some("row") {
                row()
            } else {
                col()
            };
            if let Some(n) = number("columns") {
                wrap = wrap.equal_columns(n as usize)
            } else if attr("columns") == Some("each") {
                // One column for each child, all as wide (`flex: 1 1 0` on every one).
                wrap = wrap.equal_columns(item.children.len().max(1))
            }
            if scrolls {
                wrap = wrap
                    .scroll(ScrollSpec {
                        stick_bottom: false,
                    })
                    .min_h(0.);
                // CSS `scroll-padding`: the room a row scrolled into view keeps from the edge.
                if let Some(margin) = number("scrollMargin") {
                    wrap = wrap.scroll_margin(margin)
                }
            }
            // `grainTile`: the side of one noise tile in points (`background-size`), 180 unless
            // the part says. A surface holds four, and enough of them cover what the window's do.
            let side = number("grainTile").map_or(TILE, |tile| tile * 2.);
            let tiled = |name: &'static str, noise: Option<Pixels>, opacity: f32| {
                let fit = |count: usize| (count as f32 * TILE / side).ceil() as usize;
                let (columns, rows) = (fit(env.tiles.0), fit(env.tiles.1));
                noise.into_iter().flat_map(move |noise| {
                    (0..rows * columns).map(move |i| {
                        let (x, y) = (i % columns, i / columns);
                        col()
                            .key(format!("{name}-{x}-{y}"))
                            .absolute(x as f32 * side, y as f32 * side)
                            .w(side)
                            .h(side)
                            .pixels(&noise)
                            .opacity(opacity)
                            .a11y_hidden()
                    })
                })
            };
            let veil = tiled(
                "grain",
                film.map(|film| film.tile()),
                film.map_or(0., |film| film.layer()),
            );
            if !glass && let Some(look) = item.texture().filter(|_| !class(cls::OB_SWATCH)) {
                // Cut to the part's own corners, as its fill would be.
                let corner = item.corner().unwrap_or(paint::Corner::of(0., None, false));
                wrap = wrap.child(
                    corner
                        .clip(col().key("texture-clip").pin(Some(0.), Some(0.), Some(0.), Some(0.)))
                        .inert()
                        .a11y_hidden()
                        .child(look.layer(self.flow.is_some() && !env.reduced_motion)),
                );
            } else if !glass && let Some(image) = item.wash(env.grain_scale) {
                // `backdrop` under 1: the theme washed over what is behind the part, then its
                // grain, both cut to the part's own box. The web keeps such a part apart from
                // what is behind it (`isolation: isolate`), so its noise is overlaid on the wash
                // only as far as the wash covers and laid as it is over the rest: here the noise
                // itself over what is behind, then the theme under its film, faded as one.
                let pinned = || col().pin(Some(0.), Some(0.), Some(0.), Some(0.));
                let specks = tiled(
                    "speck",
                    film.map(|_| backdrop::specks()),
                    film.map_or(0., |film| film.opacity()),
                );
                let theme = pinned()
                    .clip_rounded(0.)
                    .child(pinned().pixels(image))
                    .children(veil)
                    .layer_opacity(item.strength().unwrap_or(1.));
                wrap = wrap.child(
                    pinned()
                        .key("wash")
                        .clip_rounded(0.)
                        .inert()
                        .a11y_hidden()
                        .children(specks)
                        .child(theme),
                );
            } else {
                wrap = wrap.children(veil);
            }
            let gap = item
                .parsed
                .as_ref()
                .map_or_else(|| number("gap").unwrap_or_default(), |p| p.gap);
            wrap = wrap.children(children()).gap(gap);
            // CSS scrolls a viewport's bottom padding into view after its last child. Rune's
            // viewport ends at that child, so the room follows it as a child of its own.
            if let Some(room) = number("padding-bottom").filter(|_| scrolls) {
                end_room.set(true);
                wrap = wrap.child(
                    col()
                        .key("scroll-end")
                        .h(room)
                        .mt(-gap)
                        .inert()
                        .a11y_hidden(),
                );
            }
            wrap
        };
        // A field's editor keeps the part's key, for focus and for a reader: its box has its own.
        let fielded = fielded.get();
        if !fielded {
            el = el.key(item.key.as_str());
        }
        if let Some(bounds) = target.as_ref().or_else(|| self.anchors.get(&id)) {
            el = el.drawn_rect_into(bounds);
        }
        // The web host layers its HTML page above the canvas. Let it expose
        // these panels at their measured size, including a changing Boost editor.
        #[cfg(target_arch = "wasm32")]
        if let Some(kind) = if class(cls::SITE_POPOVER) {
            Some("SiteControls")
        } else if class(cls::BARK_MENU) {
            Some("Menu")
        } else if class(cls::NEW_MENU) {
            Some("NewMenu")
        } else if class(cls::FIND_BAR) {
            Some("Find")
        } else if attr("surfaceMotion") == Some("palette") {
            Some("Palette")
        } else {
            None
        } {
            let radius = number("radius").unwrap_or_default();
            el = el.on_layout_tx(move |_: &mut Tree, [x, y, w, h], tx| {
                super::write_line(&format!("panel {kind} {id} {x} {y} {w} {h} {radius}"));
                tx.live_only();
            });
        }
        // The open row and the list that shows it say where they are laid out (`reveal.rs`).
        if attr("follow").is_some() || attr("followBehind").is_some() {
            el = el.on_layout_tx(move |s: &mut Tree, rect, tx| {
                if s.follow_target == Some(id) {
                    s.follow_row = Some((id, rect, s.follow_scroll.get().offset[1]));
                }
                tx.live_only();
            });
        }
        if attr("followList").is_some() {
            let at = self.follow_scroll.clone();
            el = el.on_scroll_offset(move |pos| at.set(pos));
        }
        // A material owns its background. Keep the paint token live so a preference
        // change can switch to it without a document patch.
        // The shared sheet colors have a translucent edge. Make both stops opaque
        // for material fallbacks without changing the opacity of the whole panel.
        let fallback = color("materialFallback");
        let fill = || fallback.map(|c| c.alpha(1.)).or_else(|| color("fill"));
        if glass {
            el = el.mark(id as u32);
        } else if let Some(image) = &item.gradient {
            if !class(cls::OB_WINDOW) && !class(cls::OB_SWATCH) && item.wash(1.).is_none() {
                el = el.pixels(image.at(env.grain_scale))
            }
        } else if let Some(fill) = fill()
            && !item.texture().is_some_and(|look| look.strength < 1. || class(cls::OB_SWATCH))
            && !(picture.is_some() && class(cls::FAVICON))
        {
            // Under grain a flat colour is drawn as the theme's picture is.
            let fill = film.map_or(fill, |film| film.beneath(fill));
            // The popover surface runs from one colour at the top to another at the bottom. A
            // gradient is painted over the fill, so a translucent surface takes it alone.
            el = match color("fillEnd") {
                Some(end) => el.gradient(fill, if fallback.is_some() { end.alpha(1.) } else { end }),
                None => el.fill(fill),
            };
        }
        if class(cls::TE_PAD)
            && let Some((_, pad)) = &self.pad
        {
            el = el.pixels(pad)
        }
        el = item.with_motion(el, env.reduced_motion);
        if self.sliding && item.tag == "root" {
            el = el.instant_changes();
        }
        // A tab's row, tile or carried card: when it goes and another of the same tab comes in one
        // change, the new one flies from where it was (`matched`), keeping its contents their size
        // as it changes shape.
        if let Some(tab) = attr("matched") {
            el = el.matched(format!("tab:{tab}")).matched_crop();
        }
        if glass || attr("clip").is_some() {
            // Children are cut to the part's own corners, so a picture never pokes past them.
            // With none it is cut square, as `overflow: hidden` cuts a box.
            el = el.clip_rounded(item.corner().map_or(0., |corner| corner.radius));
        }
        if attr("spinner").is_some() {
            let ink = color("color").unwrap_or(rune::Color::BLACK);
            // As large as its part, where the rule sizes that (`.live-folder-spinner` is 12). A
            // ring at `spinnerTrack` of the ink, and the arc CSS draws with `border-top-color`.
            let side = number("width").unwrap_or(14.);
            let ring = || col().w(side).h(side).radius(side / 2.);
            let mut spinner = ring()
                .border(1.5, ink.alpha(number("spinnerTrack").unwrap_or(0.25)))
                .child(ring().absolute(0., 0.).border_sides([1.5, 0., 0., 0.], ink));
            if !env.reduced_motion {
                spinner = spinner.looping(super::contract::motion::SPINNER);
            }
            el = el.child(spinner);
        }
        if let Some(caption) = attr("caption").filter(|c| !c.is_empty()) {
            el = el.child(
                text(caption.to_owned())
                    .truncate()
                    .shrink()
                    .color(color("color").unwrap_or(rune::Color::BLACK))
                    .font(TextStyle::new(
                        number("size").unwrap_or(12.),
                        number("weight").unwrap_or(500.),
                    )),
            );
        }
        let token = |name: &str| self.palette_color(name).unwrap_or(rune::Color::BLACK);
        if let Some(progress) = number("progress") {
            let waiting = attr("waiting").is_some();
            let mut fill = col()
                .key("progress-fill")
                .a11y_hidden()
                .w_frac(if waiting {
                    0.4
                } else {
                    (progress / 100.).clamp(0., 1.)
                })
                .h_full()
                .radius(3.)
                .fill(token("ink-accent"));
            if waiting && !env.reduced_motion {
                fill = fill.looping(super::contract::motion::SWEEP);
            } else if !env.reduced_motion {
                fill = fill.animate_layout().motion(super::contract::motion::PROGRESS);
            }
            el = el
                .role("progressbar")
                .label(attr("label").unwrap_or_default())
                .clip_rounded(3.)
                .child(fill);
        }
        if let Some(mode) = attr("switch") {
            // A mod's switch spaces its own label and track, with one gap between them.
            if attr("widgetButton").is_none() {
                el = el.child(col().grow(1.));
            }
            el = el.child(item.switch_track(self, mode == "on"));
        }
        let p = item.parsed.as_deref();
        if let Some(w) = p.map_or_else(|| number("width"), |p| p.width) {
            el = el.w(w)
        }
        if let Some(h) = p.map_or_else(|| number("height"), |p| p.height) {
            el = el.h(h)
        }
        if attr("width") == Some("100%") {
            el = el.w_full()
        }
        if attr("height") == Some("100%") {
            el = el.h_full()
        }
        if attr("absolute").is_some() {
            el = el.absolute(number("left").unwrap_or(0.), number("top").unwrap_or(0.))
        }
        if let Some(h) = p.map_or_else(|| number("maxHeight"), |p| p.max_height) {
            el = el.max_h(h)
        }
        if let Some(h) = p.map_or_else(|| number("minHeight"), |p| p.min_height) {
            el = el.min_h(h)
        }
        if let Some(w) = p.map_or_else(|| number("maxWidth"), |p| p.max_width) {
            el = el.max_w(w)
        }
        if item.tag == "root" || class(cls::APP) {
            el = el.w_full().h_full()
        }
        if let Some(g) = p.map_or_else(|| number("grow"), |p| p.grow) {
            el = el.grow(g);
            // `rigid`: it takes the room left over and is never smaller than what is in it
            // (`flex: 1 0 auto`), where a grown part otherwise gives way (`flex: 1`).
            if attr("rigid").is_none() {
                el = el.min_w(0.).min_h(0.)
            }
        }
        if let Some(w) = p.map_or_else(|| number("minWidth"), |p| p.min_width) {
            el = el.min_w(w)
        }
        if attr("shrink").is_some()
            || class(cls::TAB_TITLE)
            || class(cls::PROFILE_HEADER_NAME)
            || class(cls::PINNED_FOLDER_NAME)
            || class(cls::MEDIA_TEXT)
        {
            el = el.shrink().min_w(0.)
        }
        if class(cls::TOP_BAR) || class(cls::SIDEBAR_EDGE) || class(cls::UNIFIED_BAR) {
            let left = match self.sidebar_left {
                Some(x) if class(cls::TOP_BAR) => Some(x),
                Some(x) if class(cls::SIDEBAR_EDGE) => Some(x - 6.),
                _ => number("left"),
            };
            el = el.pin(left, number("top"), number("right"), None);
        }
        if let Some(opacity) = p.map_or_else(|| number("opacity"), |p| p.opacity) {
            // `hoverOpacity`: what it is drawn at while the pointer is on the hover group it
            // is in (`a:hover b { opacity }`).
            el = match p.map_or_else(|| number("hoverOpacity"), |p| p.hover_opacity) {
                Some(over) => el.group_opacity(opacity, over),
                None => el.opacity(opacity),
            }
        }
        // CSS `filter: blur()`, by its standard deviation in points.
        if let Some(sigma) = p.map_or_else(|| number("blur"), |p| p.blur) {
            el = el.blur(sigma)
        }
        // One rule for every part: a squircle as the web draws it, a circle or a pill round.
        if let Some(corner) = item.corner() {
            el = corner.on(el);
        }
        if let Some(radii) = p.map_or_else(
            || rows::attr::<f32, 4>(contract::rows::RADII, attr("radii")).map(|r| r.all()),
            |p| p.radii,
        ) {
            el = paint::corners(el, radii, item.round());
        }
        el = item.outlined(self, el);
        if let Some(token) = attr("shadow").filter(|_| !glass) {
            // `shadowScheme`: the palette's scheme a part on a page's colour casts its shadow in.
            let scheme = attr("shadowScheme").unwrap_or("scheme");
            let dark = self.palette.get(scheme).is_some_and(|s| s == "dark");
            el = self.elevate(el, token, dark);
        }
        // A part that is all shadow (the page's place) keeps its middle clear, as CSS does.
        if !glass && fallback.is_none() && attr("fill").is_none() && item.gradient.is_none() && item.casts() {
            el = el.fill(paint::CLEAR);
        }
        if let Some(c) = color("ring").filter(|_| !glass) {
            el = paint::hairline(
                el,
                p.map_or_else(|| number("ringWidth").unwrap_or(0.5), |p| p.ring_width),
                c,
            );
        }
        if let Some(c) = color("lip") {
            el = paint::lip(el, c);
        }
        if let (Some(at), Some(fill)) =
            (rows::attr::<f32, 2>(contract::rows::ARROW, attr("arrow").filter(|_| !glass)), fill())
        {
            el = paint::arrow(el, at.all(), fill);
        }
        el = item.dressed(self, el, env.reduced_motion);
        el = self.pseudo(el, item, id, env.reduced_motion);
        el = item.carded(self, id, el, env);
        el = self.footed(el, item, env.reduced_motion);
        // The page sees no pointer while it carries a drag: nothing lights or gives under it
        // until the drag ends (`.sidebar.dragging .tab:hover`).
        let hover = color("hover").filter(|_| !self.dragging);
        if let Some(c) = hover {
            el = el.hover(c)
        }
        if let Some(c) = color("press").filter(|_| !self.dragging) {
            el = el.press(c)
        }
        if class(cls::ADDRESS) {
            // `.address:is(:hover, :focus-within)`: the keyboard inside it lights it as the pointer does.
            el = el.hover_group()
        } else if class(cls::TAB)
            || class(cls::TAB_SCROLL)
            || class(cls::MEDIA_PLAYER)
            || class(cls::TAB_GROUP_HEADER)
            || class(cls::SPLIT_PART)
            || attr("hoverGroup").is_some()
        {
            el = pseudo::pointer_group(el, hover)
        }
        // CSS `z-index` among siblings: a key's label shows over the section under its row.
        if let Some(order) = p.map_or_else(|| number("order").map(|v| v as i16), |p| p.order) {
            el = el.paint_order(order)
        }
        // "width offset" of a ring while the keyboard is in the part, as `:focus` draws a field's.
        if let Some(ring) = rows::attr::<f32, 2>(contract::rows::FOCUS_RING, attr("focusRing"))
            && ring.words.is_empty()
            && let Some(focus) = self.palette_color("focus")
        {
            let [width, offset] = ring.all();
            el = el.focus_within_ring(width, offset, focus)
        }
        if let Some(label) = attr("hint") {
            el = el.child(motion::tip(self, label, number("height").unwrap_or(0.)))
        }
        if let Some(shown) = number("reveal") {
            el = self.revealed(el, id, shown)
        }
        // `-webkit-app-region`: a bar that moves the window, and a part of one that does not.
        el = match attr("drag") {
            Some("drag") => el.window_drag(),
            Some("none") => el.no_window_drag(),
            _ => el,
        };
        if !env.reduced_motion && attr("reload").is_some() {
            el = motion::turned(el, self.turning.contains(&id));
        }
        if !env.reduced_motion && let Some(degrees) = number("tilt") {
            el = motion::tilted(el, degrees, self.turning.contains(&id));
        }
        if attr("glyph").is_some() {
            el = el.a11y_hidden()
        }
        #[cfg(target_os = "windows")]
        if fields::backdrop(item) {
            let down = handles("pointerdown");
            el = el.children(crate::desktop::title_strip(self, move |tree| {
                if down { tree.event(id, "pointerdown") } else { tree.activate(id) }
            }))
        }
        if let Some(title) = attr("title") {
            el = el.help(title)
        }
        if let Some(cursor) = fields::cursor(&class, class(cls::TE_DIAL) && self.dial.is_some()) {
            el = el.cursor(cursor)
        }
        if handles("pointerdown") && !class(cls::TE_PAD) {
            el = el.press_on_down().on_press_tx(move |s: &mut Tree, tx| {
                s.event(id, "pointerdown");
                tx.live_only()
            })
        } else if item.tag == "button"
            || attr("option").is_some()
            || handles("click")
            || attr("toggle").is_some()
        {
            el = el
                .role(a11y::control(item))
                .disabled(attr("disabled").is_some())
                .label(attr("label").unwrap_or_default())
                .no_window_drag();
            if let Some(mode) = attr("switch") {
                el = el.checked(mode == "on");
            }
            if attr("disabled").is_none() {
                let focus_key = id.to_string();
                let listens = handles("keydown");
                let option = attr("option").is_some();
                let hold = attr("holdFocus").is_some();
                // A tab or favorite pressed with ⌘ or ⇧ waits for the button to come up, which only
                // its drag sees (`held_press`); one that cannot be dragged is chosen at once. So does
                // a picked tab pressed at all: its click would let go of the picks its drag carries.
                let waits = (class(cls::TAB_SELECT) || class(cls::FAVORITE_SELECT))
                    && (attr("dragSource").is_some() || handles("dragstart"));
                let in_picks = class(cls::IN_PICKS);
                // A row that only listens for clicks is not a Tab stop in HTML either.
                let stop = fields::tab_stop(&item.tag, attr("tabindex"), attr("option").is_some());
                el = el
                    .focusable(stop.is_some())
                    .tab_index(stop.unwrap_or_default())
                    .on_press_tx(move |s: &mut Tree, tx| {
                        let mods = tx.mods();
                        if waits && s.down_on == Some(id) && (mods.cmd || mods.shift || in_picks) {
                            s.held_press = Some((id, mods));
                        } else if s.suppress_click.take() != Some(id) {
                            s.activate_with(id, mods)
                        }
                        // The web cancelled this press's `mousedown`, so the field kept the
                        // keyboard. A Tab stop here took it at the press: hand it back.
                        if hold
                            && !tx.focus_visible()
                            && let Some(field) = s.kept.filter(|field| s.edits.contains_key(field))
                        {
                            tx.focus(field.to_string(), false)
                        }
                        tx.live_only()
                    })
                    // Rune follows AppKit, where Return belongs to a default button. Report
                    // the key instead: the host presses an HTML button unless a handler took it.
                    .on_key(move |s: &mut Tree, e, tx| {
                        if tx.focused() != Some(focus_key.as_str()) {
                            return false;
                        }
                        if option
                            && e.mods == rune::Mods::default()
                            && matches!(e.key, Key::Up | Key::Down)
                        {
                            let shown = s.options(id);
                            // A closed select shows only its choice: an arrow opens the list.
                            if shown.len() < 2 {
                                s.activate(id)
                            } else if let Some(next) =
                                fields::neighbour(&shown, id, e.key == Key::Down)
                            {
                                tx.focus(next.to_string(), true)
                            }
                            return true;
                        }
                        let Some(name) = fields::control_key(e, listens) else {
                            return false;
                        };
                        s.key(id, name, e.mods);
                        tx.live_only();
                        true
                    });
                // A tab is chosen as the button goes down, as Arc's is, not on release: the
                // page is on its way while the finger is still on the row. Rows give a little
                // under the press, Favorites' tiles a little more, as Arc's do.
                if class(cls::TAB_SELECT) || class(cls::FAVORITE_SELECT) {
                    el = el.press_on_down()
                }
                if !env.reduced_motion {
                    if class(cls::FAVORITE_SELECT) {
                        el = el.press_scale(0.99)
                    } else if class(cls::TAB_SELECT) {
                        el = el.press_scale(0.992)
                    } else if attr("widgetButton").is_some() {
                        el = el.press_scale(0.96)
                    }
                }
                if hold {
                    // Rune has no hook for a press going down, so note who has the keyboard
                    // while the pointer is on the way to it.
                    el = el.preserve_focus_on_press(true).on_pointer_move_local(
                        move |s: &mut Tree, _, tx| {
                            let focused = tx.focused().and_then(|key| key.parse::<Id>().ok());
                            if focused != Some(id) {
                                s.kept = focused.filter(|field| s.edits.contains_key(field));
                            }
                            tx.live_only()
                        },
                    )
                }
            }
        }
        // A part the component focuses without it being a control: a sheet, a step.
        if !(fields::pressable(item) || attr("range").is_some() || fielded)
            && let Some(order) = attr("tabindex").and_then(|v| v.parse::<i32>().ok())
        {
            el = el.focusable(true).tab_index(order);
        }
        if handles("dblclick") {
            el = el.on_double_press_tx(move |s: &mut Tree, tx| {
                s.event(id, "dblclick");
                tx.live_only()
            })
        }
        if handles("contextmenu") {
            el = el.on_secondary_press(move |s: &mut Tree, p, tx| {
                s.context_menu(id, p.x, p.y);
                tx.live_only()
            })
        }
        if handles("mouseup") {
            el = el.on_middle_press(move |s: &mut Tree, tx| {
                s.event(id, "mouseup");
                tx.live_only()
            })
        }
        if class(cls::ADDRESS) {
            el = el.on_hover_change(|s: &mut Tree, over, tx| {
                s.address_hover = over;
                // The title and the path trade places at once. Only a part with a motion of
                // its own, the buttons gliding in, takes time.
                tx.animated();
                tx.motion(rune::Spring::NONE)
            })
        }
        // The menu moves under a stationary pointer as it springs into place.
        // Only actual movement takes the selection back from the keyboard.
        if class(cls::NEW_MENU_ROW) || class(cls::BARK_MENU_ROW) {
            // A row that cannot be chosen takes no highlight: the row the pointer came from
            // stays the pointed one until it reports that the pointer left it.
            let idle = attr("disabled").is_some();
            el = el
                .on_pointer_move_local(move |s: &mut Tree, _, tx| {
                    if !idle && s.pointed_row != Some(id) {
                        s.pointed_row = Some(id);
                        s.event(id, "pointerenter");
                    }
                    tx.live_only();
                })
                .on_hover_change(move |s: &mut Tree, over, tx| {
                    if !over && s.pointed_row == Some(id) {
                        s.pointed_row = None;
                        s.event(id, "pointerleave");
                    }
                    tx.live_only();
                })
        } else if handles("pointerenter") || handles("pointerleave") {
            // The sidebar edge needs the exit point. Listbox options need the entry
            // point so Tessera can distinguish a moving pointer from a row scrolling
            // under it. An inline Rune canvas has no AppKit surface tracking the pointer.
            if class(cls::EDGE_WINDOW) || attr("role") == Some("option") {
                el = el.on_pointer_move_local(|s: &mut Tree, p, tx| {
                    s.pointer = [p.window_x, p.window_y];
                    tx.live_only();
                });
            }
            el = el.on_hover_change(move |s: &mut Tree, over, tx| {
                s.event(id, if over { "pointerenter" } else { "pointerleave" });
                tx.live_only()
            })
        }
        let minimum = number("min").unwrap_or(0.).clamp(0., 99.);
        let step = number("step").unwrap_or(5.).max(1.);
        if let Some(value) = number("range")
            && attr("disabled").is_some()
            && let Some(track) = item.slider_track(self, (value - minimum) / (100. - minimum))
        {
            // A disabled slider still shows where it is set.
            el = el.child(track);
        }
        if let Some(value) = number("range")
            && attr("disabled").is_none()
        {
            let percent = ((value - minimum) * 100. / (100. - minimum)).clamp(0., 100.);
            let ink = self
                .palette_color("ink-accent")
                .unwrap_or(rune::Color::BLACK);
            let text = self
                .palette_color("ink-text")
                .or_else(|| hex("#222222"))
                .unwrap_or(rune::Color::BLACK);
            let track = if let Some(scheme) = attr("dial") {
                cards::dial(
                    percent / 100.,
                    text,
                    scheme == "dark",
                    number("knobGrain").map(|opacity| opacity * env.grain_scale),
                )
            } else if let Some(width) = number("wave") {
                cards::wave(percent / 100., width, text)
            } else if let Some(track) = item.slider_track(self, percent / 100.) {
                track
            } else {
                row()
                    .h(5.)
                    .w_full()
                    .radius(3.)
                    .fill(ink.alpha(0.18))
                    .child(col().h(5.).grow(percent.max(0.01)).radius(3.).fill(ink))
                    .child(col().w(9.).h(9.).radius(4.5).mt(-2.).fill(ink))
                    .child(col().grow((100. - percent).max(0.01)))
            };
            el = el
                .label(attr("label").unwrap_or_default())
                // The arrow keys, and a reader's increment and decrement: a step each way.
                .range_value(f64::from(value), f64::from(minimum), 100.)
                .range_step(f64::from(step))
                .on_step(move |s: &mut Tree, steps, tx| {
                    let next = (value + steps as f32 * step).clamp(minimum, 100.);
                    s.event_value(id, "input", &next.to_string());
                    tx.live_only();
                })
                // Home and End: its ends, as a range input's.
                .on_step_limit(move |s: &mut Tree, end, tx| {
                    let next = if end { 100. } else { minimum };
                    if next != value {
                        s.event_value(id, "input", &next.to_string());
                    }
                    tx.live_only();
                })
                .child(track)
                .focusable(true);
            // The dial turns with the wheel. A slider leaves it to the page around it,
            // as a range input does: scrolling past one must not change it.
            if class(cls::TE_DIAL) {
                el = el.on_wheel(move |s: &mut Tree, w, tx| {
                    let now = rune::time::Instant::now();
                    if let Some(next) = s.turn.wheel(value, w.dy, minimum, now) {
                        s.event_value(id, "input", &next.to_string());
                    }
                    tx.live_only();
                    true
                });
            }
        }
        if class(cls::PROFILE_VIEWPORT) || class(cls::TAB_SCROLL) {
            el = el.on_wheel(move |s: &mut Tree, w, tx| {
                tx.live_only();
                let Some((x, y)) = sideways(w.dx, w.dy, w.precise, w.mods.shift) else {
                    s.wheeled = Some(tx.clock());
                    return false;
                };
                write_line(&format!(
                    "event {}",
                    json!({"id":id,"kind":"swipe","x":x,"y":y,"precise":w.precise})
                ));
                true
            });
        }
        if class(cls::SPLIT_DIVIDER)
            && let Some(panes) = attr("panes").and_then(|v| v.parse::<Id>().ok())
        {
            // A stacked split's divider lies across the page and drags up and down.
            let cursor = if attr("splitAxis") == Some("y") {
                Cursor::ResizeRow
            } else {
                Cursor::ResizeColumn
            };
            el = el.cursor(cursor).no_window_drag().on_drag(
                move |tree: &mut Tree, d, tx| {
                    let kind = match d.phase {
                        Phase::Down => "splitStart",
                        Phase::Move => "split",
                        Phase::Up => "splitEnd",
                    };
                    if let Some(bounds) = tree.anchors.get(&panes) {
                        let [_, _, width, height] = bounds.get();
                        write_line(&format!(
                            "event {}",
                            json!({"id":id,"kind":kind,"x":d.dx,"y":d.dy,"width":width,"height":height})
                        ))
                    }
                    tx.live_only()
                },
            )
        } else if (attr("range").is_some() && attr("disabled").is_none()) || class(cls::TE_PAD) {
            let pad = class(cls::TE_PAD);
            let dial = class(cls::TE_DIAL);
            let initial = number("range").unwrap_or_default();
            let wave = attr("wave").is_some();
            let thumb = item.slider_thumb();
            el = el.on_drag(move |s: &mut Tree, d, tx| {
                let [x, y] = d.window_point();
                // A patch can drop the part while it is held: the rest of the drag is nobody's.
                let Some(anchor) = s.anchors.get(&id) else {
                    if dial {
                        s.dial = None
                    }
                    return;
                };
                let [left, top, w, h] = anchor.get();
                // The wave's handle is a pill whose middle marks the value, as a range input's is.
                let a = if wave {
                    cards::wave_value(x - left, w)
                } else {
                    widget::slider_share(x - left, w, thumb)
                };
                let b = ((y - top) / h.max(1.)).clamp(0., 1.);
                if dial {
                    let dx = x - left - w / 2.;
                    let dy = y - top - h / 2.;
                    let angle = (dx.hypot(dy) >= 6.).then(|| dy.atan2(dx).to_degrees());
                    match d.phase {
                        Phase::Down => s.dial = Some((initial, angle)),
                        Phase::Move => {
                            if let Some((mut value, last)) = s.dial
                                && let Some(next) = angle
                            {
                                if let Some(prev) = last {
                                    let delta = (next - prev + 540.) % 360. - 180.;
                                    value = (value + 100. * delta / 270.).clamp(0., 100.);
                                    s.event_value(id, "input", &value.to_string());
                                }
                                s.dial = Some((value, angle));
                            }
                        }
                        Phase::Up => s.dial = None,
                    }
                } else if pad {
                    let kind = match d.phase {
                        Phase::Down => "padStart",
                        Phase::Move => "padMove",
                        Phase::Up => "padEnd",
                    };
                    write_line(&format!(
                        "event {}",
                        json!({"surface":s.surface,"id":id,"kind":kind,"x":a,"y":b})
                    ));
                } else {
                    let value = minimum + (((100. - minimum) * a) / step).round() * step;
                    s.event_value(id, "input", &value.min(100.).to_string())
                }
                tx.live_only()
            })
        } else if class(cls::SIDEBAR_EDGE) {
            el = el.cursor(Cursor::ResizeColumn).no_window_drag().on_drag(
                move |s: &mut Tree, d, tx| {
                    let kind = match d.phase {
                        Phase::Down => "resizeStart",
                        Phase::Move => "resize",
                        Phase::Up => "resizeEnd",
                    };
                    s.resizing = !matches!(d.phase, Phase::Up);
                    // When the pointer was read, for the drag's speed: a slow one snaps to 228
                    // (`sidebar-resize.ts`). Moves a frame takes together keep their own times.
                    let read = tx.input_time().unwrap_or_else(rune::time::Instant::now);
                    // The first reading starts the clock, so none comes before it.
                    let epoch = *EPOCH.get_or_init(|| read);
                    let at = read.saturating_duration_since(epoch).as_secs_f64() * 1000.;
                    #[cfg(test)]
                    s.sent.borrow_mut().push(format!("{kind} {id}"));
                    write_line(&format!(
                        "event {}",
                        json!({"id":id,"kind":kind,"x":d.dx,"at":at})
                    ));
                    // Let go, an edge the drag kept drawn while hidden is taken away.
                    if matches!(d.phase, Phase::Up) {
                        tx.instant()
                    } else {
                        tx.live_only()
                    }
                },
            )
        } else if let Some(source) = attr("dragSource")
            .and_then(|id| id.parse().ok())
            .or_else(|| handles("dragstart").then_some(id))
        {
            // Rune captures the innermost press target. Forward a real drag to the row
            // that owns it, keeping short movements as clicks on its button. A button that
            // acts as it goes down has no release click to keep from the drag's end, and a
            // reader's press or Space, which come with no mouse-down, would find it in the way.
            let on_down = class(cls::TAB_SELECT) || class(cls::FAVORITE_SELECT);
            el = el.on_drag(move |s: &mut Tree, d, tx| match d.phase {
                Phase::Down => {
                    s.suppress_click = None;
                    s.held_press = None;
                    s.down_on = Some(id);
                    tx.live_only()
                }
                Phase::Move if !s.dragging && d.dx.hypot(d.dy) < 4. => tx.live_only(),
                Phase::Move => {
                    s.carry.to(s.carry_to(d.window_point()));
                    #[cfg(target_os = "windows")]
                    crate::desktop::carry(Some(d.window_point()));
                    if !s.dragging {
                        s.dragging = true;
                        s.carry.take_up([d.start_x, d.start_y]);
                        s.event(source, "dragstart");
                        s.drop_at("dragover", d.window_point());
                        tx.instant()
                    } else {
                        s.drop_at("dragover", d.window_point());
                        tx.live_only()
                    }
                }
                Phase::Up if s.dragging => {
                    s.carry.let_go();
                    #[cfg(target_os = "windows")]
                    crate::desktop::carry(None);
                    s.down_on = None;
                    s.held_press = None;
                    if !on_down {
                        s.suppress_click = Some(id);
                    }
                    if !d.cancelled() {
                        s.drop_at("drop", d.window_point())
                    }
                    s.dragging = false;
                    s.event(source, "dragend");
                    tx.instant()
                }
                Phase::Up => {
                    s.down_on = None;
                    // Let go where it went down, a press held for ⌘ or ⇧ chooses the tab now.
                    if let Some((pressed, mods)) = s.held_press.take()
                        && pressed == id
                        && !d.cancelled()
                    {
                        s.activate_with(id, mods)
                    }
                    tx.live_only()
                }
            })
        }
        el = match attr("align") {
            Some("center") => el.items_center(),
            Some("flex-start") => el.items_start(),
            Some("end") => el.items_end(),
            _ => el.items_stretch(),
        };
        el = match attr("justify") {
            Some("center") => el.justify_center(),
            Some("between") => el.justify_between(),
            Some("end") => el.justify_end(),
            _ => el,
        };
        // `.sidebar.floating`: out over the page, `floating` in from the window's edges, and where the
        // shell slides it.
        if class(cls::SIDEBAR)
            && let Some(rest) = number("floating")
        {
            let left = self.floating_left.unwrap_or(rest);
            el = el.pin(Some(left), Some(rest), None, Some(rest));
        } else if let Some(left) = self.sidebar_left
            && class(cls::SIDEBAR)
        {
            el = el
                .absolute(left - number("width").unwrap_or(left), 0.)
                .h_full();
        }
        // A field's padding is its editor's (`fields.rs`), so a press there lands in the text.
        let pad = |key: &str| number(key).filter(|_| !fielded);
        if let Some(left) = self.sidebar_left
            && class(cls::CONTENT)
        {
            el = el.pl(left)
        } else if let Some(x) = pad("padding-left") {
            el = el.pl(x)
        }
        if let Some(x) = pad("padding-right") {
            el = el.pr(x)
        }
        if let Some(x) = pad("padding-top") {
            el = el.pt(x)
        }
        if let Some(x) = pad("padding-bottom").filter(|_| !end_room.get()) {
            el = el.pb(x)
        }
        if let Some(x) = number("margin-left") {
            el = el.ml(x)
        }
        if let Some(x) = number("margin-right") {
            el = el.mr(x)
        }
        if let Some(x) = number("margin-top") {
            el = el.mt(x)
        }
        if let Some(x) = number("margin-bottom") {
            el = el.mb(x)
        }
        if attr("inert").is_some() {
            el = el.inert().a11y_hidden();
        }
        let control = !(handles("pointerdown") && !class(cls::TE_PAD)) && fields::pressable(item);
        let painted = item.gradient.is_some() || item.texture().is_some() || class(cls::TE_PAD);
        let kind = a11y::Kind {
            plain: boxed.get() && !control,
            container: control || painted,
            field: self.edits.contains_key(&id),
            spoken: self.surface != 0,
        };
        // A select says what its chosen option does, or its list once open (`select.rs`).
        if attr("select").is_none() && !fielded {
            el = a11y::describe(el, item, kind);
        }
        el = shell::decorate(el, item, self, env);
        if let Some(scene) = &self.intro {
            el = scene.dress(item, el, env.reduced_motion)
        }
        // `scrollBar`: the system's scroll bar over the viewport's edge, in the part's ink, as
        // a page's own `overflow: auto` shows one. Last: its area takes the part's place.
        if scrolls && attr("scrollBar").is_some() {
            use rune_kit::{ScrollBar, ScrollBarStyle};
            let ink = color("color")
                .or_else(|| hex(ink_text()))
                .unwrap_or(rune::Color::BLACK);
            let dark = self
                .palette
                .get("scheme")
                .is_some_and(|scheme| scheme == "dark");
            el = el.scroll_bar_styled(
                ScrollBarStyle::neutral(dark)
                    .thumb(ink.alpha(0.3))
                    .thumb_hover(ink.alpha(0.5)),
            );
        }
        #[cfg(feature = "settings-player")]
        if attr("settingsPlayer").is_some() {
            el = self.settings.borrow().paint(self, item, el);
        }
        // The card a drag carries is drawn over the window, on the pointer, not where it sits.
        if class(cls::DRAG_GHOST) {
            return self.carried(el, item, id, env.reduced_motion);
        }
        el
    }
}

pub(crate) fn view(tree: &Tree, cx: &mut Cx<Tree>) -> El {
    // The field with the keyboard as its model says now: `focused` is set once a frame is
    // drawn, a frame too late for the caret this view draws.
    let caret = tree
        .edits
        .iter()
        .filter(|(_, edit)| edit.focused)
        .find_map(|(&id, _)| Some((id, cx.caret(&id.to_string())?)));
    if let Some((_, line)) = caret {
        tree.caret.set(line);
    }
    tree.caret_of.set(caret.map(|(id, _)| id));
    tree.scale.set(cx.env().scale);
    #[cfg(any(target_os = "linux", test))]
    tree.backdrops.borrow_mut().clear();
    #[cfg(feature = "settings-player")]
    tree.settings.borrow_mut().sample(tree, cx);
    tree.targets.borrow_mut().clear();
    tree.floats.borrow_mut().clear();
    if let Some(root) = tree.nodes.get(&0) {
        if let Some(color) = root
            .children
            .first()
            .and_then(|id| tree.nodes.get(id))
            .and_then(|node| node.attrs.get("focus"))
            .and_then(|s| hex(s))
        {
            cx.focus_ring(2., -2., color)
        }
        // Windows' caption buttons, over whichever bar is under them (`themePaint` in `Styles.ts`). A window
        // without them (`App::titlebar`) takes neither.
        if let Some(height) = tree.palette.get("caption-height").and_then(|v| v.parse().ok()) {
            cx.titlebar_height(height)
        }
        if let Some(ink) = tree.palette_color("caption-ink") {
            cx.caption_color(ink)
        }
        let tiles = if tree.palette.get("grain").is_some_and(|v| v != "0") {
            cx.layout_with("0", |[_, _, w, h]| {
                ((w / TILE).ceil() as usize, (h / TILE).ceil() as usize)
            })
            .unwrap_or((4, 3))
        } else {
            (0, 0)
        };
        let root = tree.element(
            0,
            DrawEnv {
                tiles,
                grain_scale: if cx.env().scale < 1.5 { 0.5 } else { 1. },
                reduced_motion: cx.is_reduced_motion(),
            },
        );
        // Their rings were built with the wait they arrive on.
        tree.arrivals.borrow_mut().clear();
        // After everything else, so a float draws over the window and takes its presses first.
        root.children(tree.floats.borrow_mut().drain(..))
    } else {
        col()
    }
}
