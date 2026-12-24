//! One native stack for web content and Rune documents. Neither renderer knows the other.
use serde_json::Value;
use std::{cell::RefCell, collections::HashMap};
#[cfg(target_os = "linux")]
#[path = "x11.rs"]
mod native;
#[cfg(target_os = "windows")]
#[path = "win32.rs"]
mod native;
#[cfg(target_os = "linux")]
pub use native::{overlay, poll_presses, shape_overlay};
pub use native::{adopt, attach, container, hide, open_link};
#[cfg(target_os = "windows")]
pub use native::{popup, popup_close, popup_fullscreen, popup_title, room, shape_overlay};
/// The modifier keys held as a mouse button went down, named as the page's `MouseEvent` names them:
/// `meta` is the Windows key, or Super.
#[derive(Clone, Copy, Default, Debug, PartialEq)]
pub struct PressKeys {
    pub shift: bool,
    pub alt: bool,
    pub meta: bool,
    pub ctrl: bool,
}
/// What hears a person's press of a mouse button: the window it went down on and each that holds it,
/// innermost first, and the keys held.
pub type Press = Box<dyn Fn(&[usize], PressKeys)>;
/// Hears each press of the left or middle mouse button in the app's windows, as the system says it:
/// a person's, which no page's script can make. Call it once the main window is attached. False when the
/// system can't say them (an X server without XInput 2.1).
pub fn on_press(heard: impl Fn(&[usize], PressKeys) + 'static) -> bool {
    native::on_press(Box::new(heard))
}
#[derive(Default)]
struct Layout {
    pages: HashMap<i64, Placement>,
    windows: HashMap<i64, Frame>,
    focus: Option<i64>,
    /// What floats over the main window's stack, moving with the pointer (`float`).
    #[cfg(target_os = "windows")]
    floating: Option<i64>,
}
#[derive(Default)]
struct Frame {
    handle: Option<usize>,
    stack: Vec<i64>,
    scale: Option<f64>,
}
struct Placement {
    parent: usize,
    frame: usize,
    child: Option<usize>,
    rect: [f64; 4],
    visible: bool,
    pass: bool,
    #[cfg(target_os = "linux")]
    hole: Option<[f64; 4]>,
}
impl Layout {
    fn arrange(&mut self) {
        for (&id, page) in &self.pages {
            #[cfg(target_os = "windows")]
            if self.floating == Some(id) {
                continue;
            }
            if !self
                .windows
                .values()
                .any(|f| f.handle.is_some() && f.stack.contains(&id))
                || !page.visible
                || page.pass
            {
                native::hide(page.parent);
            }
        }
        for frame in self.windows.values() {
            let Some(handle) = frame.handle else { continue };
            for id in &frame.stack {
                let Some(page) = self.pages.get_mut(id).filter(|p| p.visible && !p.pass) else {
                    continue;
                };
                if page.frame != handle {
                    native::reparent(page.parent, handle);
                    page.frame = handle;
                }
                let pixels = |n: f64| (n * frame.scale.unwrap_or(1.)).round() as i32;
                let [x, y, w, h] = page.rect.map(pixels);
                if let Some(child) = page.child.filter(|_| w > 0 && h > 0) {
                    native::place(page.parent, child, x, y, w, h);
                    #[cfg(target_os = "linux")]
                    if let Some(hole) = page.hole {
                        native::input_hole(page.parent, Some(hole.map(pixels)));
                    }
                    if self.focus == Some(*id) {
                        self.focus = None;
                        native::focus(child)
                    }
                } else {
                    native::hide(page.parent)
                }
            }
        }
        #[cfg(target_os = "windows")]
        self.place_floating();
    }
    /// Puts what floats over everything else in the main window.
    #[cfg(target_os = "windows")]
    fn place_floating(&self) {
        let root = native::root();
        let Some(page) = self.floating.and_then(|id| self.pages.get(&id)) else {
            return;
        };
        let scale = self.windows.values().find(|f| f.handle == Some(root));
        let scale = scale.and_then(|frame| frame.scale).unwrap_or(1.);
        let [x, y, w, h] = page.rect.map(|n| (n * scale).round() as i32);
        if let Some(child) = page.child {
            native::place(page.parent, child, x, y, w, h)
        }
    }
}
/// Floats the document `id` over the main window's stack at `rect`, in its points, or takes it away. Only it
/// moves, so it can follow the pointer.
#[cfg(target_os = "windows")]
pub fn float(id: i64, rect: Option<[f64; 4]>) {
    LAYOUT.with_borrow_mut(|l| {
        let Some(page) = l.pages.get_mut(&id) else {
            return;
        };
        let Some(rect) = rect else {
            if l.floating.take().is_some() {
                native::hide(page.parent)
            }
            return;
        };
        page.rect = rect;
        l.floating = Some(id);
        l.place_floating()
    })
}
/// The pointer on one of the main window's caption buttons, and whether it is pressed.
#[cfg(target_os = "windows")]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CaptionButton {
    Minimize,
    Maximize,
    Close,
}
/// The room the main window's caption buttons take at its top right, in pixels, or none while it has none.
/// An overlay lies over them, and lets the pointer through there to what Windows presses.
#[cfg(target_os = "windows")]
pub fn caption(room: Option<(i32, i32)>) {
    native::caption(room)
}
/// Moves the main window with the pointer, from a press on the overlay `id` over its title bar's place: as the
/// title bar's own would, snapping and all. The overlay hears its press end.
#[cfg(target_os = "windows")]
pub fn move_window(id: i64) {
    let child = LAYOUT.with_borrow(|l| l.pages.get(&id).and_then(|page| page.child));
    native::move_window(child)
}
/// What a double click on the title bar does: maximizes the main window, or restores it.
#[cfg(target_os = "windows")]
pub fn double_click_title() {
    native::toggle_maximized()
}
/// Hears which caption button the pointer comes on to, or none, and whether it is pressed: the overlay over
/// them shows it. Call it once the main window is attached.
#[cfg(target_os = "windows")]
pub fn on_caption(heard: impl Fn(Option<(CaptionButton, bool)>) + 'static) {
    native::on_caption(Box::new(heard))
}
thread_local! { static LAYOUT: RefCell<Layout> = RefCell::default(); }
pub fn window(id: i64, handle: Option<raw_window_handle::RawWindowHandle>) {
    LAYOUT.with_borrow_mut(|l| {
        l.windows.entry(id).or_default().handle =
            Some(handle.map(native::handle).unwrap_or_else(native::root));
        l.arrange()
    })
}
/// CEF can finish closing after the top-level window is gone. Keep its child
/// alive under the primary window until on_before_close releases the container.
pub fn detach(id: i64) {
    LAYOUT.with_borrow_mut(|l| {
        let Some(handle) = l.windows.remove(&id).and_then(|frame| frame.handle) else {
            return;
        };
        for page in l.pages.values_mut().filter(|p| p.frame == handle) {
            native::hide(page.parent);
            page.frame = native::root();
            native::reparent(page.parent, page.frame);
        }
    });
    SHORTCUTS.with_borrow_mut(|s| {
        s.keys.remove(&id);
        s.offered.remove(&id);
        s.recording.retain(|each| *each != id);
    });
}
pub fn focus(id: i64) {
    LAYOUT.with_borrow_mut(|l| {
        l.focus = Some(id);
        l.arrange()
    })
}
pub fn stack(window: i64, ids: Vec<i64>) {
    LAYOUT.with_borrow_mut(|l| {
        for other in l.windows.values_mut() {
            other.stack.retain(|id| !ids.contains(id));
        }
        l.windows.entry(window).or_default().stack = ids;
        l.arrange()
    })
}
pub fn scale(window: i64, value: f32) {
    LAYOUT.with_borrow_mut(|l| {
        let frame = l.windows.entry(window).or_default();
        if frame.scale.replace(value.into()) != Some(value.into()) {
            l.arrange()
        }
    })
}
pub fn remove(id: i64, parent: usize) {
    LAYOUT.with_borrow_mut(|l| {
        if l.pages.get(&id).is_some_and(|p| p.parent == parent) {
            l.pages.remove(&id);
            if l.focus == Some(id) {
                l.focus = None;
            }
        }
    });
    native::destroy(parent);
}
/// Takes the container `parent` out of its window for good, out of sight, as a window of its own to be closed.
#[cfg(target_os = "windows")]
pub fn retire(parent: usize) {
    LAYOUT.with_borrow_mut(|l| {
        l.pages.retain(|id, page| {
            let stays = page.parent != parent;
            if !stays && l.focus == Some(*id) {
                l.focus = None;
            }
            stays
        })
    });
    native::orphan(parent);
}
pub fn register(id: i64, parent: usize) {
    LAYOUT.with_borrow_mut(|l| {
        l.pages.entry(id).or_insert(Placement {
            parent,
            frame: native::root(),
            child: None,
            rect: [0.; 4],
            visible: true,
            pass: false,
            #[cfg(target_os = "linux")]
            hole: None,
        });
    });
}
pub fn created(id: i64, handle: usize) {
    LAYOUT.with_borrow_mut(|l| {
        if let Some(page) = l.pages.get_mut(&id) {
            page.child = Some(handle);
        }
        l.arrange();
    });
}

pub fn change(id: i64, cmd: &Value) {
    LAYOUT.with_borrow_mut(|l| {
        if let Some(page) = l.pages.get_mut(&id) {
            if cmd["action"] == "hitTest" {
                page.pass = cmd["data"] == "pass";
                #[cfg(target_os = "linux")]
                {
                    let hole = serde_json::from_value(cmd["hole"].clone()).ok();
                    if page.hole.is_some() && hole.is_none() {
                        native::input_hole(page.parent, None);
                    }
                    page.hole = hole;
                }
            } else if cmd["op"] == "visible" {
                page.visible = cmd["value"] == true
            } else {
                page.rect = ["x", "y", "width", "height"]
                    .map(|k| cmd["rect"][k].as_f64().unwrap_or_default());
            }
            l.arrange()
        }
    });
}

/// A window's shortcuts as the shell sent them: every key it binds, and of those the ones that are the
/// page's first (Prefer Websites) and those the page gets once (Use Both). The rest are Bark's before the page.
#[derive(Default)]
struct Keys {
    all: Vec<String>,
    page_first: Vec<String>,
    use_both: Vec<String>,
}
#[derive(Default)]
struct Shortcuts {
    active: Option<i64>,
    keys: HashMap<i64, Keys>,
    /// The Use Both key the page kept, whose next press until then is Bark's (`offerShortcut`).
    offered: HashMap<i64, (String, std::time::Instant)>,
    /// The windows listening for keys to bind (`recordKeys`).
    recording: Vec<i64>,
}
thread_local! {static SHORTCUTS:RefCell<Shortcuts>=RefCell::default();}
/// The window's shortcuts from now on (`window`, `shortcuts`).
pub fn shortcuts(id: i64, cmd: &Value) {
    let list = |name: &str| -> Vec<String> { serde_json::from_value(cmd[name].clone()).unwrap_or_default() };
    let keys = Keys { all: list("shortcuts"), page_first: list("pageFirst"), use_both: list("useBoth") };
    SHORTCUTS.with_borrow_mut(|s| {
        s.keys.insert(id, keys);
    });
}
/// The next press of `key` within `ms` is Bark's before the page sees it (`offerShortcut`).
pub fn offer(id: i64, key: String, ms: u64) {
    let until = std::time::Instant::now() + std::time::Duration::from_millis(ms);
    SHORTCUTS.with_borrow_mut(|s| {
        s.offered.insert(id, (key, until));
    });
}
/// While on, keys with Ctrl and Escape are reported for Settings ▸ Shortcuts and do nothing else.
pub fn record(id: i64, on: bool) {
    SHORTCUTS.with_borrow_mut(|s| {
        s.recording.retain(|each| *each != id);
        if on {
            s.recording.push(id)
        }
    });
}
pub fn activate(id: i64) {
    SHORTCUTS.with_borrow_mut(|s| {
        if s.active == Some(id) {
            return;
        }
        if let Some(old) = s.active.replace(id) {
            println!(
                "{}",
                serde_json::json!({"_tag":"Key","id":old,"active":false})
            );
        }
        println!(
            "{}",
            serde_json::json!({"_tag":"Key","id":id,"active":true})
        );
    })
}
pub fn page_active(id: i64) {
    LAYOUT.with_borrow(|l| {
        if let Some((&window, _)) = l
            .windows
            .iter()
            .find(|(_, frame)| frame.stack.contains(&id))
        {
            activate(window)
        }
    })
}
/// Where a key is on its way: in Bark's own views (`Ui`), before the page that has the keyboard sees it
/// (`BeforePage`, CEF's `OnPreKeyEvent`), or after the page left it (`AfterPage`, `OnKeyEvent`).
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Phase {
    Ui,
    BeforePage,
    AfterPage,
}

/// The action registry uses Command as its portable primary modifier. Only
/// intercept bindings registered by the shell, so text editing stays native.
pub fn shortcut(key: &str, ctrl: bool, shift: bool, alt: bool) -> bool {
    shortcut_at(Phase::Ui, key, ctrl, shift, alt, false)
}

/// A key at `phase`: whether Bark took it. A page hears a Prefer Websites key first, and a Use Both key's
/// first press; Bark takes what the page leaves (`AfterPage`) and every other key before the page.
/// A held key's repeats of a Use Both key stay the page's: only a fresh press counts.
pub fn shortcut_at(phase: Phase, key: &str, ctrl: bool, shift: bool, alt: bool, repeat: bool) -> bool {
    let recording = SHORTCUTS.with_borrow(|s| s.active.filter(|id| s.recording.contains(id)));
    if let Some(id) = recording {
        if phase == Phase::AfterPage {
            return false;
        }
        let named = match key {
            "Escape" if !ctrl => Some("⎋".to_string()),
            "Backspace" if !ctrl => Some("⌫".to_string()),
            _ if ctrl => Some(binding_of(key, shift, alt)),
            _ => None,
        };
        let Some(named) = named else { return false };
        println!("{}", serde_json::json!({"_tag":"Keys","id":id,"key":named}));
        return true;
    }
    if !ctrl {
        return false;
    }
    // Quit is a system action, outside the per-window action registry.
    if !alt && !shift && key.eq_ignore_ascii_case("q") {
        if phase == Phase::AfterPage {
            return false;
        }
        println!("quit asked");
        return true;
    }
    SHORTCUTS.with_borrow_mut(|s| {
        let Some(id) = s.active else { return false };
        let Some(keys) = s.keys.get(&id) else {
            return false;
        };
        let bound = |binding: &String| keys.all.contains(binding);
        let Some(binding) = control_binding_of(key, shift, alt)
            .filter(bound)
            .or_else(|| Some(binding_of(key, shift, alt)).filter(bound))
        else {
            return false;
        };
        let page_first = keys.page_first.contains(&binding);
        let use_both = keys.use_both.contains(&binding);
        // Chromium can return Ctrl+Z through OnKeyEvent as well as the isolated
        // page script. Only the script knows whether the key was in an editor.
        let undo = binding == "⌘Z";
        if phase == Phase::AfterPage && undo {
            return false;
        }
        if phase == Phase::BeforePage && use_both && repeat {
            return false;
        }
        if phase == Phase::BeforePage && (use_both || page_first) {
            let offered = use_both && s.offered.get(&id).is_some_and(|(key, until)| {
                *key == binding && std::time::Instant::now() <= *until
            });
            if !offered {
                if use_both || undo {
                    println!(
                        "{}",
                        serde_json::json!({"_tag":"ShortcutToPage","id":id,"key":binding})
                    );
                }
                return false;
            }
            s.offered.remove(&id);
        } else if phase == Phase::AfterPage && !page_first && !use_both {
            // Taken before the page, so the page had it because it was not one of Bark's.
            return false;
        }
        if phase == Phase::AfterPage && use_both {
            s.offered.remove(&id);
        }
        println!(
            "{}",
            serde_json::json!({"_tag":"Shortcut","id":id,"key":binding})
        );
        true
    })
}

/// The key as the action registry writes a ⌃⇧ chord of its own (Split View's `⌃⇧=`, `⌃⇧-` and `⌃⇧1`), which
/// is Ctrl+Shift here, as Settings shows it. It comes before the ⌘ one: `⌃⇧=` before Zoom In's `⌘+`, and
/// `⌃⇧2`, bound only while a split shows, before `⇧⌘2`. Not Tab: the tab switcher (`⌃⇧⇥`) waits to hear
/// Ctrl let go, which nothing says here.
fn control_binding_of(key: &str, shift: bool, alt: bool) -> Option<String> {
    if !shift || alt || key == "Tab" {
        return None;
    }
    let key = match key {
        "+" => "=".into(),
        "_" => "-".into(),
        other => other.to_uppercase(),
    };
    Some(format!("⌃⇧{key}"))
}

/// The key as the action registry writes it, with Ctrl as ⌘: `⌥⇧⌘C`.
fn binding_of(key: &str, shift: bool, alt: bool) -> String {
    let mut binding = String::new();
    if alt {
        binding.push('⌥')
    }
    if shift && key != "+" && key != "=" {
        binding.push('⇧')
    }
    binding.push('⌘');
    match key {
        "=" => binding.push('+'),
        "Tab" => binding.push('⇥'),
        "Backspace" => binding.push('⌫'),
        "ArrowLeft" => binding.push('←'),
        "ArrowRight" => binding.push('→'),
        "ArrowUp" => binding.push('↑'),
        "ArrowDown" => binding.push('↓'),
        other => binding.push_str(&other.to_uppercase()),
    }
    binding
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ctrl_shift_runs_the_splits_own_keys_and_leaves_the_rest_as_they_were() {
        activate(2);
        let press = |key: &str, shift| {
            [Phase::BeforePage, Phase::Ui]
                .map(|phase| shortcut_at(phase, key, true, shift, false, false))
        };
        shortcuts(2, &serde_json::json!({"shortcuts":["⌃⇧=","⌃⇧-","⌃⇧1","⌃⇧⇥"]}));
        for key in ["=", "-", "1"] {
            assert_eq!(press(key, true), [true, true], "{key}");
            assert_eq!(press(key, false), [false, false], "{key} without Shift");
        }
        assert_eq!(press("Tab", true), [false, false]);
        // With no split on screen its keys are not bound, and the ⌘ ones answer as before.
        shortcuts(2, &serde_json::json!({"shortcuts":["⌘+","⇧⌘2"]}));
        assert_eq!(press("=", true), [true, true]);
        assert_eq!(press("2", true), [true, true]);
        assert_eq!(press("1", true), [false, false]);
    }

    #[test]
    fn a_shifted_key_is_named_as_it_is_printed() {
        for (typed, named) in [("=", "⌃⇧="), ("+", "⌃⇧="), ("_", "⌃⇧-"), ("2", "⌃⇧2")] {
            assert_eq!(control_binding_of(typed, true, false).as_deref(), Some(named));
        }
        assert_eq!(control_binding_of("=", false, false), None);
        assert_eq!(control_binding_of("=", true, true), None);
    }

    #[test]
    fn ctrl_z_uses_one_answer_from_the_page() {
        activate(1);
        let press = |phase| shortcut_at(phase, "z", true, false, false, false);
        for priority in ["pageFirst", "useBoth"] {
            shortcuts(1, &serde_json::json!({"shortcuts":["⌘Z"], (priority):["⌘Z"]}));
            assert!(!press(Phase::BeforePage));
            // The isolated script answers. CEF's unhandled-key callback must not undo again.
            assert!(!press(Phase::AfterPage));
            assert!(press(Phase::Ui));
        }
        offer(1, "⌘Z".into(), 5_000);
        assert!(press(Phase::BeforePage));
        shortcuts(1, &serde_json::json!({"shortcuts":["⌘Z"]}));
        assert!(press(Phase::BeforePage));
        shortcuts(1, &serde_json::json!({"shortcuts":[]}));
        assert!(!press(Phase::BeforePage));
        assert!(!press(Phase::Ui));
    }
}
