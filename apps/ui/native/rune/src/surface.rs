// One Rune runtime per native document. AppKit owns the layers and calls the driver only
// on its main thread. The image loader can ask for a new frame from a worker.
use super::contract::cls;
use super::{AppSpec, HashMap, ImageCache, RefCell, Tree, backdrop, c_char, c_void, view};
use rune::{Cursor, GesturePhase, Key, KeyEvent, Mods, WheelEvent, embed::{LayerHost, LayerHostOptions}};
use std::ffi::{CStr, CString};
use std::sync::Arc;

pub type Driver =
    unsafe extern "C" fn(i32, *mut c_void, i32, f32, f32, f32, *const c_char) -> f64;
pub type WheelFn = unsafe extern "C" fn(i32, f32, f32, f32, f32, bool, u32, u32);
pub type TextStateFn =
    unsafe extern "C" fn(i32, *mut f32, *mut f32, *mut f32, *mut i32, *mut i32) -> bool;
unsafe extern "C" {
    fn bark_wake(id: i32);
    fn bark_copy(text: *const c_char);
    fn bark_glyph(svg: *const c_char);
    fn bark_glass(id: i32, key: u64, x: f32, y: f32, w: f32, h: f32, radius: f32, alpha: f32, dark: bool);
}

thread_local! {
    static SURFACES: RefCell<HashMap<i32,LayerHost<Tree>>> = RefCell::default();
}

// Keep a backing for each menu column. Retain its key through removal: Rune presents the outgoing
// node for its exit after the patch has dropped it from the document.
#[derive(Clone, Copy)]
pub(crate) struct Glass {
    pub id: crate::Id,
    pub dark: bool,
    pub radius: f32,
}

impl Glass {
    pub(crate) fn pose(self, rt: &rune::Runtime<Tree>) -> Option<([f32; 4], f32, f32)> {
        if !rt.state.glass_enabled {
            return None;
        }
        // Docking can reuse the floating sidebar's node and key.
        let key = match rt.state.nodes.get(&self.id) {
            Some(item) if !item.native_material() => return None,
            Some(item) => item.key.as_str(),
            None => &self.id.to_string(),
        };
        let (rect, alpha) = rt.presented(key)?;
        let radius = (self.radius * rt.presented_pose(key)?.scale()).min(rect[2].min(rect[3]) * 0.5);
        Some((rect, radius, alpha.clamp(0., 1.)))
    }
}

pub(super) fn present_glass(rt: &rune::Runtime<Tree>) {
    let tree = &rt.state;
    let dark = tree.palette.get("scheme").is_some_and(|s| s == "dark");
    tree.glass.borrow_mut().retain(|glass| {
        let pose = glass.pose(rt);
        let ([x, y, w, h], radius, alpha) = pose.unwrap_or_default();
        // SAFETY: both frame hooks run on AppKit's main thread. The view takes only values.
        unsafe { bark_glass(tree.surface, glass.id, x, y, w, h, radius, alpha, dark || glass.dark) }
        pose.is_some()
    });
}

/// For tests: `host` as the surface `id` that `drive` draws, until this goes.
#[cfg(test)]
pub(crate) struct Adopted(i32);

#[cfg(test)]
impl Adopted {
    pub(crate) fn new(id: i32, host: LayerHost<Tree>) -> Adopted {
        SURFACES.with_borrow_mut(|hosts| hosts.insert(id, host));
        Adopted(id)
    }

    pub(crate) fn drive(&self, op: Op) -> f64 {
        // SAFETY: a surface of this thread's, for an op that takes no text.
        unsafe { drive(self.0, std::ptr::null_mut(), op as i32, 0., 0., 2., std::ptr::null()) }
    }
}

#[cfg(test)]
impl Drop for Adopted {
    fn drop(&mut self) {
        SURFACES.with_borrow_mut(|hosts| hosts.remove(&self.0));
    }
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

// Builds a typed WheelEvent directly from AppKit's numeric parameters without string formatting.
fn make_wheel_event(
    dx: f32,
    dy: f32,
    precise: bool,
    phase: u32,
    flags: u32,
    x: f32,
    y: f32,
) -> WheelEvent {
    let unit = if precise { 1. } else { LINE_POINTS };
    let phase = match phase {
        1 => GesturePhase::Began,
        2 => GesturePhase::Ended,
        _ => GesturePhase::Moved,
    };
    WheelEvent::new(dx * unit, dy * unit)
        .at(x, y)
        .mods(mods(flags))
        .phase(phase)
        .precise(precise)
}

pub unsafe extern "C" fn wheel_input(
    id: i32,
    x: f32,
    y: f32,
    dx: f32,
    dy: f32,
    precise: bool,
    phase: u32,
    flags: u32,
) {
    let event = make_wheel_event(dx, dy, precise, phase, flags, x, y);
    SURFACES.with_borrow_mut(|hosts| {
        if let Some(host) = hosts.get_mut(&id) {
            host.runtime_mut().wheel_event(event);
        }
    });
}

/// Reads the focused field's caret geometry and UTF-16 selection range in one FFI call.
pub unsafe extern "C" fn text_state(
    id: i32,
    caret_x: *mut f32,
    caret_y: *mut f32,
    caret_height: *mut f32,
    sel_start: *mut i32,
    sel_end: *mut i32,
) -> bool {
    SURFACES.with_borrow(|hosts| {
        let Some(host) = hosts.get(&id) else {
            return false;
        };
        let rt = host.runtime();
        let caret = rt.state.caret.get();
        // SAFETY: caller passes valid non-null pointers for the outputs it requests.
        unsafe {
            if !caret_x.is_null() {
                *caret_x = caret[0];
            }
            if !caret_y.is_null() {
                *caret_y = caret[1];
            }
            if !caret_height.is_null() {
                *caret_height = caret[3];
            }
        }
        let Some(edit) = rt
            .state
            .focused
            .get()
            .and_then(|field_id| rt.state.edits.get(&field_id))
        else {
            return false;
        };
        unsafe {
            if !sel_start.is_null() {
                *sel_start = super::utf16_start(edit) as i32;
            }
            if !sel_end.is_null() {
                *sel_end = super::utf16_end(edit) as i32;
            }
        }
        true
    })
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

// What AppKit asks of a surface (`SurfaceOp` in `Surface.swift`), passed as a numeric opcode.
#[repr(i32)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Op {
    Create = 0,
    Dispose = 1,
    Resize = 2,
    Frame = 3,
    Keyboard = 4,
    Glyph = 5,
    Motion = 6,
    Focus = 7,
    Select = 8,
    Scroll = 9,
    Blur = 10,
    Move = 11,
    Down = 12,
    Up = 13,
    RightDown = 14,
    RightUp = 15,
    Leave = 16,
    Cursor = 17,
    Key = 18,
    Paste = 19,
    Replace = 20,
    Mark = 21,
    Commit = 22,
    Unmark = 23,
    Step = 24,
    Click = 25,
}

impl Op {
    pub(super) fn from_code(code: i32) -> Option<Op> {
        Some(match code {
            0 => Op::Create,
            1 => Op::Dispose,
            2 => Op::Resize,
            3 => Op::Frame,
            4 => Op::Keyboard,
            5 => Op::Glyph,
            6 => Op::Motion,
            7 => Op::Focus,
            8 => Op::Select,
            9 => Op::Scroll,
            10 => Op::Blur,
            11 => Op::Move,
            12 => Op::Down,
            13 => Op::Up,
            14 => Op::RightDown,
            15 => Op::RightUp,
            16 => Op::Leave,
            17 => Op::Cursor,
            18 => Op::Key,
            19 => Op::Paste,
            20 => Op::Replace,
            21 => Op::Mark,
            22 => Op::Commit,
            23 => Op::Unmark,
            24 => Op::Step,
            25 => Op::Click,
            _ => return None,
        })
    }

    pub(super) fn control_name(self) -> &'static str {
        match self {
            Op::Focus => "focus",
            Op::Select => "select",
            Op::Scroll => "scroll",
            Op::Blur => "blur",
            _ => "",
        }
    }
}

// `data` is nullable when unused and borrowed for this call. The layer stays alive until Dispose.
pub unsafe extern "C" fn drive(
    id: i32,
    layer: *mut c_void,
    op_code: i32,
    x: f32,
    y: f32,
    scale: f32,
    data: *const c_char,
) -> f64 {
    let Some(op) = Op::from_code(op_code) else {
        eprintln!("Unknown Rune surface op code {op_code}");
        return -1.;
    };
    // The main window is Rune's own, outside the embedded surface map.
    if op == Op::Motion && id == 0 {
        if let Some(handle) = super::MAIN_HANDLE.get() {
            handle.update(move |tree, tx| {
                tree.glass_enabled = y != 0.;
                tree.plays_orbs = true;
                tx.instant();
            });
        }
        return -1.;
    }
    if op == Op::Frame && id == 0 {
        super::draw_main();
        return -1.;
    }
    let data = if data.is_null() {
        ""
    } else {
        unsafe { CStr::from_ptr(data) }.to_str().unwrap_or_default()
    };
    let answer = SURFACES.with_borrow_mut(|hosts| {
        if op == Op::Dispose {
            hosts.remove(&id);
            super::reader::close(id);
            return -1.;
        }
        // Whether the surface's view has the keyboard.
        if op == Op::Keyboard {
            super::reader::focus(id, x != 0.);
            return -1.;
        }
        // The toast is AppKit's, and draws the glyphs this binary carries.
        if op == Op::Glyph {
            if let Ok(svg) = CString::new(super::glyph(data)) {
                // SAFETY: Swift copies the string before it returns.
                unsafe { bark_glyph(svg.as_ptr()) }
            }
            return -1.;
        }
        if op == Op::Create {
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
                LayerHost::from_core_animation_layer_with_options(
                    layer, &spec, tree, (x, y), scale, false, wake,
                    LayerHostOptions::new().transparent(true),
                )
            }
            .expect("Rune Metal surface")
            .with_compositor(super::metal::Metal::default());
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
        if op == Op::Resize {
            host.resize((x, y), scale);
            return -1.;
        }
        if op == Op::Frame {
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
            if frame.drew {
                present_glass(rt);
            }
            let stepped = step_covered(rt, frame.drew, super::reader::listening(id));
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
                super::write_line(&format!("cover-drawn {id}"));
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
            Op::Focus | Op::Select | Op::Scroll | Op::Blur => control(rt, op.control_name(), data),
            Op::Motion => {
                rt.set_system_reduced_motion(x != 0.);
                if rt.state.glass_enabled != (y != 0.) {
                    rt.update(|tree, tx| {
                        tree.glass_enabled = y != 0.;
                        tx.instant();
                    });
                    wake(id);
                }
            }
            Op::RightDown => rt.secondary_down(x, y),
            Op::RightUp => rt.secondary_up(x, y),
            Op::Move => {
                rt.state.pointer = [x, y];
                rt.pointer_move(x, y);
                return cursor_code(rt.cursor());
            }
            // A press, a release or a new frame can change the shape under a still pointer.
            Op::Cursor => return cursor_code(rt.cursor()),
            Op::Down => {
                rt.pointer_down(x, y);
                if rt.take_titlebar_action().is_some() {
                    return 1.;
                }
            }
            Op::Up => rt.pointer_up(x, y),
            Op::Leave => rt.pointer_leave(),
            Op::Replace => {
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
            Op::Mark => {
                let selection = (x >= 0.).then(|| {
                    (
                        byte_at_utf16(data, x as usize),
                        byte_at_utf16(data, y as usize),
                    )
                });
                rt.ime(rune::Ime::Preedit(data.to_owned(), selection, vec![]));
            }
            Op::Commit => rt.ime(rune::Ime::Commit(data.to_owned())),
            Op::Unmark => rt.finish_composition(),
            Op::Paste => rt.paste(data),
            Op::Key => key(rt, data, x as u32),
            Op::Step | Op::Click => {
                rt.state.probe = Some((data.to_owned(), op == Op::Step));
            }
            // Answered before the runtime was lent.
            Op::Create | Op::Dispose | Op::Keyboard | Op::Glyph | Op::Resize | Op::Frame => {}
        }
        -1.
    });
    // What a frame or the keyboard changed for a reader, with the surfaces lent to nobody.
    if matches!(op, Op::Frame | Op::Keyboard) {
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

// Steps a surface that got no drawable (its window covered, or the screen locked: Rune hands none
// out then) while keys wait for a move of the keyboard. Rune lays out and moves the keyboard without
// drawing, so they go where it went: released on a frame that moved nothing, Escape in a palette
// just opened went to the document instead of its field, and the palette stayed open. What changed is
// laid out for a reader as well, who has no need to see the window: Rune does that for its own windows
// alone, and one was read the sheet before the one that is open. Says whether the runtime stepped.
fn step_covered(rt: &mut rune::Runtime<Tree>, drew: bool, read: bool) -> bool {
    if drew {
        return true;
    }
    if !rt.state.held.is_empty() {
        rt.frame(MISSED_RETRY);
        return true;
    }
    let behind = read && rt.needs_commit();
    if behind {
        rt.frame(0.);
    }
    behind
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
        !n.attrs.contains_key("hidden")
            && (n.class(cls::NEW_MENU_LAYER) || n.class(cls::BARK_MENU_LAYER))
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

    #[test]
    fn glass_keeps_each_menu_column_until_its_own_exit() {
        use rune::{Env, Runtime};
        use serde_json::json;
        let mut rt = Runtime::new(
            Tree { surface: 1, glass_enabled: true, ..Tree::default() },
            view,
            (600., 400.),
            Env::new(false, 2.),
        );
        let menu = |id, left| json!({"id":id, "tag":"div", "attrs":{
            "class":"bark-menu", "panel":"1", "material":"glass","materialVariant":"regular","materialFallback":"#ffeecc", "width":"248",
            "height":"80", "absolute":"1", "left":left, "top":"20", "radius":"12"
        }, "children":[]});
        let patch = |nested| {
            let mut put = vec![json!({"id":0, "tag":"root", "attrs":{}, "children":[1]}), menu(1,"10")];
            let mut drop = vec![];
            if nested {
                put[0]["children"] = json!([1, 2]);
                put.push(menu(2,"254"));
            } else {
                drop.push(2);
            }
            serde_json::from_value(json!({"put":put,"drop":drop})).unwrap()
        };
        rt.update(|tree, _| tree.apply(patch(true)));
        rt.frame(0.);
        let panels = rt.state.glass.borrow().clone();
        assert_eq!(panels.len(), 2);
        assert!(panels.iter().all(|p| p.pose(&rt).is_some()));
        assert!(!rt.instances.iter().any(|i| i.params[1] == rune::render::KIND_EFFECT));
        rt.update(|tree, _| tree.receive(patch(false)));
        for _ in 0..100 {
            rt.frame(1. / 120.);
        }
        assert!(panels[0].pose(&rt).is_some());
        assert!(panels[1].pose(&rt).is_none());
    }

    #[test]
    fn glass_tracks_the_drawn_panel_through_its_exit_and_releases_a_docked_sidebar() {
        use rune::{Env, Runtime};
        use serde_json::json;
        for kind in ["palette", "find-bar", "site-popover", "sidebar", "new-menu"] {
            let sidebar = kind == "sidebar";
            let mut rt = Runtime::new(
                Tree {
                    surface: if sidebar { 0 } else { 1 },
                    ..Tree::default()
                },
                view,
                (480., 320.),
                Env::new(false, 2.),
            );
            let patch = |open: bool| {
                let mut attrs = json!({"width":"240","height":"44","radius":"14",
                    "class":kind,"material":"glass","materialVariant":"regular","materialFallback":"#ffeeccf7","absolute":"1","left":"24","top":"16"});
                if kind == "find-bar" {
                    attrs["radius"] = json!("9999");
                } else if kind == "new-menu" {
                    attrs["appearance"] = json!("dark");
                    attrs["panel"] = json!("1");
                    attrs["arrow"] = json!("200 37");
                } else if sidebar {
                    if open {
                        attrs["floating"] = json!("5");
                    } else {
                        attrs.as_object_mut().unwrap().remove("material");
                    }
                } else if kind == "palette" {
                    attrs["surfaceMotion"] = json!("palette");
                    attrs["panel"] = json!("1");
                } else if kind == "site-popover" {
                    attrs["panel"] = json!("1");
                    attrs["pivot"] = json!("0.85 0");
                    attrs["rise"] = json!("14");
                    attrs["fillEnd"] = json!("#ddccaaf7");
                }
                let mut put = vec![json!({"id":0,"tag":"root","attrs":{},"children":[1]})];
                if open || sidebar {
                    put.push(json!({"id":1,"tag":"div","attrs":attrs,"children":[]}));
                } else {
                    put[0]["children"] = json!([]);
                }
                let drop = if open || sidebar { vec![] } else { vec![1] };
                serde_json::from_value(json!({"put":put,"drop":drop})).unwrap()
            };
            rt.update(|tree, _| tree.apply(patch(false)));
            rt.frame(0.);
            assert!(rt.state.glass.borrow().is_empty());
            rt.update(|tree, _| {
                tree.glass_enabled = true;
                tree.receive(patch(true));
            });
            for _ in 0..160 {
                rt.frame(1. / 120.);
                let (rect, radius, alpha) = rt.state.glass.borrow()[0].pose(&rt).unwrap();
                assert_eq!((rect, alpha), rt.presented("1").unwrap());
                let expected = if kind == "find-bar" {
                    rect[3] / 2.
                } else {
                    14. * rect[2] / 240.
                };
                assert!((radius - expected).abs() < 0.002, "{kind}: {radius} vs {expected}");
            }
            assert_eq!(rt.state.glass.borrow()[0].dark, kind == "new-menu");
            if sidebar {
                rt.update(|tree, tx| {
                    tx.instant();
                    tree.floating_left = Some(-100.);
                });
                rt.frame(1. / 120.);
                assert_eq!(rt.state.glass.borrow()[0].pose(&rt).unwrap().0[0], -100.);
            }
            let glass = rt.state.glass.borrow()[0];
            rt.update(|tree, tx| {
                tx.instant();
                tree.glass_enabled = false;
            });
            rt.frame(1. / 120.);
            assert!(glass.pose(&rt).is_none());
            assert!(!rt.instances.iter().any(|i| i.params[1] == rune::render::KIND_EFFECT));
            assert!(rt.instances.iter().any(|i| i.fill[3] == 1.), "{kind}");
            rt.update(|tree, tx| {
                tx.instant();
                tree.glass_enabled = true;
            });
            rt.frame(1. / 120.);
            assert!(glass.pose(&rt).is_some());
            assert!(rt.instances.iter().all(|i| i.fill[3] == 0.), "{kind}");
            rt.update(|tree, _| tree.receive(patch(false)));
            rt.frame(1. / 120.);
            if !sidebar {
                assert!(glass.pose(&rt).is_some());
                for _ in 0..100 {
                    rt.frame(1. / 120.);
                }
            }
            assert!(glass.pose(&rt).is_none());
        }
    }

    // The palette mounts its field and asks for the keyboard in one go, and an Escape pressed
    // before the next frame is the field's, which closes the palette, not the document's.
    #[test]
    fn an_op_is_read_by_its_code_and_an_unknown_one_is_refused() {
        for (code, op) in [
            (0, Op::Create),
            (14, Op::RightDown),
            (25, Op::Click),
        ] {
            assert_eq!(Op::from_code(code), Some(op));
        }
        assert_eq!(Op::from_code(-1), None);
        assert_eq!(Op::from_code(99), None);
    }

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
        assert!(!step_covered(&mut rt, false, false), "nothing waits: no step");
        assert!(!rt.state.edits[&1].focused);
        key(&mut rt, "Escape", 0);
        assert!(step_covered(&mut rt, false, false));
        assert!(rt.state.edits[&1].focused);
        release(&mut rt);
        rt.frame(1. / 60.);
        assert_eq!(*rt.state.values.borrow(), ["keydown 1 Escape"]);
    }

    #[test]
    fn a_covered_surface_is_read_as_it_is_now() {
        use rune::{Env, Runtime};
        let sheet = |label: &str| {
            let put = serde_json::json!([
                {"id":0,"tag":"root","attrs":{},"children":[1]},
                {"id":1,"tag":"div","children":[],"attrs":{"role":"button","label":label,"events":"click",
                    "width":"200","height":"24"}},
            ]);
            super::super::Patch { put: serde_json::from_value(put).unwrap(), drop: vec![] }
        };
        let mut tree = Tree::default();
        tree.apply(sheet("Site Controls"));
        let mut rt = Runtime::new(tree, view, (320., 240.), Env::new(false, 2.));
        rt.frame(1. / 60.);
        let mut link = rune::AccessibilityLink::new();
        link.activate();
        let mut read = |rt: &mut Runtime<Tree>| {
            let update = link.service(rt, "")?;
            update.nodes.iter().find_map(|(_, node)| node.label().map(str::to_owned))
        };
        assert_eq!(read(&mut rt).as_deref(), Some("Site Controls"));
        rt.update(|tree, _| tree.apply(sheet("Settings")));
        assert!(!step_covered(&mut rt, false, false), "nobody reads it: no step");
        assert!(step_covered(&mut rt, false, true));
        assert_eq!(read(&mut rt).as_deref(), Some("Settings"));
        assert!(!step_covered(&mut rt, false, true), "nothing new: no step");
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
        let trackpad = make_wheel_event(-3.5, 12., true, 1, 2, 40., 60.);
        assert_eq!((trackpad.dx, trackpad.dy), (-3.5, 12.));
        assert_eq!((trackpad.x, trackpad.y), (40., 60.));
        assert!(trackpad.precise && trackpad.mods.shift && !trackpad.mods.cmd);
        assert_eq!(trackpad.phase, GesturePhase::Began);
        // A notched wheel counts lines, and reports no phases.
        let mouse = make_wheel_event(1., -2., false, 0, 0, 0., 0.);
        assert_eq!((mouse.dx, mouse.dy), (LINE_POINTS, -2. * LINE_POINTS));
        assert!(!mouse.precise);
        assert_eq!(mouse.phase, GesturePhase::Moved);
        // The lift at the end of a gesture carries no delta.
        assert_eq!(
            make_wheel_event(0., 0., true, 2, 0, 0., 0.).phase,
            GesturePhase::Ended
        );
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
