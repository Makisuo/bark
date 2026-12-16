//! One native stack for web content and Rune documents. Neither renderer knows the other.
use serde_json::Value;
use std::{cell::RefCell, collections::HashMap};
#[cfg(target_os = "linux")]
#[path = "x11.rs"]
mod native;
#[cfg(target_os = "windows")]
#[path = "win32.rs"]
mod native;
pub use native::{adopt, attach, container, hide, open_link};
#[cfg(target_os = "windows")]
pub use native::{popup, popup_close, popup_fullscreen, popup_title};
#[derive(Default)]
struct Layout {
    pages: HashMap<i64, Placement>,
    windows: HashMap<i64, Frame>,
    focus: Option<i64>,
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
    clip: Option<[f64; 2]>,
    visible: bool,
    pass: bool,
}
impl Layout {
    fn arrange(&mut self) {
        for (&id, page) in &self.pages {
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
                let [x, y, w, h] = page
                    .rect
                    .map(|n| (n * frame.scale.unwrap_or(1.)).round() as i32);
                // Clip the container and offset its child. Chromium keeps the same viewport.
                let [offset, visible] = page.clip.map_or([0, w], |clip| {
                    clip.map(|n| (n * frame.scale.unwrap_or(1.)).round() as i32)
                });
                if let Some(child) = page.child.filter(|_| visible > 0 && h > 0) {
                    native::place(page.parent, child, [x + offset, y, visible, h], offset, w);
                    if self.focus == Some(*id) {
                        self.focus = None;
                        native::focus(child)
                    }
                } else {
                    native::hide(page.parent)
                }
            }
        }
    }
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
pub fn register(id: i64, parent: usize) {
    LAYOUT.with_borrow_mut(|l| {
        l.pages.entry(id).or_insert(Placement {
            parent,
            frame: native::root(),
            child: None,
            rect: [0.; 4],
            clip: None,
            visible: true,
            pass: false,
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
                page.pass = cmd["data"] == "pass"
            } else if cmd["op"] == "visible" {
                page.visible = cmd["value"] == true
            } else {
                page.clip = cmd
                    .get("clip")
                    .map(|clip| ["x", "width"].map(|k| clip[k].as_f64().unwrap_or_default()));
                page.rect = ["x", "y", "width", "height"]
                    .map(|k| cmd["rect"][k].as_f64().unwrap_or_default());
            }
            l.arrange()
        }
    });
}

#[derive(Default)]
struct Shortcuts {
    active: Option<i64>,
    keys: HashMap<i64, Vec<String>>,
}
thread_local! {static SHORTCUTS:RefCell<Shortcuts>=RefCell::default();}
pub fn shortcuts(id: i64, keys: Vec<String>) {
    SHORTCUTS.with_borrow_mut(|s| {
        s.keys.insert(id, keys);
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
/// The action registry uses Command as its portable primary modifier. Only
/// intercept bindings registered by the shell, so text editing stays native.
pub fn shortcut(key: &str, ctrl: bool, shift: bool, alt: bool) -> bool {
    if !ctrl {
        return false;
    }
    // Quit is a system action, outside the per-window action registry.
    if !alt && !shift && key.eq_ignore_ascii_case("q") {
        println!("quit asked");
        return true;
    }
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
        other => binding.push_str(&other.to_uppercase()),
    }
    SHORTCUTS.with_borrow(|s| {
        let Some(id) = s.active else { return false };
        let Some(keys) = s.keys.get(&id) else {
            return false;
        };
        if !keys.contains(&binding) {
            return false;
        }
        println!(
            "{}",
            serde_json::json!({"_tag":"Shortcut","id":id,"key":binding})
        );
        true
    })
}
