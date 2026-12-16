// One Rune runtime per native document. AppKit owns the layers and calls the driver only
// on its main thread. The image loader can ask for a new frame from a worker.
use super::{AppSpec, HashMap, ImageCache, RefCell, Tree, backdrop, c_char, c_void, view};
use rune::{Cursor, GesturePhase, Key, KeyEvent, Mods, WheelEvent, embed::LayerHost};
use std::ffi::{CStr, CString};
use std::sync::Arc;

pub type Driver =
    unsafe extern "C" fn(i32, *mut c_void, *const c_char, f32, f32, f32, *const c_char) -> f64;
unsafe extern "C" {
    fn bark_wake(id: i32);
    fn bark_copy(text: *const c_char);
    fn bark_glyph(svg: *const c_char);
}

thread_local! {
    static SURFACES: RefCell<HashMap<i32,LayerHost<Tree>>> = RefCell::default();
}

// Asks `SurfaceView` for a frame, from any thread.
pub(super) fn wake(id: i32) {
    // SAFETY: bark_wake schedules an invalidation on the main queue.
    unsafe { bark_wake(id) }
}

// A surface's runtime for a question AppKit asks between frames (`reader.rs`). There is none to
// lend while the driver is at work on the surfaces.
pub(super) fn with_runtime<R>(
    id: i32,
    ask: impl FnOnce(Option<&mut rune::Runtime<Tree>>) -> R,
) -> R {
    SURFACES.with(|hosts| match hosts.try_borrow_mut() {
        Ok(mut hosts) => ask(hosts.get_mut(&id).map(LayerHost::runtime_mut)),
        Err(_) => ask(None),
    })
}

// The pipe reader decodes patches off the main thread. Apply them in the
// same queue as create, focus and disposal, coalescing redraws in SurfaceView.
pub fn patch(id: i32, patch: super::Patch, snapshot: bool) {
    SURFACES.with_borrow_mut(|hosts| {
        if let Some(host) = hosts.get_mut(&id) {
            let rt = host.runtime_mut();
            let first_pad = rt.state.pad.is_none();
            rt.update(move |tree, tx| {
                if snapshot {
                    tree.snapshot(patch)
                } else {
                    tree.receive(patch)
                }
                tree.follow_focus(tx);
            });
            // Upload both colour wheels at first open, before switching modes.
            if first_pad && let Some((dark, _)) = rt.state.pad.as_ref() {
                rt.images.place(&backdrop::color_pad(!dark), [256., 144.]);
            }
            // SAFETY: bark_wake schedules an invalidation on the main queue.
            unsafe { bark_wake(id) }
        }
    })
}

// The modifier keys as `SurfaceView` packs them: Command, Shift, Option, Control.
fn mods(flags: u32) -> Mods {
    let cmd = flags & 1 != 0;
    Mods {
        cmd,
        logo: cmd,
        shift: flags & 2 != 0,
        alt: flags & 4 != 0,
        ctrl: flags & 8 != 0,
    }
}

// The pointer's shape, as the number `SurfaceView` turns into an `NSCursor`. A cursor Rune
// adds later, or an image, is the arrow.
fn cursor_code(cursor: Cursor) -> f64 {
    match cursor {
        Cursor::Pointer => 1.,
        Cursor::Text => 2.,
        Cursor::Grab => 3.,
        Cursor::Grabbing => 4.,
        Cursor::NotAllowed => 5.,
        Cursor::Move => 6.,
        Cursor::ResizeColumn => 7.,
        Cursor::ResizeRow => 8.,
        Cursor::Crosshair => 9.,
        Cursor::Cell => 10.,
        Cursor::ZoomIn => 11.,
        Cursor::ZoomOut => 12.,
        Cursor::Hidden => 13.,
        _ => 0.,
    }
}

// Seconds before a frame that found no drawable tries again, while anything waits on one.
const MISSED_RETRY: f64 = 0.05;

// When a frame that found no drawable asks for the next, as `drive` answers "frame". The window
// is covered (the smoke run asks for frames all the same) or the swap chain is being made again,
// and the frame still ran: input and timers advanced. Try again soon while something waits on a
// frame. At rest, sleep until a timer, or until AppKit asks again: the window showing again, or
// anything new, invalidates the view.
fn missed(rt: &rune::Runtime<Tree>, frame: rune::embed::EmbedFrame) -> f64 {
    let waiting = frame.animating
        || rt.has_pending_input()
        || rt.live_pending()
        || rt.state.probe.is_some()
        || !rt.state.held.is_empty()
        || rt.state.intro.as_ref().is_some_and(|s| s.ticking);
    match (waiting, frame.wake_after_secs) {
        (true, _) => MISSED_RETRY,
        (false, Some(wake)) => wake.max(MISSED_RETRY),
        (false, None) => -1.,
    }
}

// A notch of a mouse wheel in points, as Rune's own window scrolls one on macOS.
const LINE_POINTS: f32 = 40.;

// AppKit's scroll, as `SurfaceView` writes it: both deltas, whether they are points (a
// trackpad) or lines (a notched wheel), where the gesture is (0 moving, 1 began, 2 ended; a
// fling's momentum begins and ends like the fingers do) and the modifier keys.
fn wheel(data: &str, x: f32, y: f32) -> Option<WheelEvent> {
    let mut fields = data.split(' ');
    let mut number = || fields.next()?.parse::<f32>().ok();
    let (dx, dy, precise, phase, flags) = (number()?, number()?, number()?, number()?, number()?);
    let precise = precise != 0.;
    let unit = if precise { 1. } else { LINE_POINTS };
    let phase = match phase as u32 {
        1 => GesturePhase::Began,
        2 => GesturePhase::Ended,
        _ => GesturePhase::Moved,
    };
    Some(
        WheelEvent::new(dx * unit, dy * unit)
            .at(x, y)
            .mods(mods(flags as u32))
            .phase(phase)
            .precise(precise),
    )
}

fn key_event(name: &str, flags: u32) -> KeyEvent {
    let mods = mods(flags);
    let cmd = mods.cmd;
    let key = match name {
        "Enter" => Key::Enter,
        "Escape" => Key::Escape,
        "Backspace" => Key::Backspace,
        "Tab" => Key::Tab,
        "ArrowUp" => Key::Up,
        "ArrowDown" => Key::Down,
        "ArrowLeft" => Key::Left,
        "ArrowRight" => Key::Right,
        "Delete" => Key::Delete,
        "Home" => Key::Home,
        "End" => Key::End,
        "PageUp" => Key::PageUp,
        "PageDown" => Key::PageDown,
        text if cmd => Key::Command(text.chars().next().unwrap_or_default().to_ascii_lowercase()),
        text => Key::Text(text.to_owned()),
    };
    KeyEvent { key, mods }
}

// An embedded runtime has no clipboard worker: Rune leaves what a field or a selection
// copied or cut for its host to write.
fn copied(rt: &mut rune::Runtime<Tree>) -> Option<CString> {
    let copy = rt.copy_request.take()?;
    CString::new(&*copy as &str).ok()
}

// AppKit indexes UTF-16 code units. Rune uses UTF-8 byte offsets.
fn byte_at_utf16(text: &str, units: usize) -> usize {
    let mut consumed = 0;
    for (offset, ch) in text.char_indices() {
        consumed += ch.len_utf16();
        if consumed > units {
            return offset;
        }
    }
    text.len()
}

// The two C strings are borrowed for this call. The layer remains alive until "dispose".
pub unsafe extern "C" fn drive(
    id: i32,
    layer: *mut c_void,
    op: *const c_char,
    x: f32,
    y: f32,
    scale: f32,
    data: *const c_char,
) -> f64 {
    let op = unsafe { CStr::from_ptr(op) }.to_str().unwrap_or_default();
    let data = unsafe { CStr::from_ptr(data) }.to_str().unwrap_or_default();
    let answer = SURFACES.with_borrow_mut(|hosts| {
        if op == "dispose" {
            hosts.remove(&id);
            super::reader::close(id);
            return -1.;
        }
        // Whether the surface's view has the keyboard.
        if op == "keyboard" {
            super::reader::focus(id, x != 0.);
            return -1.;
        }
        // The toast is AppKit's, and draws the glyphs this binary carries.
        if op == "glyph" {
            if let Ok(svg) = CString::new(super::glyph(data)) {
                // SAFETY: Swift copies the string before it returns.
                unsafe { bark_glyph(svg.as_ptr()) }
            }
            return -1.;
        }
        if op == "create" {
            let wake: rune::Waker = Arc::new(move || unsafe { bark_wake(id) });
            let mut spec = AppSpec::new("Bark surface", (x, y), Tree::default, view);
            spec.families = super::FAMILIES;
            spec.on_key = Some(super::unhandled_key);
            spec.poll = Some(super::motion::poll);
            let tree = Tree {
                surface: id,
                images: Some(ImageCache::new(wake.clone())),
                grain: Some(backdrop::grain()),
                ..Tree::default()
            };
            // SAFETY: SurfaceView creates and disposes its host around the CAMetalLayer lifetime.
            let mut host = unsafe {
                LayerHost::from_core_animation_layer(layer, &spec, tree, (x, y), scale, false, wake)
            }
            .expect("Rune Metal surface")
            .with_compositor(super::metal::Metal::default());
            host.runtime_mut().transparent = true;
            host.runtime_mut().set_font_smoothing(super::SMOOTHING);
            // The first embedded runtime is the long-lived overlay. Resolve
            // common fallback families before a user's first composed edit.
            if hosts.is_empty() {
                let start = std::time::Instant::now();
                host.runtime_mut().text.measure(
                    "あ漢 한 🙂",
                    rune::TextStyle::new(13., 500.),
                    scale,
                );
                if std::env::var_os("BARK_RUNE_MOTION_RUNS").is_some() {
                    eprintln!(
                        "Rune overlay fallback fonts {:.3} ms",
                        start.elapsed().as_secs_f64() * 1000.
                    );
                }
            }
            hosts.insert(id, host);
            return -1.;
        }
        let Some(host) = hosts.get_mut(&id) else {
            return -1.;
        };
        if op == "resize" {
            host.resize((x, y), scale);
            return -1.;
        }
        if op == "frame" {
            let rt = host.runtime_mut();
            super::reader::act(id, rt);
            let reduced = rt.system_reduced_motion();
            if let Some(scene) = &mut rt.state.intro
                && scene.ticking
            {
                scene.advance(reduced, x);
                // Stage the decoded mark and bloom on the still paper. SVGs
                // can finish decoding after the initial cover was submitted. The rest at the
                // end of the reveal is still too, with everything long since placed.
                if scene.phase == "Covering"
                    || (scene.phase == "Building" && scene.idle_delay().is_some())
                {
                    for texture in scene.textures() {
                        let (w, h) = texture.size();
                        rt.images.place(texture, [w as f32, h as f32]);
                    }
                }
                rt.invalidate()
            }

            let frame = host.frame();
            super::rate::surface(id, frame.drew);
            let rt = host.runtime_mut();
            let stepped = step_covered(rt, frame.drew);
            super::reader::sync(id, rt);
            if let Some(text) = copied(rt) {
                // SAFETY: Swift copies the string into the pasteboard before it returns.
                unsafe { bark_copy(text.as_ptr()) }
            }
            let focused =
                rt.state.edits.iter().find_map(|(&k, e)| {
                    (e.focused && rt.find(&k.to_string()).is_some()).then_some(k)
                });
            let previous = rt.state.focused.replace(focused);
            if let Some(last) = previous
                && Some(last) != focused
                && rt.state.edits.contains_key(&last)
            {
                rt.state.event(last, "blur")
            }
            // A field that has just taken the keyboard, by a click or by Tab.
            if let Some(now) = focused
                && previous != Some(now)
            {
                rt.state.event(now, "focus")
            }
            // The frame applied the focus the document asked for: the keys pressed since go there.
            if rt.state.refocusing && stepped {
                if !rt.state.held.is_empty() {
                    wake(id)
                }
                release(rt)
            }
            // AppKit smoke input can arrive in the same pipe batch as the
            // mount. Hit test the presented target once it is visible: before the
            // rest, which a surface at rest draws no frame for.
            if let Some((key, step)) = &rt.state.probe
                && let Some((x, y)) = rt.find(key)
                && let Some((_, alpha)) = rt.presented(key)
                && alpha >= 0.85
            {
                let step = *step;
                rt.state.probe = None;
                if step {
                    rt.wheel_event(rune::WheelEvent::new(0., 30.).at(x, y));
                } else {
                    // SAFETY: this queues events after the runtime borrow ends.
                    unsafe { super::bark_click(id, x, y) }
                }
            }
            if !frame.drew {
                return missed(rt, frame);
            }
            if let Some(scene) = &mut rt.state.intro
                && scene.phase == "Covering"
                && !scene.ready
            {
                scene.ready = true;
                println!("cover-drawn {id}");
            }
            if !frame.animating
                && let Some(scene) = &rt.state.intro
                && let Some(delay) = scene.idle_delay()
            {
                return frame.wake_after_secs.map_or(delay, |wake| wake.min(delay));
            }
            return if frame.animating || rt.state.intro.as_ref().is_some_and(|s| s.ticking) {
                0.
            } else {
                frame.wake_after_secs.unwrap_or(-1.)
            };
        }
        let rt = host.runtime_mut();
        match op {
            "focus" | "select" | "scroll" | "blur" => control(rt, op, data),
            "motion" => rt.set_system_reduced_motion(data == "reduce"),
            "rightDown" => rt.secondary_down(x, y),
            "rightUp" => rt.secondary_up(x, y),
            "move" => {
                rt.state.pointer = [x, y];
                rt.pointer_move(x, y);
                return cursor_code(rt.cursor());
            }
            // A press, a release or a new frame can change the shape under a still pointer.
            "cursor" => return cursor_code(rt.cursor()),
            "down" => {
                rt.pointer_down(x, y);
                if rt.take_titlebar_action().is_some() {
                    return 1.;
                }
            }
            "up" => rt.pointer_up(x, y),
            "leave" => rt.pointer_leave(),
            "wheel" => {
                if let Some(event) = wheel(data, x, y) {
                    rt.wheel_event(event)
                }
            }
            "hasField" | "start" | "end" => {
                let Some(edit) = rt
                    .state
                    .focused
                    .get()
                    .and_then(|id| rt.state.edits.get(&id))
                else {
                    return 0.;
                };
                return match op {
                    "start" => super::utf16_start(edit) as f64,
                    "end" => super::utf16_end(edit) as f64,
                    _ => 1.,
                };
            }
            "caretX" => return rt.state.caret.get()[0] as f64,
            "caretY" => return rt.state.caret.get()[1] as f64,
            "caretHeight" => return rt.state.caret.get()[3] as f64,
            "replace" => {
                if let Some(edit) = rt
                    .state
                    .focused
                    .get()
                    .and_then(|id| rt.state.edits.get(&id))
                {
                    let range = byte_at_utf16(&edit.text, x as usize)
                        ..byte_at_utf16(&edit.text, y as usize);
                    rt.ime(rune::Ime::Select(range));
                }
            }
            "mark" => {
                let selection = (x >= 0.).then(|| {
                    (
                        byte_at_utf16(data, x as usize),
                        byte_at_utf16(data, y as usize),
                    )
                });
                rt.ime(rune::Ime::Preedit(data.to_owned(), selection, vec![]));
            }
            "commit" => rt.ime(rune::Ime::Commit(data.to_owned())),
            "unmark" => rt.finish_composition(),
            "paste" => rt.paste(data),
            "key" => key(rt, data, x as u32),
            "step" | "click" => {
                rt.state.probe = Some((data.to_owned(), op == "step"));
            }
            _ => {}
        }
        -1.
    });
    // What a frame or the keyboard changed for a reader, with the surfaces lent to nobody.
    if matches!(op, "frame" | "keyboard") {
        super::reader::raise(id)
    }
    answer
}

// What the document asks of the tree between frames: a scroll, or a move of the keyboard that
// the keys pressed after it wait for.
fn control(rt: &mut rune::Runtime<Tree>, op: &str, data: &str) {
    rt.state.refocusing |= op != "scroll";
    rt.update(|tree, tx| tree.control(tx, op, data));
}

// Steps a surface that got no drawable (its window covered, or the screen locked: wgpu hands none
// out then) while keys wait for a move of the keyboard. Rune lays out and moves the keyboard without
// drawing, so they go where it went: released on a frame that moved nothing, Escape in a palette
// just opened went to the document instead of its field, and the palette stayed open. Says whether
// the runtime stepped.
fn step_covered(rt: &mut rune::Runtime<Tree>, drew: bool) -> bool {
    if drew {
        return true;
    }
    if rt.state.held.is_empty() {
        return false;
    }
    rt.frame(MISSED_RETRY);
    true
}

// A key the surface's view hands on: to the document for the keys the shell answers itself (Escape
// with no field, a palette's arrows, a menu's), else to Rune, which gives it to the focused part.
// Until a frame applies a focus the document asked for, the key waits for it (`release`).
fn key(rt: &mut rune::Runtime<Tree>, data: &str, flags: u32) {
    if rt.state.refocusing {
        rt.state.held.push((data.to_owned(), flags));
        return;
    }
    let ev = key_event(data, flags);
    rt.state.pointed_row = None;
    if let Some(scene) = &rt.state.intro
        && (scene.building() || (scene.phase == "Onboarding" && data == "Enter" && !rt.has_focus()))
    {
        rt.state.event_value(0, "keydown", data);
        return;
    }

    let field = rt
        .state
        .edits
        .iter()
        .any(|(id, e)| e.focused && rt.find(&id.to_string()).is_some());
    let menu = rt.state.nodes.values().any(|n| {
        !n.attrs.contains_key("hidden") && (n.class("new-menu-layer") || n.class("bark-menu-layer"))
    });

    let command = rt.state.nodes.values().any(|n| {
        matches!(
            n.attrs.get("widget").map(String::as_str),
            Some("command" | "window")
        )
    });
    let actions = command
        && rt
            .state
            .nodes
            .values()
            .any(|n| n.attrs.contains_key("actions") && !n.attrs.contains_key("hidden"));
    if command && flags & 9 != 0 && data.eq_ignore_ascii_case("k") {
        rt.state.event_value(0, "keydown", "ModActions");
        return;
    }
    if (!field
        && (data == "Escape"
            || (command && !rt.has_focus() && data == "Enter")
            || (actions && matches!(data, "ArrowDown" | "ArrowUp" | "Enter"))
            || (command && data == "ModActions")))
        || (menu
            && matches!(
                data,
                "Escape"
                    | "ArrowDown"
                    | "ArrowUp"
                    | "ArrowLeft"
                    | "ArrowRight"
                    | "Enter"
                    | "Home"
                    | "End"
                    | " "
            ))
    {
        rt.state.event_value(0, "keydown", data);
        return;
    }
    rt.key(ev);
}

// The keys held for a focus the frame just drawn applied, in the order they were pressed.
fn release(rt: &mut rune::Runtime<Tree>) {
    rt.state.refocusing = false;
    for (data, flags) in std::mem::take(&mut rt.state.held) {
        key(rt, &data, flags)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // The palette mounts its field and asks for the keyboard in one go, and an Escape pressed
    // before the next frame is the field's, which closes the palette, not the document's.
    #[test]
    fn a_key_after_a_focus_waits_for_the_frame_that_applies_it() {
        use rune::{Env, Runtime};
        let node = |value: serde_json::Value| {
            serde_json::from_value::<super::super::Item>(value).unwrap()
        };
        let mut rt = Runtime::new(Tree::default(), view, (320., 240.), Env::new(false, 2.));
        rt.update(|tree, _| {
            tree.receive(super::super::Patch {
                put: vec![node(serde_json::json!({"id":0,"tag":"root","attrs":{},"children":[]}))],
                drop: vec![],
            })
        });
        rt.frame(1. / 60.);
        rt.update(|tree, _| {
            tree.receive(super::super::Patch {
                put: vec![
                    node(serde_json::json!({"id":0,"tag":"root","attrs":{},"children":[1]})),
                    node(serde_json::json!({"id":1,"tag":"input","children":[],
                        "attrs":{"value":"","width":"200","height":"24"}})),
                ],
                drop: vec![],
            })
        });
        control(&mut rt, "focus", "1");
        key(&mut rt, "Escape", 0);
        assert!(rt.state.values.borrow().is_empty());
        rt.frame(1. / 60.);
        assert!(rt.state.edits[&1].focused);
        release(&mut rt);
        rt.frame(1. / 60.);
        assert_eq!(*rt.state.values.borrow(), ["keydown 1 Escape"]);
    }

    // A surface with no drawable steps for the keys waiting on a move of the keyboard, and only
    // for them: the field asked for has it, and Escape goes there.
    #[test]
    fn a_covered_surface_steps_for_the_keys_held() {
        use rune::{Env, Runtime};
        let node = |value: serde_json::Value| {
            serde_json::from_value::<super::super::Item>(value).unwrap()
        };
        let mut rt = Runtime::new(Tree::default(), view, (320., 240.), Env::new(false, 2.));
        rt.update(|tree, _| {
            tree.receive(super::super::Patch {
                put: vec![
                    node(serde_json::json!({"id":0,"tag":"root","attrs":{},"children":[1]})),
                    node(serde_json::json!({"id":1,"tag":"input","children":[],
                        "attrs":{"value":"","width":"200","height":"24"}})),
                ],
                drop: vec![],
            })
        });
        control(&mut rt, "focus", "1");
        assert!(!step_covered(&mut rt, false), "nothing waits: no step");
        assert!(!rt.state.edits[&1].focused);
        key(&mut rt, "Escape", 0);
        assert!(step_covered(&mut rt, false));
        assert!(rt.state.edits[&1].focused);
        release(&mut rt);
        rt.frame(1. / 60.);
        assert_eq!(*rt.state.values.borrow(), ["keydown 1 Escape"]);
    }

    #[test]
    fn a_field_hands_its_copy_and_cut_to_the_host() {
        use rune::{Env, Runtime};
        let node = |value: serde_json::Value| serde_json::from_value::<super::super::Item>(value);
        let mut tree = Tree::default();
        tree.apply(super::super::Patch {
            put: vec![
                node(serde_json::json!({"id":0,"tag":"root","attrs":{},"children":[1]})).unwrap(),
                node(serde_json::json!({"id":1,"tag":"input","children":[],
                    "attrs":{"value":"bark.sh","autofocus":"1","width":"200","height":"24"}}))
                .unwrap(),
            ],
            drop: vec![],
        });
        let mut rt = Runtime::new(tree, view, (320., 240.), Env::new(false, 2.));
        for _ in 0..4 {
            rt.frame(1. / 60.);
        }
        let (x, y) = rt.find("1").unwrap();
        rt.pointer_down(x, y);
        rt.pointer_up(x, y);
        rt.frame(1. / 60.);
        assert!(rt.state.edits[&1].focused);
        assert!(copied(&mut rt).is_none());
        for key in ["a", "c"] {
            rt.key(key_event(key, 1));
            rt.frame(1. / 60.);
        }
        assert_eq!(copied(&mut rt).unwrap().to_str(), Ok("bark.sh"));
        assert!(copied(&mut rt).is_none());
        rt.key(key_event("x", 1));
        rt.frame(1. / 60.);
        assert_eq!(copied(&mut rt).unwrap().to_str(), Ok("bark.sh"));
        assert_eq!(rt.state.edits[&1].text, "");
        // Undo is the Edit menu's ⌘Z, sent to the same field.
        rt.key(key_event("z", 1));
        rt.frame(1. / 60.);
        assert_eq!(rt.state.edits[&1].text, "bark.sh");
    }

    #[test]
    fn a_scroll_keeps_both_axes_its_unit_its_phase_and_its_keys() {
        let trackpad = wheel("-3.5 12 1 1 2", 40., 60.).unwrap();
        assert_eq!((trackpad.dx, trackpad.dy), (-3.5, 12.));
        assert_eq!((trackpad.x, trackpad.y), (40., 60.));
        assert!(trackpad.precise && trackpad.mods.shift && !trackpad.mods.cmd);
        assert_eq!(trackpad.phase, GesturePhase::Began);
        // A notched wheel counts lines, and reports no phases.
        let mouse = wheel("1 -2 0 0 0", 0., 0.).unwrap();
        assert_eq!((mouse.dx, mouse.dy), (LINE_POINTS, -2. * LINE_POINTS));
        assert!(!mouse.precise);
        assert_eq!(mouse.phase, GesturePhase::Moved);
        // The lift at the end of a gesture carries no delta.
        assert_eq!(wheel("0 0 1 2 0", 0., 0.).unwrap().phase, GesturePhase::Ended);
        assert!(wheel("", 0., 0.).is_none());
        assert!(wheel("1 2 x 0 0", 0., 0.).is_none());
    }

    #[test]
    fn the_pointer_takes_the_shape_of_what_is_under_it() {
        use rune::{Env, Runtime};
        let node = |value: serde_json::Value| serde_json::from_value::<super::super::Item>(value);
        let mut tree = Tree::default();
        tree.apply(super::super::Patch {
            put: vec![
                node(serde_json::json!({"id":0,"tag":"root","attrs":{},"children":[1]})).unwrap(),
                node(serde_json::json!({"id":1,"tag":"input","children":[],
                    "attrs":{"value":"bark.sh","width":"200","height":"24"}}))
                .unwrap(),
            ],
            drop: vec![],
        });
        let mut rt = Runtime::new(tree, view, (320., 240.), Env::new(false, 2.));
        for _ in 0..4 {
            rt.frame(1. / 60.);
        }
        let (x, y) = rt.find("1").unwrap();
        rt.pointer_move(x, y);
        assert_eq!(cursor_code(rt.cursor()), 2.);
        rt.pointer_move(300., 230.);
        assert_eq!(cursor_code(rt.cursor()), 0.);
        rt.pointer_leave();
        assert_eq!(cursor_code(rt.cursor()), 0.);
        assert_eq!(cursor_code(Cursor::Crosshair), 9.);
        assert_eq!(cursor_code(Cursor::Pointer), 1.);
    }

    #[test]
    fn a_frame_with_no_drawable_retries_only_while_something_waits() {
        use rune::{Env, Runtime, embed::EmbedFrame};
        let mut rt = Runtime::new(Tree::default(), view, (320., 240.), Env::new(false, 2.));
        for _ in 0..4 {
            rt.frame(1. / 60.);
        }
        let missed_at_rest = EmbedFrame::default();
        assert_eq!(missed(&rt, missed_at_rest), -1., "an idle surface sleeps");
        let timer = EmbedFrame {
            wake_after_secs: Some(2.),
            ..EmbedFrame::default()
        };
        assert_eq!(missed(&rt, timer), 2.);
        let soon = EmbedFrame {
            wake_after_secs: Some(0.),
            ..EmbedFrame::default()
        };
        assert_eq!(missed(&rt, soon), MISSED_RETRY);
        let moving = EmbedFrame {
            animating: true,
            ..EmbedFrame::default()
        };
        assert_eq!(missed(&rt, moving), MISSED_RETRY);
        rt.state.probe = Some(("1".into(), false));
        assert_eq!(missed(&rt, EmbedFrame::default()), MISSED_RETRY);
    }

    #[test]
    fn paging_keys_are_keys_and_never_text() {
        assert_eq!(key_event("PageUp", 0).key, Key::PageUp);
        assert_eq!(key_event("PageDown", 1).key, Key::PageDown);
    }

    #[test]
    fn reconversion_and_marked_selection_preserve_surrogate_pairs() {
        use rune::{Ime, TextEdit};
        let mut edit = TextEdit::new("🌲かな!");
        let target = byte_at_utf16(&edit.text, 2)..byte_at_utf16(&edit.text, 4);
        edit.ime(&Ime::Select(target));
        edit.ime(&Ime::Preedit("仮名".into(), Some((0, 6)), vec![]));
        assert!(edit.is_composing());
        assert_eq!(edit.text, "🌲かな!");
        edit.ime(&Ime::Commit("仮名".into()));
        assert_eq!(edit.text, "🌲仮名!");
        assert_eq!(super::super::utf16_start(&edit), 4);
        assert_eq!(super::super::utf16_end(&edit), 4);
    }
}
