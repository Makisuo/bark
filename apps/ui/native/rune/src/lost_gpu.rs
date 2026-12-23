//! A surface whose command buffers macOS refuses, as it does to one it blames for a hang
//! (`kIOGPUCommandBufferCallbackErrorSubmissionsIgnored`): each ends in an error, and the event it was to
//! signal never comes. No graphics card is hung for this. The class of Metal's command buffers is told to
//! say so of those this test's thread commits to a queue it has turned down, and to leave out their signals.
use super::{AppSpec, FAMILIES, Tree, view};
use rune::embed::LayerHost;
use serde_json::json;
use std::cell::{Cell, RefCell};
use std::collections::HashSet;
use std::ffi::{CStr, c_char, c_void};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

type Id = *mut c_void;
type Sel = *const c_void;
type Act = unsafe extern "C" fn(Id, Sel);
type Status = unsafe extern "C" fn(Id, Sel) -> usize;
type Signal = unsafe extern "C" fn(Id, Sel, Id, u64);

/// `MTLCommandBufferStatus`.
const COMPLETED: usize = 4;
const FAILED: usize = 5;

#[link(name = "objc")]
unsafe extern "C" {
    fn objc_getClass(name: *const c_char) -> Id;
    fn object_getClass(object: Id) -> Id;
    fn sel_registerName(name: *const c_char) -> Sel;
    fn class_getInstanceMethod(class: Id, sel: Sel) -> Id;
    fn method_getImplementation(method: Id) -> *const c_void;
    fn method_getTypeEncoding(method: Id) -> *const c_char;
    fn class_replaceMethod(class: Id, sel: Sel, act: *const c_void, types: *const c_char) -> *const c_void;
    fn objc_msgSend();
    fn objc_retain(object: Id) -> Id;
}

#[link(name = "Metal", kind = "framework")]
unsafe extern "C" {
    fn MTLCreateSystemDefaultDevice() -> Id;
}

thread_local! {
    /// The queues this thread committed to, and those of them turned down.
    static QUEUES: RefCell<HashSet<usize>> = RefCell::default();
    static REFUSED: RefCell<HashSet<usize>> = RefCell::default();
    static TURNED_DOWN: Cell<usize> = const { Cell::new(0) };
}

/// The buffers that failed. They are kept, so no other has the address of one.
static FAILURES: Mutex<Vec<usize>> = Mutex::new(Vec::new());
static REAL: OnceLock<[usize; 3]> = OnceLock::new();

/// Asks `object` for an object.
fn ask(object: Id, name: &CStr) -> Id {
    // SAFETY: every use names a method of the object's that takes nothing and returns an object or null.
    unsafe {
        let send: unsafe extern "C" fn(Id, Sel) -> Id = std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
        send(object, sel_registerName(name.as_ptr()))
    }
}

/// Whether this thread's queue of `buffer` is one turned down.
fn refused(buffer: Id) -> bool {
    let queue = ask(buffer, c"commandQueue") as usize;
    REFUSED.with_borrow(|refused| refused.contains(&queue))
}

unsafe extern "C" fn commit(buffer: Id, sel: Sel) {
    if refused(buffer) {
        TURNED_DOWN.set(TURNED_DOWN.get() + 1);
        // SAFETY: a live command buffer, kept for the rest of the process. What it drew into goes as it ends.
        FAILURES.lock().unwrap().push(unsafe { objc_retain(buffer) } as usize);
    } else {
        QUEUES.with_borrow_mut(|queues| queues.insert(ask(buffer, c"commandQueue") as usize));
    }
    // SAFETY: Metal's own `commit`, with what it was called with.
    unsafe { std::mem::transmute::<usize, Act>(REAL.get().unwrap()[0])(buffer, sel) }
}

unsafe extern "C" fn status(buffer: Id, sel: Sel) -> usize {
    // SAFETY: as in `commit`.
    let status = unsafe { std::mem::transmute::<usize, Status>(REAL.get().unwrap()[1])(buffer, sel) };
    let failed = status == COMPLETED && FAILURES.lock().unwrap().contains(&(buffer as usize));
    if failed { FAILED } else { status }
}

unsafe extern "C" fn signal(buffer: Id, sel: Sel, event: Id, value: u64) {
    if !refused(buffer) {
        // SAFETY: as in `commit`.
        unsafe { std::mem::transmute::<usize, Signal>(REAL.get().unwrap()[2])(buffer, sel, event, value) }
    }
}

/// The three above in the class of this Mac's command buffers, until this goes. Other threads' go through.
struct StandIn {
    class: Id,
    methods: [(Sel, Id); 3],
}

impl StandIn {
    fn new() -> StandIn {
        // SAFETY: the class is read off a live command buffer.
        let (class, methods) = unsafe {
            let class = object_getClass(ask(ask(MTLCreateSystemDefaultDevice(), c"newCommandQueue"), c"commandBuffer"));
            let methods = [c"commit", c"status", c"encodeSignalEvent:value:"].map(|name| {
                let sel = sel_registerName(name.as_ptr());
                (sel, class_getInstanceMethod(class, sel))
            });
            (class, methods)
        };
        // SAFETY: a live method of the class.
        REAL.set(methods.map(|(_, method)| unsafe { method_getImplementation(method) } as usize)).expect("put in once");
        let stand_in = StandIn { class, methods };
        stand_in.put([commit as *const c_void, status as *const c_void, signal as *const c_void]);
        stand_in
    }

    fn put(&self, acts: [*const c_void; 3]) {
        for ((sel, method), act) in self.methods.into_iter().zip(acts) {
            // SAFETY: each takes and returns what the method it replaces does, or is Metal's own.
            unsafe { class_replaceMethod(self.class, sel, act, method_getTypeEncoding(method)) };
        }
    }
}

impl Drop for StandIn {
    fn drop(&mut self) {
        self.put(REAL.get().unwrap().map(|real| real as *const c_void));
    }
}

/// A surface with a theme's texture, which is drawn with buffers and pipelines of Bark's own.
/// `glass` presents it as a surface with glass is, in step with AppKit's views (`Surface.swift`).
fn surface(glass: bool) -> LayerHost<Tree> {
    let mut tree = Tree { surface: 1, ..Tree::default() };
    let look = json!({"class": "app", "width": "100%", "height": "100%", "texture": "mesh", "fill": "#ff8a5c",
        "middle": "#c04b8f", "end": "#3b2a8c", "scheme": "dark", "grain": "0"});
    let patch = json!({"put": [
        {"id": 0, "tag": "root", "attrs": {}, "children": [1]},
        {"id": 1, "tag": "div", "attrs": look, "children": []}
    ], "drop": []});
    tree.apply(serde_json::from_value(patch).unwrap());
    host(tree, glass)
}

/// `tree` on a layer in no window.
pub(super) fn host(tree: Tree, glass: bool) -> LayerHost<Tree> {
    let mut spec = AppSpec::new("Bark surface", (240., 160.), Tree::default, view);
    spec.families = FAMILIES;
    // SAFETY: a layer nobody lets go, in no window, on the thread that draws it.
    unsafe {
        let layer = ask(objc_getClass(c"CAMetalLayer".as_ptr()), c"new");
        let set: unsafe extern "C" fn(Id, Sel, bool) = std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
        set(layer, sel_registerName(c"setPresentsWithTransaction:".as_ptr()), glass);
        LayerHost::from_core_animation_layer(layer, &spec, tree, (240., 160.), 2., false, Arc::new(|| {}))
    }
    .expect("a Metal surface")
    .with_compositor(super::metal::Metal::default())
}

/// Draws until `enough` frames did, or for as long as they would take if each were waited for. How many did,
/// and how long each call took.
fn draw(host: &mut LayerHost<Tree>, enough: usize) -> (usize, Vec<Duration>) {
    let began = Instant::now();
    let (mut drawn, mut calls) = (0, Vec::new());
    while drawn < enough && began.elapsed() < Duration::from_secs(enough as u64) {
        host.runtime_mut().invalidate();
        let call = Instant::now();
        drawn += usize::from(host.frame().drew);
        calls.push(call.elapsed());
        std::thread::sleep(Duration::from_millis(4));
    }
    (drawn, calls)
}

/// How long Rune waits for a frame it presents in a transaction.
const WAIT: Duration = Duration::from_millis(950);

/// Turns down the queue of a surface that draws. How many of the next thirty frames were waited for.
fn held(glass: bool) -> usize {
    let mut host = surface(glass);
    assert_eq!(draw(&mut host, 8).0, 8, "a surface draws");
    assert!(host.runtime_mut().instances.iter().any(super::texture::marked), "with Bark's own texture");

    REFUSED.set(QUEUES.take());
    TURNED_DOWN.set(0);
    let (drawn, calls) = draw(&mut host, 30);
    assert!(TURNED_DOWN.get() > 0, "nothing was refused");
    let refused = REFUSED.take();
    let anew = QUEUES.take().into_iter().any(|queue| !refused.contains(&queue));
    let held = calls.iter().filter(|call| **call > WAIT).count();
    assert!(drawn == 30 && anew, "{drawn} drawn, {held} held the window, a new queue: {anew}");
    held
}

#[test]
fn a_surface_whose_frames_macos_refuses_neither_waits_for_them_nor_stays_dark() {
    let _stand_in = StandIn::new();
    // Rune waits a second for a frame AppKit is to show in step with its views. Only the first: it begins anew.
    // A busy machine may hold up another by itself, and each was waited for before.
    for (glass, waits) in [(false, 0), (true, 1)] {
        let held = held(glass);
        assert!(held <= waits + 2, "{held} of 30 frames held the window, glass: {glass}");
    }
}
