use crate::{Id, Tree, fields, write_line};
use rune::{Live, TextEdit};
use serde_json::json;

pub(crate) fn utf16_start(edit: &TextEdit) -> usize {
    edit.text[..edit.anchor.min(edit.focus)]
        .encode_utf16()
        .count()
}
pub(crate) fn utf16_end(edit: &TextEdit) -> usize {
    edit.text[..edit.anchor.max(edit.focus)]
        .encode_utf16()
        .count()
}

impl Tree {
    // Report a field's new text, and remember it to tell its echo from a real change.
    pub(crate) fn edited(&mut self, id: Id) {
        let Some(edit) = self.edits.get(&id) else {
            return;
        };
        let kind = fields::input_type(self.removal.take(), edit.text.len());
        self.echoes.entry(id).or_default().record(&edit.text);
        write_line(&format!(
            "event {}",
            json!({"surface":self.surface,"id":id,"kind":"input","value":edit.text,"inputType":kind,
                "start":utf16_start(edit),"end":utf16_end(edit)})
        ));
    }
    // A handler can outlive its node by one patch, so look the node up again.
    pub(crate) fn activate(&self, id: Id) {
        self.activate_with(id, rune::Mods::default());
    }

    // A press with the modifier keys held as it landed: ⌘- and ⇧-click pick sidebar tabs.
    pub(crate) fn activate_with(&self, id: Id, mods: rune::Mods) {
        let Some(node) = self.nodes.get(&id) else {
            return;
        };
        if node.attrs.contains_key("toggle") {
            self.event(id, "change");
        } else {
            self.event_with(id, "click", Some(mods));
        }
    }

    // What a component asks of one of its parts: focus, select, reveal or blur it.
    // A part reached while the keyboard is driving keeps its ring, as :focus-visible does.
    pub(crate) fn control(&mut self, tx: &mut rune::Tx, op: &str, key: &str) {
        match op {
            "scroll" => tx.scroll_into_view(key),
            "blur" => tx.blur(),
            _ => {
                if op == "select"
                    && let Ok(node) = key.parse::<Id>()
                    && let Some(edit) = self.edits.get_mut(&node)
                {
                    edit.set_selection(0, edit.text.len())
                }
                tx.focus(key, tx.focus_visible());
            }
        }
    }

    // A key as the DOM reports it: to the focused part, or to the document (0)
    // when nothing in the tree took it. The host runs handlers, then defaults.
    pub(crate) fn key(&self, id: Id, name: &str, mods: rune::Mods) {
        let mut event = json!({"surface":self.surface,"id":id,"kind":"keydown","value":name,"shift":mods.shift,"meta":mods.cmd,"alt":mods.alt,"ctrl":mods.ctrl});
        #[cfg(test)]
        self.values
            .borrow_mut()
            .push(format!("keydown {id} {name}"));
        if let Some(rect) = self.anchors.get(&id) {
            event["rect"] = json!(rect.get())
        }
        write_line(&format!("event {event}"));
    }

    pub(crate) fn event_value(&self, id: Id, kind: &str, value: &str) {
        #[cfg(test)]
        self.values
            .borrow_mut()
            .push(format!("{kind} {id} {value}"));
        write_line(&format!(
            "event {}",
            json!({"surface":self.surface,"id":id,"kind":kind,"value":value})
        ));
    }
    pub(crate) fn context_menu(&self, id: Id, x: f32, y: f32) {
        #[cfg(test)]
        self.sent.borrow_mut().push(format!("contextmenu {id}"));
        write_line(&format!(
            "event {}",
            json!({"surface":self.surface,"id":id,"kind":"contextmenu","x":x,"y":y})
        ));
    }

    pub(crate) fn event(&self, id: Id, kind: &str) {
        self.event_with(id, kind, None);
    }

    pub(crate) fn event_with(&self, id: Id, kind: &str, mods: Option<rune::Mods>) {
        let rect = self.anchors.get(&id).map(Live::get);
        let mut event = json!({"surface":self.surface,"id":id,"kind":kind});
        if let Some(mods) = mods {
            event["shift"] = json!(mods.shift);
            event["meta"] = json!(mods.cmd);
            event["alt"] = json!(mods.alt);
            event["ctrl"] = json!(mods.ctrl);
        }
        // Listbox hover and the sidebar edge use the pointer in window coordinates.
        if kind == "pointerenter" || kind == "pointerleave" {
            event["x"] = json!(self.pointer[0]);
            event["y"] = json!(self.pointer[1]);
        }
        if let Some(rect) = rect {
            event["rect"] = json!(rect)
        }
        #[cfg(test)]
        {
            let held = mods.unwrap_or_default();
            let meta = if held.cmd { " meta" } else { "" };
            let shift = if held.shift { " shift" } else { "" };
            self.sent.borrow_mut().push(format!("{kind} {id}{meta}{shift}"));
        }
        write_line(&format!("event {event}"));
    }
}

/// Hands the shell a link another app opened with Bark, as an `open-url` line with the app it came from
/// (`Links` in `Desktop.swift`), which it opens in a Little Arc (`linkFromOtherApp` in `links.ts`).
#[cfg(target_os = "macos")]
pub(crate) fn open_url(_: &mut Tree, url: &str, _: &mut rune::Tx) {
    if let Ok(url) = std::ffi::CString::new(url) {
        // SAFETY: the string is live for the call, on the main thread, where Rune hands links over.
        unsafe { crate::bark_open_url(url.as_ptr()) };
    }
}

// A DOM keydown bubbles to the document whatever has focus. Report the keys nothing
// in the tree took and leave them unconsumed, so Rune still scrolls and moves focus.
/// The travel a wheel turn gives the sidebar's profile paging, or `None` for one that scrolls the list:
/// a sideways turn, or a notched wheel's vertical lines with Shift held, which page too even where macOS
/// left them vertical. `precise` tells a trackpad's swipe from a wheel's lines.
pub(crate) fn sideways(dx: f32, dy: f32, precise: bool, shift: bool) -> Option<(f32, f32)> {
    let shifted = !precise && shift && dx == 0. && dy != 0.;
    if dx.abs() <= dy.abs() && !shifted {
        return None;
    }
    Some(if shifted { (-dy, 0.) } else { (-dx, -dy) })
}

pub(crate) fn unhandled_key(tree: &mut Tree, e: &rune::KeyEvent, tx: &mut rune::Tx) -> bool {
    // Rune delivers Ctrl+letter as Command, outside the document's text keys.
    // A focused editor has already consumed Ctrl+Z, even with no edits to undo.
    #[cfg(any(target_os = "linux", target_os = "windows"))]
    if let rune::Key::Command(typed) = e.key {
        // As printed on the key, below: Shift+Ctrl+1 comes as the `!` the layout types.
        let letter = e.mods.shift.then(|| tx.key_base()).flatten().unwrap_or(typed);
        return bark_desktop::shortcut(
            letter.encode_utf8(&mut [0; 4]),
            e.mods.ctrl,
            e.mods.shift,
            e.mods.alt,
        );
    }
    if let Some(name) = fields::document_key(e) {
        // A shortcut names the key as printed on it, as a page's key code does: Shift+Ctrl+2 is
        // ⇧⌘2 (Ctrl standing for ⌘ here), not the ⇧⌘@ the layout types.
        #[cfg(not(any(target_os = "macos", target_arch = "wasm32")))]
        {
            let base = e.mods.shift.then(|| tx.key_base()).flatten().map(String::from);
            let key = base.as_deref().unwrap_or(name);
            if bark_desktop::shortcut(key, e.mods.ctrl, e.mods.shift, e.mods.alt) {
                return true;
            }
        }
        #[cfg(any(target_os = "macos", target_arch = "wasm32"))]
        let _ = tx;
        tree.key(0, name, e.mods);
    }
    false
}
