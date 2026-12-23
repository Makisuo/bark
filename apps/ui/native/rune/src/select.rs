//! A `<select>`: a face as wide as its longest choice with a chevron at its end, and its
//! choices in a menu that floats over the window while it is open (`.bark-menu`'s surface).
use super::contract::rows as forms;
use super::{DrawEnv, Id, Item, Tree, a11y, paint, rows};
use rune::{Align, Color, El, Key, Side, col, row, text};

/// The side of the chevron and of a row's check mark.
const MARK: f32 = 14.;

/// `select`, "left right chevron": the room before the label and after it, and how far
/// from the end the middle of the chevron is.
fn room(value: Option<&str>) -> [f32; 3] {
    rows::attr::<f32, 3>(forms::SELECT, value).map_or([0.; 3], |row| row.all())
}

impl Tree {
    fn mark(&self, name: &str, ink: &str) -> Option<El> {
        let cache = self.images.as_ref()?;
        let drawn = self.glyph(cache, name, MARK, ink, None);
        Some(col().w(MARK).h(MARK).pixels(&drawn).inert().a11y_hidden())
    }

    /// The select in place of its children: a button that shows `chosen` and opens its list.
    /// `sizer` holds every choice on a line of its own; `expanded` puts the choices in the
    /// window's float layer. A press or an arrow key is the chosen option's, which the host
    /// answers by opening the list.
    pub(super) fn select(&self, id: Id, item: &Item, env: DrawEnv) -> El {
        let attr = |key: &str| item.attrs.get(key).map(String::as_str);
        let number = |key: &str| attr(key).and_then(|v| v.parse::<f32>().ok());
        let [left, right, chevron] = room(attr("select"));
        let ink = attr("color").map_or("#222222", |name| {
            self.palette.get(name).map_or(name, String::as_str)
        });
        let color = self.tint(ink).unwrap_or(Color::BLACK);
        let label = |value: &str| {
            text(value.to_owned())
                .truncate()
                .font(paint::font(item))
                .color(color)
        };
        // No height of its own: the choices only hold the face as wide as the longest of them.
        let sizer = col()
            .h(0.)
            .pl(left)
            .pr(right)
            .opacity(0.)
            .inert()
            .a11y_hidden()
            .children(attr("sizer").unwrap_or_default().lines().map(label));
        let options: Vec<Id> = item
            .children
            .iter()
            .copied()
            .filter(|n| self.nodes.get(n).is_some_and(|node| node.attrs.contains_key("option")))
            .collect();
        let chosen = options
            .iter()
            .copied()
            .find(|n| self.nodes.get(n).is_some_and(|node| !node.attrs.contains_key("hidden")));
        let open = attr("expanded").is_some();
        if open {
            self.float(id, item, options.iter().map(|&n| self.choice(n, ink, env)).collect());
        }
        let focus_key = id.to_string();
        let mut face = col()
            .child(sizer)
            .child(
                row()
                    .grow(1.)
                    .items_center()
                    .pl(left)
                    .pr(right)
                    .child(label(attr("chosen").unwrap_or_default())),
            )
            .focusable(true)
            .no_window_drag()
            .on_press(move |s: &mut Tree, tx: &mut rune::Tx| {
                if let Some(chosen) = chosen {
                    s.activate(chosen)
                }
                tx.live_only()
            })
            .on_key(move |s: &mut Tree, e, tx| {
                let opens = e.mods == rune::Mods::default()
                    && matches!(e.key, Key::Up | Key::Down | Key::Enter);
                let Some(chosen) = chosen.filter(|_| opens) else {
                    return false;
                };
                if tx.focused() != Some(focus_key.as_str()) {
                    return false;
                }
                s.activate(chosen);
                tx.live_only();
                true
            });
        if let Some(scale) = number("pressScale") {
            face = face.press_scale(scale);
        }
        // A reader meets the pop-up button the chosen option is, then the list in its place.
        let said = a11y::Kind { container: true, ..a11y::Kind::default() };
        face = match chosen.and_then(|n| self.nodes.get(&n)).filter(|_| !open) {
            Some(choice) => a11y::describe(face, choice, said),
            None => face.a11y_hidden(),
        };
        let height = number("height").unwrap_or(MARK);
        match self.mark("icon-chevron-down", ink) {
            Some(mark) => face.child(mark.pin(
                None,
                Some((height - MARK) / 2.),
                Some(chevron - MARK / 2.),
                None,
            )),
            None => face,
        }
    }

    /// A row of the open menu: highlighted under the pointer and the arrow keys alike, as a
    /// menu's rows are, with a check before the chosen one.
    fn choice(&self, id: Id, ink: &str, env: DrawEnv) -> El {
        let mut row = self.element(id, env).no_focus_ring();
        if let Some(highlight) = self.tint("tile-hover") {
            row = row.focus_highlight(highlight);
        }
        let Some(node) = self.nodes.get(&id) else {
            return row;
        };
        let height = node.attrs.get("height").and_then(|v| v.parse::<f32>().ok());
        match self.mark("icon-check", ink) {
            Some(check) if node.attrs.get("check").is_some_and(|v| v == "1") => row.child(
                check.absolute(5., (height.unwrap_or(MARK) - MARK) / 2.),
            ),
            _ => row,
        }
    }

    /// The menu under its select, over a layer that closes it on a press anywhere else.
    fn float(&self, id: Id, item: &Item, rows: Vec<El>) {
        let dark = self.palette.get("scheme").is_some_and(|s| s == "dark");
        // `border-radius: 12px`, a squircle as every popover's is.
        let mut menu = paint::Corner::of(12., None, false)
            .on(col().key(format!("{id}-menu")).padding(5.).children(rows));
        if let (Some(top), Some(bottom)) = (self.tint("sheet"), self.tint("sheet-end")) {
            menu = menu.fill(top).gradient(top, bottom);
        }
        let list = a11y::Kind::default();
        let menu = self.elevate(a11y::describe(menu, item, list), "site", dark)
            .anchored_fit(id.to_string(), Side::Bottom, Align::Start, 4.)
            // Closing hands the keyboard back to the select.
            .focus_return(id.to_string());
        // The host closes an open select on Escape, wherever it is reported from.
        let away = col()
            .key(format!("{id}-away"))
            .pin(Some(0.), Some(0.), Some(0.), Some(0.))
            .a11y_hidden()
            .on_press(move |s: &mut Tree, tx: &mut rune::Tx| {
                s.key(id, "Escape", rune::Mods::default());
                tx.live_only()
            });
        #[cfg(any(target_os = "linux", test))]
        let away = {
            let bounds = rune::Live::new([0.; 4]);
            self.backdrops.borrow_mut().push((id, bounds.clone()));
            away.drawn_rect_into(&bounds)
        };
        self.floats.borrow_mut().extend([away, menu]);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_select_names_the_room_round_its_label() {
        assert_eq!(room(Some("12 20 6")), [12., 20., 6.]);
        assert_eq!(room(None), [0.; 3]);
        assert_eq!(room(Some("12 20")), [0.; 3]);
    }
}
