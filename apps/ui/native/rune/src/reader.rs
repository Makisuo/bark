//! A surface's parts for assistive technology. Rune gives its own window an adapter (`rune_a11y`),
//! which answers the accessibility methods of its view. A surface is a view of Bark's
//! with a runtime and no Rune window, so Rune gives it none and VoiceOver saw nothing in it: no
//! palette, no Settings, no menu. Here a surface gets the same adapter, fed the tree its runtime
//! builds from the same parts (`a11y.rs`), and `SurfaceView` answers AppKit from it
//! (`Reader.swift`).
use super::Tree;
use rune::rune_a11y::macos::{Adapter, NSPoint, QueuedEvents};
use rune::rune_a11y::{ActionHandler, ActionRequest, ActivationHandler, TreeUpdate};
use rune::{AccessibilityLink, Runtime};
use std::cell::RefCell;
use std::collections::HashMap;
use std::ffi::c_void;
use std::ptr::null_mut;
use std::rc::Rc;

/// What `SurfaceView` asks of its reader: `ATTACH` with the view, or one of AppKit's questions,
/// answered with an autoreleased object or nothing.
pub type Read = unsafe extern "C" fn(i32, i32, *mut c_void, f64, f64) -> *mut c_void;
const ATTACH: i32 = 0;
const CHILDREN: i32 = 1;
const FOCUSED: i32 = 2;
const HIT: i32 = 3;

type Asked = Rc<RefCell<Vec<ActionRequest>>>;

struct Reader {
    adapter: Adapter,
    link: AccessibilityLink,
    /// Whether a client has asked anything yet.
    heard: bool,
    /// What a reader asked of a part since the last frame.
    asked: Asked,
    /// Notifications of the last update, posted once nothing of the surface is borrowed.
    raise: Vec<QueuedEvents>,
}

thread_local! {
    static READERS: RefCell<HashMap<i32, Reader>> = RefCell::default();
}

/// AppKit calls an element's action on the main thread at any time. It waits for the surface's
/// next frame, as a press does.
struct Requests(i32, Asked);
impl ActionHandler for Requests {
    fn do_action(&mut self, request: ActionRequest) {
        self.1.borrow_mut().push(request);
        super::surface::wake(self.0);
    }
}

/// The first question a client asks is answered with the whole tree at once: the runtime is
/// on this thread, so nothing has to stand in for it. Without a runtime to ask (it is in the
/// middle of a frame) or before its first layout, the next frame sends the tree.
struct Asking<'a> {
    link: &'a mut AccessibilityLink,
    rt: Option<&'a mut Runtime<Tree>>,
}
impl ActivationHandler for Asking<'_> {
    fn request_initial_tree(&mut self) -> Option<TreeUpdate> {
        self.link.activate();
        self.link.service(self.rt.as_deref_mut()?, "")
    }
}

/// # Safety
/// On the main thread, and for `ATTACH` with `view` a live `NSView` that closes its reader
/// (`close`) before it goes.
pub unsafe extern "C" fn read(id: i32, ask: i32, view: *mut c_void, x: f64, y: f64) -> *mut c_void {
    READERS.with(|readers| {
        // AppKit asking while an answer is being made gets nothing, not a second borrow.
        let Ok(mut readers) = readers.try_borrow_mut() else {
            return null_mut();
        };
        if ask == ATTACH {
            let asked = Asked::default();
            // SAFETY: the caller's `view`, which the adapter only holds weakly.
            let adapter = unsafe { Adapter::new(view, false, Requests(id, Rc::clone(&asked))) };
            let link = AccessibilityLink::new();
            let reader = Reader { adapter, link, heard: false, asked, raise: Vec::new() };
            readers.insert(id, reader);
            return null_mut();
        }
        let Some(reader) = readers.get_mut(&id) else {
            return null_mut();
        };
        let Reader { adapter, link, heard, .. } = reader;
        *heard = true;
        super::surface::with_runtime(id, |rt| {
            let mut asking = Asking { link, rt };
            match ask {
                CHILDREN => adapter.view_children(&mut asking).cast(),
                FOCUSED => adapter.focus(&mut asking).cast(),
                HIT => adapter.hit_test(NSPoint::new(x, y), &mut asking).cast(),
                _ => null_mut(),
            }
        })
    })
}

/// Runs `requests` through the handlers a press or a key reaches, in the frame that follows.
/// The tree names a part by its node and Rune takes an action by the part's key.
fn run(rt: &mut Runtime<Tree>, requests: Vec<ActionRequest>) {
    if requests.is_empty() {
        return;
    }
    let tree = rt.accessibility_tree();
    for request in requests {
        let key = tree
            .nodes
            .iter()
            .find(|(node, _)| *node == request.target_node)
            .and_then(|(_, node)| node.author_id());
        if let Some(key) = key {
            rt.accessibility_action(key, request.action, request.data);
        }
    }
}

/// Before a frame: what a reader asked since the last one.
pub(super) fn act(id: i32, rt: &mut Runtime<Tree>) {
    let asked = READERS.with_borrow(|readers| readers.get(&id).map(|reader| reader.asked.take()));
    run(rt, asked.unwrap_or_default())
}

/// Whether a client reads the surface.
pub(super) fn listening(id: i32) -> bool {
    READERS.with_borrow(|readers| readers.get(&id).is_some_and(|reader| reader.heard))
}

/// After a frame: what it changed, for the clients that listen.
pub(super) fn sync(id: i32, rt: &mut Runtime<Tree>) {
    READERS.with_borrow_mut(|readers| {
        let Some(reader) = readers.get_mut(&id) else {
            return;
        };
        if let Some(update) = reader.link.service(rt, "")
            && let Some(events) = reader.adapter.update_if_active(|| update)
        {
            reader.raise.push(events)
        }
    })
}

/// Whether the surface's view has the keyboard. A tree says which part is focused only then.
pub(super) fn focus(id: i32, focused: bool) {
    READERS.with_borrow_mut(|readers| {
        let Some(reader) = readers.get_mut(&id) else {
            return;
        };
        if let Some(events) = reader.adapter.update_view_focus_state(focused) {
            reader.raise.push(events)
        }
    })
}

/// Posts what the last update gave rise to. AppKit may ask the view anything while they are
/// posted, so the caller holds neither the surfaces nor the readers.
pub(super) fn raise(id: i32) {
    let events = READERS.with_borrow_mut(|readers| {
        readers
            .get_mut(&id)
            .map(|reader| std::mem::take(&mut reader.raise))
    });
    for events in events.into_iter().flatten() {
        events.raise()
    }
}

pub(super) fn close(id: i32) {
    READERS.with_borrow_mut(|readers| readers.remove(&id));
}

#[cfg(test)]
mod tests {
    use super::super::{Patch, view};
    use super::*;
    use rune::Env;
    use rune::rune_a11y::{Action, ActionData, NodeId, Role, TreeId};
    use serde_json::json;

    fn palette() -> Runtime<Tree> {
        let mut tree = Tree::default();
        tree.apply(Patch {
            put: serde_json::from_value(json!([
                {"id":0,"tag":"root","attrs":{},"children":[1]},
                {"id":1,"tag":"div","children":[2,3],"attrs":{"role":"dialog","label":"Command Bar",
                    "events":"click","width":"300","height":"200"}},
                {"id":2,"tag":"input","children":[],"attrs":{"role":"combobox",
                    "label":"Search or enter URL","value":"","width":"200","height":"24"}},
                {"id":3,"tag":"div","children":[4],"attrs":{"role":"listbox","label":"Results",
                    "width":"200","height":"60"}},
                {"id":4,"tag":"div","children":[],"attrs":{"role":"option","label":"Reload",
                    "events":"click","width":"200","height":"24"}},
            ]))
            .unwrap(),
            drop: vec![],
        });
        let mut rt = Runtime::new(tree, view, (320., 240.), Env::new(false, 2.));
        rt.frame(1. / 60.);
        // The palette asks for the keyboard in its field as it opens.
        rt.update(|tree, tx| tree.control(tx, "focus", "2"));
        for _ in 0..3 {
            rt.frame(1. / 60.);
        }
        rt
    }

    fn node(update: &TreeUpdate, key: &str) -> NodeId {
        let keyed = |(_, node): &&(NodeId, rune::rune_a11y::Node)| node.author_id() == Some(key);
        update.nodes.iter().find(keyed).expect("a node of that key").0
    }

    fn request(target_node: NodeId, action: Action, data: Option<ActionData>) -> ActionRequest {
        ActionRequest { action, target_tree: TreeId::ROOT, target_node, data }
    }

    #[test]
    fn a_client_that_asks_gets_the_whole_tree_at_once_and_then_only_what_changes() {
        let mut rt = palette();
        let mut link = AccessibilityLink::new();
        // Nobody has asked: nothing is built, and nothing is sent.
        assert!(link.service(&mut rt, "").is_none());
        let first = Asking { link: &mut link, rt: Some(&mut rt) }
            .request_initial_tree()
            .expect("the whole tree");
        assert!(first.tree.is_some());
        let role = |key: &str| {
            let id = node(&first, key);
            first.nodes.iter().find(|(node, _)| *node == id).unwrap().1.role()
        };
        assert_eq!(role("1"), Role::Dialog);
        assert_eq!(role("3"), Role::ListBox);
        assert_eq!(role("4"), Role::ListBoxOption);
        // The palette's field has the keyboard as it opens, which is where a reader starts.
        assert_eq!(first.focus, node(&first, "2"));
        rt.frame(1. / 60.);
        assert!(link.service(&mut rt, "").is_none(), "an unchanged tree is not sent again");
        rt.update(|tree, _| {
            tree.apply(Patch {
                put: serde_json::from_value(json!([
                    {"id":4,"tag":"div","children":[],"attrs":{"role":"option","label":"Reload Tab",
                        "events":"click","width":"200","height":"24"}},
                ]))
                .unwrap(),
                drop: vec![],
            })
        });
        rt.frame(1. / 60.);
        let next = link.service(&mut rt, "").expect("what changed");
        assert!(next.tree.is_none() && next.nodes.len() < first.nodes.len());
        let renamed = node(&next, "4");
        let label = |(id, node): &(NodeId, rune::rune_a11y::Node)| {
            (*id == renamed).then(|| node.label().map(str::to_owned))?
        };
        assert_eq!(next.nodes.iter().find_map(label).as_deref(), Some("Reload Tab"));
    }

    #[test]
    fn without_a_runtime_to_ask_the_next_frame_sends_the_whole_tree() {
        let mut rt = palette();
        let mut link = AccessibilityLink::new();
        assert!(Asking { link: &mut link, rt: None }.request_initial_tree().is_none());
        assert!(link.service(&mut rt, "").is_some_and(|update| update.tree.is_some()));
    }

    #[test]
    fn what_a_reader_asks_of_a_node_runs_as_a_press_and_as_typing() {
        let mut rt = palette();
        let tree = rt.accessibility_tree();
        run(
            &mut rt,
            vec![
                request(node(&tree, "4"), Action::Click, None),
                request(
                    node(&tree, "2"),
                    Action::SetValue,
                    Some(ActionData::Value("bark.sh".into())),
                ),
                // A node that has gone since the reader saw it is no part to act on.
                request(NodeId(u64::MAX), Action::Click, None),
            ],
        );
        rt.frame(1. / 60.);
        assert_eq!(*rt.state.sent.borrow(), ["click 4"]);
        assert_eq!(rt.state.edits[&2].text, "bark.sh");
    }
}
