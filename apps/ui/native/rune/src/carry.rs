//! The page a dragged tab is carried as, in a window of its own on Windows. The overlay there is an opaque
//! window cut to what it draws, and a card moving in it is drawn and cut anew for each place, a frame apart
//! at times. In a small window the card is drawn once, and the window moves with the pointer.
//!
//! The overlay keeps the card where the pointer is all the same (`Tree::follow_pointer`), uncut, so that it
//! glides into a pane from there.
use super::contract::cls;
use super::images::{self, Source};
use super::{HashMap, Id, Item, Patch, Tree};
use std::hash::{DefaultHasher, Hash, Hasher};

/// The room round the card in its window, for its corners as it leans.
const MARGIN: f32 = 14.;

/// A carried page: how the pointer holds it, its size, and what it looks like, as one number.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Card {
    hold: [f32; 4],
    size: [f32; 2],
    pub(crate) looks: u64,
}

impl Card {
    /// The card `tree` carries on the pointer, if it does.
    pub(crate) fn of(tree: &Tree) -> Option<Self> {
        let item = tree
            .nodes
            .values()
            .find(|item| item.class(cls::SPLIT_DROP_CARD))?;
        if item.attrs.contains_key("hidden") {
            return None;
        }
        let number = |key: &str| item.attrs.get(key).and_then(|v| v.parse().ok());
        Some(Self {
            hold: hold(item)?,
            size: [number("width")?, number("height")?],
            looks: looks(tree, item),
        })
    }

    /// Where the card goes in the overlay with the pointer at `x`, `y` in it.
    pub(crate) fn place(&self, [x, y]: [f32; 2]) -> [f32; 2] {
        place(self.hold, [x, y])
    }

    /// Its window's place, from the overlay's: left, top, width and height.
    pub(crate) fn window(&self, point: [f32; 2]) -> [f32; 4] {
        let [left, top] = self.place(point);
        let [width, height] = self.size;
        [
            left - MARGIN,
            top - MARGIN,
            width + 2. * MARGIN,
            height + 2. * MARGIN,
        ]
    }
}

/// How the pointer holds a card (`hold`, in `SplitDrag.ts`): how far in from its left and top, and the
/// furthest right and down it goes.
fn hold(item: &Item) -> Option<[f32; 4]> {
    let held: Vec<f32> = item
        .attrs
        .get("hold")?
        .split(' ')
        .filter_map(|n| n.parse().ok())
        .collect();
    held.try_into().ok()
}

fn place([across, down, right, foot]: [f32; 4], [x, y]: [f32; 2]) -> [f32; 2] {
    let along = |at: f32, held: f32, end: f32| (at - held).min(end).max(0.).round();
    [along(x, across, right), along(y, down, foot)]
}

/// Whether an attribute says only where the card is.
fn places(key: &str) -> bool {
    matches!(key, "left" | "top" | "hold")
}

fn looks(tree: &Tree, item: &Item) -> u64 {
    let mut sum = 0_u64;
    let mut add = |id: Id, item: &Item| {
        for (key, value) in item.attrs.iter().filter(|(key, _)| !places(key)) {
            let mut hasher = DefaultHasher::new();
            (id, key, value).hash(&mut hasher);
            // Attributes come in no order.
            sum = sum.wrapping_add(hasher.finish());
        }
        let mut hasher = DefaultHasher::new();
        (id, &item.text, &item.children).hash(&mut hasher);
        sum = sum.wrapping_add(hasher.finish());
    };
    each(tree, item, &mut add);
    for name in ["ink-palette", "ink-text", "scheme"] {
        let mut hasher = DefaultHasher::new();
        (name, tree.palette.get(name)).hash(&mut hasher);
        sum = sum.wrapping_add(hasher.finish());
    }
    sum
}

fn each(tree: &Tree, item: &Item, visit: &mut impl FnMut(Id, &Item)) {
    visit(item.id, item);
    for child in item.children.iter().filter_map(|id| tree.nodes.get(id)) {
        each(tree, child, visit)
    }
}

/// All of what the card's window draws: the overlay's root, for its colours, with the card alone in it, and
/// the page's picture, which a tree gives up to its window once it has it.
pub(crate) fn picture(tree: &Tree, image: Option<&Source>) -> Option<Patch> {
    let root = tree.nodes.values().find(|item| item.tag == "root")?;
    // The part that says the theme's colours, which is not always the root.
    let themed = tree.nodes.values().find(|item| item.class(cls::OVERLAY))?;
    let card = tree
        .nodes
        .values()
        .find(|item| item.class(cls::SPLIT_DROP_CARD))?;
    let copy = |item: &Item, attrs: HashMap<String, String>, children: Vec<Id>| Item {
        id: item.id,
        tag: item.tag.clone(),
        text: item.text.clone(),
        attrs,
        children,
        version: 0,
        gradient: None,
        key: String::new(),
        parsed: None,
    };
    let mut put = vec![copy(themed, themed.attrs.clone(), vec![card.id])];
    if themed.id != root.id {
        put.insert(0, copy(root, root.attrs.clone(), vec![themed.id]));
    }
    each(tree, card, &mut |id, item| {
        let mut attrs = item.attrs.clone();
        if id == card.id {
            attrs.remove("hold");
            for side in ["left", "top"] {
                attrs.insert(side.into(), MARGIN.to_string());
            }
        }
        let mut item = copy(item, attrs, item.children.clone());
        if let Some(image) = image.filter(|_| item.class(cls::SPLIT_DROP_IMAGE)) {
            images::leave(&mut item, image.clone())
        }
        put.push(item);
    });
    Some(Patch { put, drop: vec![] })
}

impl Tree {
    /// Keeps the carried page under the pointer, at `point` in this overlay. Whether it moved.
    pub(super) fn follow_pointer(&mut self, point: [f32; 2]) -> bool {
        let card = self
            .nodes
            .values_mut()
            .find(|item| item.class(cls::SPLIT_DROP_CARD));
        let Some(card) = card.filter(|card| !card.attrs.contains_key("hidden")) else {
            return false;
        };
        let Some(held) = hold(card) else { return false };
        let [left, top] = place(held, point).map(|n| n.to_string());
        if card.attrs.get("left") == Some(&left) && card.attrs.get("top") == Some(&top) {
            return false;
        }
        card.attrs.insert("left".into(), left);
        card.attrs.insert("top".into(), top);
        self.revision += 1;
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    fn overlay(card: Value) -> Tree {
        let mut tree = Tree::default();
        let patch = json!({"put":[
            {"id":0,"tag":"root","attrs":{},"children":[9]},
            {"id":9,"tag":"div","attrs":{"class":"overlay","ink-text":"#ffffff"},"children":[1,4]},
            {"id":1,"tag":"div","attrs":card,"children":[2,3]},
            {"id":2,"tag":"text","text":"Notes","attrs":{},"children":[]},
            {"id":3,"tag":"img","attrs":{"class":"split-drop-image"},"children":[]},
            {"id":4,"tag":"div","attrs":{"class":"split-drop-surface"},"children":[]}
        ],"drop":[]});
        tree.apply(serde_json::from_value(patch).unwrap());
        tree
    }

    fn carried() -> Tree {
        overlay(json!({
            "class":"split-drop-card","left":"0","top":"0","width":"440","height":"320",
            "hold":"200 100 732 530"
        }))
    }

    #[test]
    fn a_carried_page_follows_the_pointer_and_stays_on_the_page() {
        let mut tree = carried();
        let place = |tree: &Tree| ["left", "top"].map(|side| tree.nodes[&1].attrs[side].clone());
        assert!(tree.follow_pointer([500., 400.]));
        assert_eq!(place(&tree), ["300", "300"]);
        assert!(!tree.follow_pointer([500., 400.]), "it is there already");
        assert!(tree.follow_pointer([5000., 0.]));
        assert_eq!(place(&tree), ["732", "0"]);
        assert_eq!(
            Card::of(&tree).unwrap().window([500., 400.]),
            [286., 286., 468., 348.]
        );
    }

    #[test]
    fn a_page_let_into_a_pane_or_off_the_page_is_not_the_pointers() {
        for card in [
            json!({"class":"split-drop-card","left":"590","width":"9","height":"9","settle":"1"}),
            json!({"class":"split-drop-card","hidden":"1","width":"9","height":"9","hold":"2 1 7 5"}),
        ] {
            let mut tree = overlay(card);
            assert!(!tree.follow_pointer([10., 10.]));
            assert_eq!(Card::of(&tree), None);
        }
    }

    #[test]
    fn moving_the_card_draws_nothing_new_and_its_picture_does() {
        let mut tree = carried();
        let before = Card::of(&tree).unwrap();
        tree.follow_pointer([500., 400.]);
        assert_eq!(Card::of(&tree), Some(before));
        tree.nodes
            .get_mut(&3)
            .unwrap()
            .attrs
            .insert("imageData".into(), "data:image/png;base64,AA==".into());
        assert_ne!(Card::of(&tree).unwrap().looks, before.looks);
    }

    #[test]
    fn the_cards_window_holds_the_card_alone() {
        let picture = picture(&carried(), None).unwrap();
        let ids: Vec<Id> = picture.put.iter().map(|item| item.id).collect();
        assert_eq!(ids, [0, 9, 1, 2, 3]);
        assert_eq!(picture.put[1].children, [1]);
        assert_eq!(picture.put[1].attrs["ink-text"], "#ffffff");
        assert_eq!(picture.put[2].attrs["left"], "14");
        assert!(!picture.put[2].attrs.contains_key("hold"));
    }
}
