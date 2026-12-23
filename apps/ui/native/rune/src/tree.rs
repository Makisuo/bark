use crate::contract::cls;
use crate::{
    Glyph, HashMap, Id, Item, Patch, Rect, backdrop, drag, fields, images, intro, motion, pseudo,
    reveal,
};
use rune::color::hex;
use rune::{El, ImageCache, Live, Pixels, TextEdit};
use std::cell::RefCell;

#[derive(Default)]
pub(crate) struct Tree {
    pub(crate) surface: i32,
    /// Windows' caption buttons, on an overlay over the main window's (`captions.rs`).
    #[cfg(target_os = "windows")]
    pub(crate) captions: Option<crate::captions::Captions>,
    /// The press on its title strip moved the window, so its release is no click.
    #[cfg(target_os = "windows")]
    pub(crate) window_moved: bool,
    // Opted in by AppKit only on a host able to put a material behind this frame.
    pub(crate) glass_enabled: bool,
    #[cfg(target_os = "macos")]
    pub(crate) glass: RefCell<Vec<crate::surface::Glass>>,
    /// AppKit, or the web page, plays the agents' orbs on this document (`orb.rs`).
    pub(crate) plays_orbs: bool,
    #[cfg(any(target_os = "macos", target_arch = "wasm32"))]
    pub(crate) orbs: RefCell<Vec<crate::orb::Orb>>,
    pub(crate) intro: Option<intro::Scene>,
    pub(crate) probe: Option<(String, bool)>,
    pub(crate) nodes: HashMap<Id, Item>,
    #[cfg(feature = "settings-player")]
    pub(crate) settings: RefCell<crate::settings_player::Player>,
    pub(crate) click: std::cell::Cell<Option<Id>>,
    pub(crate) patch_ms: std::cell::Cell<f64>,
    pub(crate) images: Option<ImageCache>,
    pub(crate) pictures: HashMap<Id, rune::Image>,
    pub(crate) sources: images::Sources,
    pub(crate) echoes: HashMap<Id, fields::Echoes>,
    // Each field's length when its last change settled: `maxlength` cuts only what is added.
    pub(crate) lengths: HashMap<Id, usize>,
    pub(crate) caret: std::cell::Cell<[f32; 4]>,
    pub(crate) caret_of: std::cell::Cell<Option<Id>>,
    pub(crate) scale: std::cell::Cell<f32>,
    pub(crate) glyphs: RefCell<HashMap<String, Vec<Glyph>>>,
    pub(crate) palette: HashMap<String, String>,
    pub(crate) palette_colors: HashMap<String, rune::Color>,
    pub(crate) ink_version: usize,
    pub(crate) grain: Option<Pixels>,
    pub(crate) pad: Option<(bool, Pixels)>,
    pub(crate) address_hover: bool,
    pub(crate) sidebar_left: Option<f32>,
    /// The floating sidebar's left edge as the shell last slid it, or `None` before it first did: then it
    /// rests where its `floating` margin puts it.
    pub(crate) floating_left: Option<f32>,
    pub(crate) pointer: [f32; 2],
    pub(crate) pointed_row: Option<Id>,
    pub(crate) dial: Option<(f32, Option<f32>)>,
    pub(crate) edits: HashMap<Id, TextEdit>,
    pub(crate) scratch: TextEdit,
    pub(crate) roved: Vec<Id>,
    pub(crate) closed: Vec<Id>,
    pub(crate) turn: fields::Turn,
    // What a test reads back: the events a tree reported, in order.
    #[cfg(test)]
    pub(crate) sent: RefCell<Vec<String>>,
    #[cfg(test)]
    pub(crate) values: RefCell<Vec<String>>,
    pub(crate) removal: Option<(&'static str, usize)>,
    pub(crate) focused: std::cell::Cell<Option<Id>>,
    // A surface's keys pressed after the document moved focus (`focus`, `select`, `blur`) and
    // before a frame applied the move: they go where focus went, as a DOM's `focus()` is at once.
    pub(crate) refocusing: bool,
    pub(crate) held: Vec<(String, u32)>,
    pub(crate) anchors: HashMap<Id, Rect>,
    // The open row (`follow`), and whether the sidebar's list has yet to bring it into view
    // (`reveal.rs`). Where that row and its list were laid out, and how far the list is scrolled.
    pub(crate) follow: Option<Id>,
    // The last row of a tab opened behind the page, and the row the list is to bring into view.
    pub(crate) behind: Option<Id>,
    pub(crate) follow_target: Option<Id>,
    pub(crate) follow_due: bool,
    // Frames to wait from the patch: one lays it out, and the next hears where layout put a
    // row that moved before its `poll` may act on it.
    pub(crate) follow_wait: u8,
    // With how far the list was scrolled as layout put it there, which a glide moves on from.
    pub(crate) follow_row: Option<(Id, [f32; 4], f32)>,
    pub(crate) follow_scroll: std::rc::Rc<std::cell::Cell<rune::ScrollPos>>,
    // The tab the open row is the row of (`follow`'s value): the same tab moving to another row,
    // as a folder opens or shuts, is not a new open row.
    pub(crate) follow_tab: Option<String>,
    // Whether the sidebar is hidden, and whether a row it was to bring into view came while it was:
    // shown again, it brings that one in, and moves for nothing else.
    pub(crate) sidebar_hidden: bool,
    // Whether this frame starts a profile's slide, which moves the strip of panes alone.
    pub(crate) sliding: bool,
    pub(crate) missed: bool,
    // When the person last scrolled the list with the wheel or trackpad, on the window's clock
    // (`Tx::clock`): a row opened as they do, or just after, waits for them to stop.
    pub(crate) wheeled: Option<f64>,
    pub(crate) dragging: bool,
    // Where the pointer carrying a tab is, which its card follows (`drag.rs`), and where in the part it
    // was pressed on the pointer took it up.
    pub(crate) carry: drag::Carry,
    // A drag of the sidebar's edge is held: the edge stays drawn while a drag under 82 hides the
    // sidebar, so the same drag can bring it back.
    pub(crate) resizing: bool,
    pub(crate) suppress_click: Option<Id>,
    // The button the pointer went down on, while it is held: a press it runs is the pointer's.
    pub(crate) down_on: Option<Id>,
    // A tab or favorite pressed with ⌘ or ⇧ held, and those keys: chosen as the button comes up,
    // not down, so the press can pick rows rather than switch to one.
    pub(crate) held_press: Option<(Id, rune::Mods)>,
    // The field that had the keyboard when the pointer last moved over a `holdFocus` part.
    pub(crate) kept: Option<Id>,
    // Drop targets in drawing order, with their live bounds and the window inset they accept.
    pub(crate) targets: RefCell<Vec<(Id, Rect, f32)>>,
    #[cfg(any(target_os = "linux", test))]
    pub(crate) backdrops: RefCell<Vec<(Id, Rect)>>,
    pub(crate) revision: usize,
    pub(crate) replay: std::collections::VecDeque<(f64, Patch)>,
    // A tab's parts (`matched`) a patch just brought, which may fly in: what they draw outside their
    // box, as the open Favorite's ring, waits for them to land (`pseudo.rs`). Cleared once drawn.
    pub(crate) arrivals: RefCell<Vec<Id>>,
    // A fixture's drag pointer on its clock (`carry` after `at`): where it is and where it was taken
    // up. `None` lets the drag go.
    pub(crate) carries: std::collections::VecDeque<(f64, Option<[f32; 4]>)>,
    pub(crate) moving: Option<motion::Pace>,
    pub(crate) turning: Vec<Id>,
    // How many of `turning` have been drawn turned back, and go round on the next frame.
    pub(crate) turned: usize,
    // The `hot` row the pointer is on.
    pub(crate) hot: Option<Id>,
    // The `leans` part the pointer is on, whose `hoverTurn` glyph is turned.
    pub(crate) leaning: Option<Id>,
    // `bob` parts drawn anew, which play once from the next frame.
    pub(crate) bobs: Vec<Id>,
    // `bob` parts playing their once, and when it is over.
    pub(crate) bobbing: HashMap<Id, f64>,
    // `metal` rings that turn, and when each began: `None` until the next frame starts it. One that
    // has turned its rounds leaves, and is drawn at rest (`metal.rs`).
    pub(crate) rings: HashMap<Id, Option<f64>>,
    // The theme's texture flows (`texture.rs`), and since when: `None` within until the next frame
    // starts it. At rest it is `None`.
    pub(crate) flow: Option<Option<f64>>,
    // Where the keyboard is, and the row or hidden part drawn open for it.
    pub(crate) keyed: pseudo::Keyed,
    // What a part draws over the whole window while it is open: a select's menu.
    pub(crate) floats: RefCell<Vec<El>>,
}

/// How long after the person last scrolled the sidebar's list it may move on its own again, in seconds.
pub(crate) const WHEEL_QUIET: f64 = 0.6;

impl Tree {
    /// A snapshot is the whole tree: what it leaves out is gone, as the patches that were lost
    /// would have said.
    pub(crate) fn snapshot(&mut self, mut patch: Patch) {
        let kept: std::collections::HashSet<Id> = patch.put.iter().map(|item| item.id).collect();
        patch
            .drop
            .extend(self.nodes.keys().filter(|id| !kept.contains(id)));
        self.receive(patch)
    }

    pub(crate) fn receive(&mut self, patch: Patch) {
        self.apply_patch(patch, true);
    }

    #[cfg(any(feature = "offscreen", test))]
    pub(crate) fn apply(&mut self, patch: Patch) {
        self.apply_patch(patch, false);
    }

    fn apply_patch(&mut self, patch: Patch, animate: bool) {
        // Compare the same attributes we store. A fallback motion removed by
        // a player must not start a second animation in Rune's transaction.
        #[cfg(feature = "settings-player")]
        let patch = self.settings.get_mut().bind(patch);
        if animate {
            self.prepare_motion(&patch);
        }
        self.revision += 1;
        for id in patch.drop {
            if self.intro.as_ref().is_some_and(|s| s.id == id) {
                self.intro = None;
            }
            if self.pointed_row == Some(id) {
                self.pointed_row = None;
            }
            self.nodes.remove(&id);
            self.pictures.remove(&id);
            self.sources.remove(&id);
            self.edits.remove(&id);
            self.echoes.remove(&id);
            self.lengths.remove(&id);
            self.anchors.remove(&id);
            self.rings.remove(&id);
            // A dropped row is no longer the open one: if it comes back, it is a new one to show.
            if self.follow == Some(id) {
                self.follow = None;
            }
            if self.behind == Some(id) {
                self.behind = None;
            }
            if self.follow_target == Some(id) {
                self.follow_due = false;
            }
        }
        let mut opened: Option<(Id, String)> = None;
        let mut behind_opened: Option<Id> = None;
        let mut sidebar_change: Option<bool> = None;
        // Whether the open row was on its way into view as the patch came: its tab moving to another
        // row in it (the old row let go first, or the new one taken first) keeps it coming.
        let coming =
            self.follow_due && self.follow_target.is_some() && self.follow_target == self.follow;
        for mut item in patch.put {
            if item.class(cls::INTRO) && item.attrs.contains_key("hidden") {
                self.intro = None;
            } else if item.class(cls::INTRO)
                && self.intro.as_ref().is_none_or(|s| s.id != item.id)
            {
                self.intro = Some(intro::Scene::new(&item, self.images.as_ref()))
            }
            if let Some(scene) = &mut self.intro {
                scene.observe(&item, self.images.as_ref())
            }
            if item.class(cls::APP)
                || item.class(cls::OVERLAY)
                || item.class(cls::LITTLE_ARC)
                || item.class(cls::MOD_WINDOW)
            {
                // Grain changes the window texture only. Tabs depend on the
                // colour roles, including those used for hover and selection.
                if item.attrs.len() != self.palette.len()
                    || item
                        .attrs
                        .iter()
                        .any(|(k, v)| k != "grain" && self.palette.get(k) != Some(v))
                {
                    self.ink_version = self.revision;
                }
                // Another theme comes on flowing. One that flows already, under a drag on the colour
                // pad, flows on to its rest.
                let looks = ["texture", "fill", "middle", "end"];
                if item.attrs.contains_key("texture")
                    && self.flow.is_none()
                    && looks.iter().any(|key| self.palette.get(*key) != item.attrs.get(*key))
                {
                    self.flow = Some(None);
                }
                self.palette.clone_from(&item.attrs);
                self.palette_colors.clear();
                for (name, value) in &self.palette {
                    if let Some(color) = hex(value) {
                        self.palette_colors.insert(name.clone(), color);
                    }
                }
            }
            if item.class(cls::TE_PAD) {
                let dark = item.class(cls::DARK);
                if self.pad.as_ref().is_none_or(|(was, _)| *was != dark) {
                    self.pad = Some((dark, backdrop::color_pad(dark)))
                }
            }
            if matches!(item.tag.as_str(), "input" | "textarea")
                && !item.attrs.contains_key("range")
                && !item.attrs.contains_key("toggle")
            {
                let edit = self.edits.entry(item.id).or_insert_with(|| {
                    let text = item.attrs.get("value").cloned().unwrap_or_default();
                    self.lengths.insert(item.id, fields::units(&text));
                    let mut edit = TextEdit::new(text);
                    edit.anchor = 0;
                    edit
                });
                let value = item.attrs.get("value");
                let unchanged =
                    self.nodes.get(&item.id).and_then(|n| n.attrs.get("value")) == value;
                if unchanged
                    && let Some(value) = value
                    && edit.text == *value
                    && let Some(queue) = self.echoes.get_mut(&item.id)
                {
                    queue.settle(value)
                } else if !unchanged
                    && let Some(value) = value
                    && !self
                        .echoes
                        .get_mut(&item.id)
                        .is_some_and(|queue| queue.accept(value))
                    && edit.text != *value
                    && !edit.is_composing()
                {
                    edit.replace_text(value);
                    self.lengths.insert(item.id, fields::units(&edit.text));
                }
                // The host has no direct line to this window's focus, so a request to
                // focus or select a field arrives as a counter that changes on each ask.
                let previous = self.nodes.get(&item.id);
                let asked = |name: &str| {
                    item.attrs
                        .get(name)
                        .is_some_and(|ask| previous.and_then(|n| n.attrs.get(name)) != Some(ask))
                };
                if asked("takeFocus") {
                    edit.focused = true;
                }
                if asked("takeSelection") {
                    edit.set_selection(0, edit.text.len());
                }
            }
            if item.attrs.contains_key("anchor")
                || item.attrs.contains_key("follow")
                || item.attrs.contains_key("followList")
                || item.attrs.contains_key("followBehind")
                || item.attrs.contains_key("range")
                || item.class(cls::TE_PAD)
                || item.class(cls::NEW_BUTTON)
                || item.class(cls::BUCKET)
                || item.class(cls::ADDRESS_BUTTON)
                || item.class(cls::APP_MENU)
                || item.class(cls::PROFILE_HEADER)
                || item.class(cls::SPLIT_PANES)
            {
                self.anchors
                    .entry(item.id)
                    .or_insert_with(|| Live::new([0.; 4]));
            }
            if item.tag == "img" {
                let was = self.nodes.get(&item.id);
                let kept = |key: &str| was.is_some_and(|n| n.attrs.get(key) == item.attrs.get(key));
                let (same, tone) = (kept("src"), kept("invert") && kept("saturate"));
                if !self.pictures.contains_key(&item.id) || !same || !tone {
                    images::update(
                        &mut item,
                        self.images.as_ref(),
                        &mut self.pictures,
                        &mut self.sources,
                        same,
                    );
                }
                images::forget(&mut item);
            }
            if !item.attrs.contains_key("metal") {
                self.rings.remove(&item.id);
            } else if self
                .nodes
                .get(&item.id)
                .is_none_or(|was| !was.attrs.contains_key("metal"))
            {
                self.rings.insert(item.id, None);
            }
            if item.attrs.get("tabindex").is_some_and(|order| order == "0")
                && self
                    .nodes
                    .get(&item.id)
                    .and_then(|was| was.attrs.get("tabindex"))
                    .is_some_and(|order| order.starts_with('-'))
            {
                self.roved.push(item.id);
            }
            if item.attrs.contains_key("option")
                && item.attrs.contains_key("hidden")
                && self
                    .nodes
                    .get(&item.id)
                    .is_some_and(|was| !was.attrs.contains_key("hidden"))
            {
                self.closed.push(item.id);
            }
            // A row that stops being the open one (a Favorite was opened, or ⌘T's bar) is one to
            // show again when it is next.
            let stops = |key: &str, mark: Option<Id>| {
                mark == Some(item.id) && !item.attrs.contains_key(key)
            };
            let (unfollowed, unbehind) = (
                stops("follow", self.follow),
                stops("followBehind", self.behind),
            );
            if unfollowed {
                self.follow = None;
            }
            if unbehind {
                self.behind = None;
            }
            // Nor is it to be brought into view any more, if it was on its way.
            if (unfollowed || unbehind) && self.follow_target == Some(item.id) {
                self.follow_due = false;
            }
            if item.class(cls::SIDEBAR)
                && item.attrs.contains_key("hidden") != self.sidebar_hidden
            {
                sidebar_change = Some(item.attrs.contains_key("hidden"));
            }
            // Another row became the open one: the list brings it into view once it is laid out.
            // A tab opened behind the page does too, unless the open row changed with it.
            if let Some(tab) = item.attrs.get("follow")
                && self.follow != Some(item.id)
            {
                self.follow = Some(item.id);
                opened = Some((item.id, tab.clone()));
            } else if item.attrs.contains_key("followBehind") && self.behind != Some(item.id) {
                self.behind = Some(item.id);
                behind_opened = Some(item.id);
            }
            item.version = self.revision;
            if item.parsed.is_none() {
                item.prepare();
            }
            self.nodes.insert(item.id, item);
        }
        if let Some(hidden) = sidebar_change {
            self.sidebar_hidden = hidden;
        }
        match opened {
            // The open tab's row is another node now (its folder opened or shut): where the list was
            // to bring it in, it brings in that node; otherwise it stays.
            Some((row, tab)) if self.follow_tab.as_ref() == Some(&tab) => {
                if self.follow_due || coming {
                    self.follow_target = Some(row);
                    self.follow_due = true;
                }
                self.follow_tab = Some(tab);
            }
            Some((row, tab)) => {
                self.aim_follow(row);
                self.follow_tab = Some(tab);
            }
            None => {
                if self.follow.is_none() {
                    self.follow_tab = None;
                }
                if let Some(row) = behind_opened {
                    self.aim_follow(row);
                }
            }
        }
        // Shown again after a row opened while it was away, it brings that row in; else it stays.
        if sidebar_change == Some(false)
            && std::mem::take(&mut self.missed)
            && let Some(open) = self
                .follow_target
                .filter(|row| [self.follow, self.behind].contains(&Some(*row)))
                .or(self.follow)
        {
            self.aim_follow(open);
        }
    }

    /// Makes `row` the one the list brings into view. What was known of where it is goes: a virtual
    /// row scrolled off since keeps the place it was last drawn, and the frame that draws it now, if
    /// any, says again.
    pub(crate) fn aim_follow(&mut self, row: Id) {
        self.missed |= self.sidebar_hidden;
        self.follow_target = Some(row);
        self.follow_due = !self.dragging;
        self.follow_wait = 2;
        self.follow_row = None;
        if let Some(rect) = self.anchors.get(&row) {
            rect.set([0.; 4]);
        }
    }

    /// Whether `part` is `id` or holds it.
    pub(crate) fn holds(&self, part: Id, id: Id) -> bool {
        part == id
            || self
                .nodes
                .get(&part)
                .is_some_and(|n| n.children.iter().any(|c| self.holds(*c, id)))
    }

    // A roving group keeps its one Tab stop on the selected part. When the keyboard is
    // in the group it goes with the stop, as the web's FollowSelection moves it.
    // A closing select hides all but its choice: the keyboard goes to what is left.
    pub(crate) fn follow_focus(&mut self, tx: &mut rune::Tx) {
        let roved = std::mem::take(&mut self.roved);
        let closed = std::mem::take(&mut self.closed);
        let focused = tx.focused().and_then(|key| key.parse::<Id>().ok());
        let groups = self.nodes.values().map(|node| node.children.as_slice());
        let next = focused.and_then(|at| {
            fields::follows(&roved, at, groups).or_else(|| {
                closed
                    .contains(&at)
                    .then(|| self.options(at).first().copied())?
            })
        });
        if let Some(next) = next {
            tx.focus(next.to_string(), tx.focus_visible());
        }
        // The next frame's `poll` brings a new open row into view from this patch's layout.
        if self.follow_due {
            tx.wake_after(std::time::Duration::ZERO)
        }
    }

    /// Scrolls the sidebar's list just far enough to show the whole open row, on Arc's 0.22 s
    /// curve, from the frame after the patch that opened it: that patch's frame lays it out, and
    /// lands at once. A row that has no layout then, a virtual row far off, jumps into view.
    pub(crate) fn reveal_open_row(&mut self, tx: &mut rune::Tx) -> bool {
        let Some(row) = self.follow_target.filter(|_| self.follow_due) else {
            return false;
        };
        if self.follow_wait > 0 {
            self.follow_wait -= 1;
            tx.wake_after(std::time::Duration::ZERO);
            return false;
        }
        // Not while the person drags in the sidebar.
        if self.dragging {
            self.follow_due = false;
            return false;
        }
        // Nor while they scroll the list, or just after: it comes in once they have stopped, as a
        // row opened by ⌘1–9 right after a scroll should.
        if let Some(quiet) = self.wheeled.map(|at| at + WHEEL_QUIET)
            && tx.clock() < quiet
        {
            tx.wake_at(quiet);
            return false;
        }
        // Where layout put it when it moved, else where it was drawn: a row that only became the
        // open one reports no new layout.
        let drawn = |id: Id| self.anchors.get(&id).map(Live::get).filter(|r| r[3] > 0.);
        let at = self.follow_scroll.get();
        let laid = self
            .follow_row
            .filter(|(id, _, _)| *id == row)
            .map(|(_, r, scrolled)| (r, scrolled))
            .or_else(|| drawn(row).map(|r| (r, at.offset[1])));
        let list = self
            .nodes
            .values()
            .find(|n| {
                n.attrs.contains_key("followList") && n.children.iter().any(|c| self.holds(*c, row))
            })
            .map(|n| n.id);
        let (Some(([_, y, _, h], scrolled)), Some((list, [_, top, _, height]))) =
            (laid, list.and_then(|list| Some((list, drawn(list)?))))
        else {
            self.follow_due = false;
            tx.scroll_into_view(row.to_string());
            return true;
        };
        self.follow_due = false;
        let shown = if at.viewport[1] > 0. {
            at.viewport[1]
        } else {
            height
        };
        let start = y - top + scrolled;
        let Some(to) = reveal::origin(start, start + h, at.offset[1], shown, at.max[1]) else {
            return false;
        };
        tx.animated();
        tx.scroll_to_with(list.to_string(), 0., to, reveal::FOLLOW);
        true
    }

    // The options a select shows beside `id`: all of them when open, its choice when closed.
    pub(crate) fn options(&self, id: Id) -> Vec<Id> {
        let shown = |option: &&Id| {
            self.nodes.get(option).is_some_and(|node| {
                node.attrs.contains_key("option") && !node.attrs.contains_key("hidden")
            })
        };
        self.nodes
            .values()
            .find(|node| node.children.contains(&id))
            .map(|select| select.children.iter().filter(shown).copied().collect())
            .unwrap_or_default()
    }

    // Effect can patch a title, favicon or close button without patching
    // its row. Inspect only mounted descendants, never the entire tab list.
    pub(crate) fn row_version(&self, id: Id) -> usize {
        let Some(item) = self.nodes.get(&id) else {
            return 0;
        };
        item.children.iter().fold(item.version, |latest, &child| {
            latest.max(self.row_version(child))
        })
    }
}
