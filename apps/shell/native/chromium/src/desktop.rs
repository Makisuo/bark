//! Windowed CEF on Win32 and X11. Each page owns a hidden child until the host
//! stacks it. The shell can place it before Chromium finishes creating it.
use super::*;

use std::sync::{OnceLock, mpsc};
struct Task {
    due: Instant,
    context: usize,
    work: extern "C" fn(*mut c_void),
}
static MAIN: OnceLock<std::thread::ThreadId> = OnceLock::new();
static QUEUE: OnceLock<mpsc::Sender<Task>> = OnceLock::new();

pub(super) fn on_main_thread() -> bool {
    MAIN.get() == Some(&std::thread::current().id())
}

/// CEF can schedule from any thread. Only the Rune event thread executes callbacks.
pub fn install(post: impl Fn(Box<dyn FnOnce() + Send>) + Send + 'static) {
    MAIN.set(std::thread::current().id())
        .expect("one Rune event loop");
    let (send, receive) = mpsc::channel::<Task>();
    QUEUE.set(send).expect("one CEF timer");
    std::thread::spawn(move || {
        let mut pending = Vec::<Task>::new();
        loop {
            pending.sort_by_key(|task| std::cmp::Reverse(task.due));
            let next = match pending.last() {
                Some(task) => {
                    receive.recv_timeout(task.due.saturating_duration_since(Instant::now()))
                }
                None => receive
                    .recv()
                    .map_err(|_| mpsc::RecvTimeoutError::Disconnected),
            };
            match next {
                Ok(task) => pending.push(task),
                Err(mpsc::RecvTimeoutError::Disconnected) => return,
                Err(mpsc::RecvTimeoutError::Timeout) => (),
            }
            while pending
                .last()
                .is_some_and(|task| task.due <= Instant::now())
            {
                let task = pending.pop().unwrap();
                post(Box::new(move || {
                    assert!(on_main_thread());
                    (task.work)(task.context as *mut c_void)
                }));
            }
        }
    });
}

pub(super) fn dispatch(delay: i64, context: *mut c_void, work: extern "C" fn(*mut c_void)) {
    let due = Instant::now() + Duration::from_millis(delay.max(0) as u64);
    QUEUE
        .get()
        .expect("installed CEF timer")
        .send(Task {
            due,
            context: context as usize,
            work,
        })
        .expect("CEF timer stopped");
}

#[cfg(target_os = "windows")]
thread_local! {static SANDBOX:Cell<*mut c_void>=const{Cell::new(std::ptr::null_mut())};}
#[cfg(target_os = "windows")]
pub fn bootstrap(info: *mut c_void) {
    SANDBOX.set(info)
}
#[cfg(target_os = "windows")]
pub(super) fn sandbox_info() -> *mut c_void {
    SANDBOX.get()
}

pub(super) fn platform_settings() -> Option<Settings> {
    // Let CEF select the same executable for every subprocess. Never silently
    // retry without isolation when the OS cannot create a sandbox.
    #[cfg(target_os = "windows")]
    if sandbox_info().is_null() {
        return None;
    }
    Some(Settings {
        no_sandbox: 0,
        ..Default::default()
    })
}
pub(super) fn shutdown_work() {
    do_message_loop_work()
}
pub(super) fn load() -> bool {
    // The loader links libcef directly on these targets.
    static READY: OnceLock<bool> = OnceLock::new();
    *READY.get_or_init(|| !api_hash(sys::CEF_API_VERSION_LAST, 0).is_null())
}
pub(super) fn described(_: &str) -> bool {
    true
}
// External protocol handlers require a named application and user consent.
pub(super) fn app_for(url: &str) -> Option<String> {
    if url.chars().any(char::is_control) {
        return None;
    }
    let (scheme, _) = url.split_once(':')?;
    let name = match scheme {
        "mailto" => "Default mail app",
        "tel" | "sms" => "Default calling or messaging app",
        "geo" => "Default maps app",
        "webcal" => "Default calendar app",
        _ => return None,
    };
    Some(name.into())
}

pub(super) fn container() -> *mut c_void {
    bark_desktop::container() as *mut c_void
}
pub(super) fn teardown(view: View) {
    bark_desktop::hide(view.as_ptr() as usize)
}
/// Takes the view of a browser kept for its downloads (`parked`) off screen: it is not torn down, which
/// would end the browser and its downloads with it.
pub(super) fn hide_parked(view: View) {
    bark_desktop::hide(view.as_ptr() as usize)
}
/// Gives back the container of the page `id`, once: `into_raw` consumes the `Container` that held it.
pub(super) fn release(id: i64, container: Container) {
    let view = container.into_raw() as usize;
    CONTAINERS.with_borrow_mut(|containers| {
        if containers.get(&view) == Some(&id) {
            containers.remove(&view);
        }
    });
    bark_desktop::remove(id, view)
}

thread_local! {
    /// Each page's container, by its window, for the page a person pressed on (`pressed`).
    static CONTAINERS: RefCell<HashMap<usize, i64>> = RefCell::default();
    /// Whether the system says a person's presses, once asked (on the first page).
    static HEARING: Cell<Option<bool>> = const { Cell::new(None) };
}

/// Whether the shell will hear a person's presses on the pages. Without them it answers no link click, so
/// the link script, which would take those clicks from the engine, is left out (`install_isolated`).
pub fn hears_presses() -> bool {
    HEARING.get().unwrap_or(true)
}

/// Says that a person pressed on the page whose container holds the window pressed (`Pressed`): the
/// shell answers a page's link clicks only after one.
fn pressed(chain: &[usize], keys: bark_desktop::PressKeys) {
    let Some(id) =
        CONTAINERS.with_borrow(|containers| chain.iter().find_map(|w| containers.get(w).copied()))
    else {
        return;
    };
    emit(
        "Pressed",
        id,
        json!({ "shift": keys.shift, "alt": keys.alt, "meta": keys.meta, "ctrl": keys.ctrl }),
    );
}
pub(super) fn created(id: i64, browser: &Browser) {
    let Some(host) = browser.host() else { return };
    let handle = host.window_handle();
    #[cfg(target_os = "windows")]
    let handle = handle.0;
    bark_desktop::created(id, handle as usize);
}

// A page's own windows (`popups.rs`), which Swift makes on macOS (`Popups.swift`): on Windows, top-level
// windows the main window owns (`bark_desktop::popup`). Linux has none yet: there they open as tabs
// (`popups::wants_window`). Each is named by its token here, as Swift names them.
#[cfg(target_os = "windows")]
thread_local! { static POPUP_WINDOWS: RefCell<HashMap<i64, usize>> = RefCell::default(); }

#[cfg(target_os = "windows")]
pub(super) unsafe fn bark_chromium_popup(
    token: i64,
    width: f64,
    height: f64,
    closed: extern "C" fn(i64),
) -> *mut c_void {
    let window = bark_desktop::popup(width, height, move || closed(token));
    if window != 0 {
        POPUP_WINDOWS.with_borrow_mut(|windows| windows.insert(token, window));
    }
    window as *mut c_void
}
#[cfg(target_os = "windows")]
pub(super) unsafe fn bark_chromium_popup_release(token: i64, view: *mut c_void) {
    POPUP_WINDOWS.with_borrow_mut(|windows| windows.remove(&token));
    bark_desktop::popup_close(view as usize)
}
#[cfg(target_os = "windows")]
pub(super) unsafe fn bark_chromium_popup_title(token: i64, title: *const c_char) {
    // SAFETY: the caller's NUL-terminated string, which lives through the call.
    let title = unsafe { CStr::from_ptr(title) }.to_string_lossy();
    if let Some(window) = POPUP_WINDOWS.with_borrow(|windows| windows.get(&token).copied()) {
        bark_desktop::popup_title(window, &title)
    }
}
#[cfg(target_os = "windows")]
pub(super) unsafe fn bark_chromium_popup_fullscreen(token: i64, value: bool) {
    if let Some(window) = POPUP_WINDOWS.with_borrow(|windows| windows.get(&token).copied()) {
        bark_desktop::popup_fullscreen(window, value)
    }
}
#[cfg(target_os = "linux")]
pub(super) unsafe fn bark_chromium_popup(
    _: i64,
    _: f64,
    _: f64,
    _: extern "C" fn(i64),
) -> *mut c_void {
    std::ptr::null_mut()
}
#[cfg(target_os = "linux")]
pub(super) unsafe fn bark_chromium_popup_release(_: i64, _: *mut c_void) {}
#[cfg(target_os = "linux")]
pub(super) unsafe fn bark_chromium_popup_title(_: i64, _: *const c_char) {}
#[cfg(target_os = "linux")]
pub(super) unsafe fn bark_chromium_popup_fullscreen(_: i64, _: bool) {}

/// Only tagged page traffic can reach CEF. Window and UI commands stay with Rune.
pub fn command(cmd: &Value) {
    if cmd["engine"] != "chromium" {
        return;
    }
    let envelope = match command::decode_value(cmd.clone()) {
        Ok(envelope) => envelope,
        Err(error) => return refuse(&error),
    };
    let id = envelope.id;
    let mut view = std::ptr::null_mut();
    match cmd["op"].as_str() {
        Some("create") => {
            view = container();
            if !view.is_null() {
                bark_desktop::register(id, view as usize);
                CONTAINERS.with_borrow_mut(|containers| containers.insert(view as usize, id));
                // The main window is attached before any page is made.
                if HEARING.get().is_none() {
                    HEARING.set(Some(bark_desktop::on_press(pressed)));
                }
            }
        }
        Some("bounds" | "visible") => {
            bark_desktop::change(id, cmd);
            return;
        }
        Some("background" | "radius") => return,
        _ => (),
    }
    apply(envelope, view);
    beat();
}

/// X11 input and configure notifications reach CEF through the GLib main
/// context. Rune's X11 loop does not iterate it for us.
#[cfg(target_os = "linux")]
pub(super) fn drain_events() {
    #[link(name = "libglib-2.0.so.0", kind = "dylib", modifiers = "+verbatim")]
    unsafe extern "C" {
        fn g_main_context_iteration(context: *mut c_void, block: i32) -> i32;
    }
    for _ in 0..32 {
        // SAFETY: null selects the default context on the browser UI thread. Never block Rune.
        if unsafe { g_main_context_iteration(std::ptr::null_mut(), 0) } == 0 {
            break;
        }
    }
}

#[cfg(target_os = "linux")]
type NativeEvent = sys::XEvent;
#[cfg(target_os = "windows")]
type NativeEvent = sys::MSG;

/// A key of a page's as the action registry names it, with its modifiers, or `None` for one no shortcut uses.
fn page_key(event: &KeyEvent) -> Option<(String, bool, bool, bool)> {
    let key = match event.windows_key_code {
        8 => "Backspace".into(),
        9 => "Tab".into(),
        27 => "Escape".into(),
        37 => "ArrowLeft".into(),
        38 => "ArrowUp".into(),
        39 => "ArrowRight".into(),
        40 => "ArrowDown".into(),
        186 => ";".into(),
        187 => "=".into(),
        189 => "-".into(),
        188 => ",".into(),
        190 => ".".into(),
        191 => "/".into(),
        192 => "`".into(),
        219 => "[".into(),
        220 => "\\".into(),
        221 => "]".into(),
        222 => "'".into(),
        n @ (48..=57 | 65..=90) => char::from(n as u8).to_string(),
        _ => return None,
    };
    use sys::cef_event_flags_t as Flags;
    let flags = event.modifiers;
    Some((
        key,
        flags & Flags::CEF_EVENTFLAG_CONTROL_DOWN.0 as u32 != 0,
        flags & Flags::CEF_EVENTFLAG_SHIFT_DOWN.0 as u32 != 0,
        flags & Flags::CEF_EVENTFLAG_ALT_DOWN.0 as u32 != 0,
    ))
}

// A page's key meets Bark twice: before the page sees it (`OnPreKeyEvent`), where Bark takes its own
// (Prefer Bark), and after the page left it unused (`OnKeyEvent`), where Bark runs what it let the page
// have first (Prefer Websites, Use Both). So ⌘F finds in Google Docs and ⌘P opens VS Code's quick open.
wrap_keyboard_handler! {
    struct PageKeys;
    impl KeyboardHandler {
        fn on_pre_key_event(&self, _browser:Option<&mut Browser>,event:Option<&KeyEvent>,_native:Option<&mut NativeEvent>,_shortcut:Option<&mut i32>)->i32 {
            let Some(event)=event.filter(|e|e.type_==KeyEventType::RAWKEYDOWN) else {return 0};
            let Some((key, ctrl, shift, alt)) = page_key(event) else {return 0};
            let repeat = event.modifiers & sys::cef_event_flags_t::CEF_EVENTFLAG_IS_REPEAT.0 as u32 != 0;
            bark_desktop::shortcut_at(bark_desktop::Phase::BeforePage, &key, ctrl, shift, alt, repeat).into()
        }
        fn on_key_event(&self, _browser:Option<&mut Browser>,event:Option<&KeyEvent>,_native:Option<&mut NativeEvent>)->i32 {
            let Some(event)=event.filter(|e|e.type_==KeyEventType::RAWKEYDOWN) else {return 0};
            let Some((key, ctrl, shift, alt)) = page_key(event) else {return 0};
            bark_desktop::shortcut_at(bark_desktop::Phase::AfterPage, &key, ctrl, shift, alt, false).into()
        }
    }
}
pub(super) fn keyboard() -> KeyboardHandler {
    PageKeys::new()
}

/// CEF downloads a site's icon without cookies. A late reply cannot replace
/// the icon of a different document that now occupies the same tab.
pub(super) fn favicon(browser: Option<&mut Browser>, urls: Option<&mut CefStringList>) {
    let Some(browser) = browser else { return };
    let Some(id) = shown_page(Some(browser)) else {
        return;
    };
    let Some(commits) = with(|state| state.pages.get(&id).map(|p| p.commits)).flatten() else {
        return;
    };
    let Some(host) = browser.host() else { return };
    let Some(urls) = urls else { return };
    // CEF requires writable string storage. Default represents a null pointer.
    let mut url = CefString::from("");
    if <*mut sys::cef_string_utf16_t>::from(&mut url).is_null() {
        return;
    }
    if string_list_value(Some(urls), 0, Some(&mut url)) != 1 {
        return;
    }
    let address = text(&url);
    if !address.starts_with("https://")
        && !address.starts_with("http://")
        && !address.starts_with("data:image/")
    {
        return;
    }
    let mut callback = Icon::new(id, commits);
    host.download_image(Some(&url), 1, 128, 0, Some(&mut callback));
}
wrap_download_image_callback! {
    struct Icon { id: i64, commits: u64, }
    impl DownloadImageCallback {
        fn on_download_image_finished(&self, _url: Option<&CefString>, _status: i32, image: Option<&mut Image>) {
            use base64::Engine as _;
            let current = with(|state| state.pages.get(&self.id).map(|p| p.commits)).flatten();
            if current != Some(self.commits) {
                return;
            }
            let (mut width, mut height) = (0, 0);
            let Some(png) = image.and_then(|image| image.as_png(1., 1, Some(&mut width), Some(&mut height))) else {
                return;
            };
            if png.size() > 1024 * 1024 {
                return;
            }
            let mut bytes = vec![0; png.size()];
            png.data(Some(&mut bytes), 0);
            let icon = format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes));
            emit("Favicon", self.id, json!({"icon": icon}));
        }
    }
}
