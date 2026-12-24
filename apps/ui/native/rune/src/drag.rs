use super::contract::cls;
use super::{Id, Item, Tree, motion};
use rune::{El, Live, col};
use serde_json::{Value, json};
use std::cell::{Cell, OnceCell};

/// Where the pointer carrying a tab is, in window points, which the tab's card (`.drag-ghost`) follows
/// without the view being built again, and where in the part it was pressed on.
#[derive(Default)]
pub(super) struct Carry {
    at: OnceCell<Live<[f32; 2]>>,
    grab: Cell<[f32; 2]>,
    // The drag was let go: the card stands where it was last drawn, in layout rather than on the
    // pointer's live offset, so the tile or row it becomes flies from there (`matched`).
    let_go: Cell<bool>,
    // The card's width, and how far it reaches right of the pointer.
    reach: Cell<[f32; 2]>,
}

/// How far a carried card keeps from the page: what it is lifted by, and a hair more.
const PAGE_CLEARANCE: f32 = 6.;

impl Carry {
    fn at(&self) -> &Live<[f32; 2]> {
        self.at.get_or_init(|| Live::new([0.; 2]))
    }

    /// The pointer moved to `point`, carrying the drag or about to.
    pub(super) fn to(&self, point: [f32; 2]) {
        self.at().set(point);
    }

    /// The drag began with the pointer `grab` into the part pressed, from its top left.
    pub(super) fn take_up(&self, grab: [f32; 2]) {
        self.grab.set(grab);
        self.let_go.set(false);
    }

    /// The drag was let go.
    pub(super) fn let_go(&self) {
        self.let_go.set(true);
    }

    /// Where a card `size` big sits from the pointer: a tile is centred on it, as Arc holds a
    /// Favorite, and a row is held where it was pressed, kept inside the row.
    fn offset(&self, [w, h]: [f32; 2], tile: bool) -> [f32; 2] {
        if tile {
            return [-w / 2., -h / 2.];
        }
        let [x, y] = self.grab.get();
        [-x.clamp(0., w), -y.clamp(0., h)]
    }
}

impl Item {
    pub(super) fn drop_value(&self) -> Option<&'static str> {
        let value = if self.class(cls::SPLIT_PANES) {
            "split-panes"
        } else if self.tokens("events")("drop") {
            ""
        } else {
            return None;
        };
        if ["hidden", "disabled", "inert"]
            .iter()
            .any(|key| self.attrs.contains_key(*key))
        {
            return None;
        }
        Some(value)
    }
}

impl Tree {
    /// The card a drag carries, `el`, drawn over the whole window on the pointer (`floats`) rather
    /// than where it sits, and nothing in its place. Its shape, a row or a tile, comes from the patch,
    /// and it morphs between them on its own spring (`motion::carried`) as the pointer stays on it.
    pub(super) fn carried(&self, el: El, item: &Item, id: Id, reduced: bool) -> El {
        let number = |k: &str| item.attrs.get(k).and_then(|v| v.parse::<f32>().ok());
        let size = [number("width").unwrap_or(0.), number("height").unwrap_or(0.)];
        let tile = item.class(cls::DRAG_GHOST_TILE);
        let [x, y] = self.carry.offset(size, tile);
        self.carry.reach.set([size[0], size[0] + x]);
        // Its place in the window is the pointer's, less where it is held: the pointer moves it
        // live, and the hold springs with its look.
        let card = el.key(format!("{id}-carried"));
        // Let go, it is laid out where the pointer left it: a flight starts from a part's layout, which
        // a live offset is not part of.
        let card = if self.carry.let_go.get() {
            let [px, py] = self.carry.at().get();
            card.absolute(px + x, py + y)
        } else {
            card.absolute(x, y).live_offset(self.carry.at())
        };
        let card = card
            // The title, fading as it squashes into a tile, stays inside the card.
            .clip_rounded(if tile { 12. } else { 9. })
            .inert()
            .a11y_hidden();
        self.floats
            .borrow_mut()
            .push(motion::carried(card, tile, reduced));
        col().absolute(0., 0.)
    }

    /// Where the pointer at `point` carries the sidebar's card. The page is a view of its own over this
    /// one, which the card would pass under: it stops at the page's edge, where the page shows what is
    /// carried itself.
    pub(super) fn carry_to(&self, [x, y]: [f32; 2]) -> [f32; 2] {
        let [width, reach] = self.carry.reach.get();
        let page = self.targets.borrow().iter().find_map(|(id, bounds, _)| {
            let page = self.nodes.get(id)?.class(cls::SPLIT_PANES);
            page.then(|| bounds.get()[0])
        });
        match page {
            // A sidebar floating over the page leaves no room beside it.
            Some(left) if left > width => [x.min(left - PAGE_CLEARANCE - reach), y],
            _ => [x, y],
        }
    }

    pub(super) fn drop_at(&self, kind: &str, point: [f32; 2]) {
        if let Some(event) = self.drop_event(kind, point) {
            super::write_line(&format!("event {event}"));
        }
    }

    fn drop_event(&self, kind: &str, [x, y]: [f32; 2]) -> Option<Value> {
        // Input can arrive after a patch but before the next layout. The old
        // bounds can still cover a live target underneath a removed row.
        for &(id, ref bounds, inset) in self.targets.borrow().iter().rev() {
            let rect @ [l, t, w, h] = bounds.get();
            // Keep the preview in page coordinates when the pointer reaches the window frame.
            // A sidebar or toolbar between the page and the frame still owns its own space.
            let left = if l <= inset { 0. } else { l };
            let top = if t <= inset { 0. } else { t };
            if w > 0.
                && h > 0.
                && x >= left
                && x < l + w + inset
                && y >= top
                && y < t + h + inset
                && let Some(value) = self.nodes.get(&id).and_then(Item::drop_value)
            {
                return Some(json!({
                    "kind":kind, "id":id, "x":(x-l).clamp(0.,w), "y":(y-t).clamp(0.,h),
                    "rect":rect, "value":value
                }));
            }
        }
        // Leaving the last target clears the split preview.
        (kind == "dragover").then(|| json!({"kind":kind,"id":0}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Id, Live, Patch};

    fn item(id: Id, attrs: Value) -> Item {
        serde_json::from_value(json!({"id":id,"tag":"div","attrs":attrs,"children":[]})).unwrap()
    }

    #[test]
    fn a_carried_row_stays_where_it_was_pressed_and_a_tile_is_centred() {
        let carry = Carry::default();
        carry.take_up([30., 12.]);
        assert_eq!(carry.offset([200., 38.], false), [-30., -12.]);
        assert_eq!(carry.offset([56., 44.], true), [-28., -22.]);
        // Pressed past a row's end, as on a wide tile taken into a narrow row, it is held at its end.
        carry.take_up([260., 50.]);
        assert_eq!(carry.offset([200., 38.], false), [-200., -38.]);
        carry.to([120., 300.]);
        assert_eq!(carry.at().get(), [120., 300.]);
        carry.let_go();
        assert!(carry.let_go.get());
        carry.take_up([0., 0.]);
        assert!(!carry.let_go.get());
    }

    #[test]
    fn a_carried_row_stops_at_the_page_and_never_passes_under_it() {
        let mut tree = Tree::default();
        tree.apply(Patch {
            put: vec![item(1, json!({"class":"split-panes"}))],
            drop: vec![],
        });
        let page = Live::new([260., 42., 1172., 850.]);
        tree.targets.get_mut().push((1, page.clone(), 8.));
        // Held 90 in, a row 244 wide reaches 154 past the pointer.
        tree.carry.reach.set([244., 154.]);
        assert_eq!(tree.carry_to([60., 300.]), [60., 300.]);
        assert_eq!(tree.carry_to([240., 300.]), [100., 300.]);
        assert_eq!(tree.carry_to([900., 500.]), [100., 500.]);
        // With the sidebar floating, the page is under it.
        page.set([8., 8., 1424., 884.]);
        assert_eq!(tree.carry_to([240., 300.]), [240., 300.]);
    }

    #[test]
    fn drag_across_a_patch_that_removed_the_target() {
        let mut tree = Tree::default();
        tree.apply(Patch {
            put: vec![
                item(1, json!({"class":"split-panes"})),
                item(2, json!({"events":"dragover drop"})),
            ],
            drop: vec![],
        });
        tree.targets.get_mut().extend([
            (1, Live::new([10., 20., 80., 40.]), 0.),
            (2, Live::new([15., 22., 50., 30.]), 0.),
        ]);
        let point = [20., 25.];
        assert_eq!(tree.drop_event("dragover", point).unwrap()["id"], 2);
        tree.apply(Patch {
            put: vec![],
            drop: vec![2],
        });
        assert_eq!(
            tree.drop_event("drop", point),
            Some(json!({
                "kind":"drop", "id":1, "x":10., "y":5., "rect":[10.,20.,80.,40.], "value":"split-panes"
            }))
        );
        tree.apply(Patch {
            put: vec![],
            drop: vec![1],
        });
        assert_eq!(
            tree.drop_event("dragover", point),
            Some(json!({"kind":"dragover","id":0}))
        );
        assert_eq!(tree.drop_event("drop", point), None);
    }

    #[test]
    fn page_edges_reach_the_window_frame_but_leave_the_sidebar_and_toolbar_alone() {
        let mut tree = Tree::default();
        tree.apply(Patch {
            put: vec![item(1, json!({"class":"split-panes","dropInset":"8"}))],
            drop: vec![],
        });
        let page = Live::new([260., 48., 732., 544.]);
        tree.targets.get_mut().push((1, page.clone(), 8.));
        assert_eq!(tree.drop_event("drop", [999., 300.]).unwrap()["x"], 732.);
        assert_eq!(tree.drop_event("drop", [500., 599.]).unwrap()["y"], 544.);
        assert_eq!(tree.drop_event("drop", [259., 300.]), None);
        assert_eq!(tree.drop_event("drop", [500., 47.]), None);
        assert_eq!(tree.drop_event("drop", [1000., 300.]), None);
        page.set([8., 8., 984., 584.]);
        assert_eq!(tree.drop_event("dragover", [500., 0.]).unwrap()["y"], 0.);
        assert_eq!(tree.drop_event("drop", [0., 300.]).unwrap()["x"], 0.);
    }

    #[test]
    fn patch_can_revoke_a_drop_without_removing_the_node() {
        let mut tree = Tree::default();
        tree.targets
            .get_mut()
            .push((1, Live::new([0., 0., 50., 30.]), 0.));
        for attrs in [
            json!({"events":"dragover"}),
            json!({"events":"drop","disabled":"1"}),
            json!({"class":"split-panes","hidden":"1"}),
            json!({"class":"split-panes","inert":"1"}),
        ] {
            tree.apply(Patch {
                put: vec![item(1, attrs)],
                drop: vec![],
            });
            assert_eq!(tree.drop_event("drop", [2., 2.]), None);
        }
    }
}
