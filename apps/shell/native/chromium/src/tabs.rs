//! Bark's pages as Chrome's own tabs, in a build of CEF with Bark's patch (`docs/chromium-embedder.md`).
//!
//! A page made Chrome style with a parent view is a tab of a Chrome window that is the parent's
//! window, so Chrome's extensions see it as they see a tab of Chrome's: in `tabs.query`, in a window,
//! active when it shows. Past CEF's own API the patch gives a tab's id, a click on an extension's
//! toolbar button and what the button shows, with the tab's id (`cef/libcef/browser/chrome/bark/bark_api.mm`). Stock CEF
//! has none of it: there, pages stay Alloy style and extensions are run as `extensions.rs` says.

use cef::*;
use serde_json::Value;
use std::{
    cell::RefCell,
    collections::HashMap,
    ffi::{CStr, CString, c_char, c_int, c_void},
    sync::OnceLock,
};

#[cfg(not(target_os = "windows"))]
const RTLD_LAZY: c_int = 0x1;
#[cfg(target_os = "macos")]
const RTLD_NOLOAD: c_int = 0x10;
#[cfg(target_os = "linux")]
const RTLD_NOLOAD: c_int = 0x4;

#[cfg(not(target_os = "windows"))]
unsafe extern "C" {
    fn dlopen(path: *const c_char, mode: c_int) -> *mut c_void;
    fn dlsym(handle: *mut c_void, name: *const c_char) -> *mut c_void;
}
#[cfg(target_os = "windows")]
#[link(name = "kernel32")]
unsafe extern "system" {
    fn GetModuleHandleW(name: *const u16) -> *mut c_void;
    fn GetProcAddress(module: *mut c_void, name: *const c_char) -> *mut c_void;
}

/// The CEF library this process already loaded, which has the patch's functions if it was built with it.
#[cfg(target_os = "macos")]
fn library() -> Option<*mut c_void> {
    let path = crate::framework()?.join("Chromium Embedded Framework");
    let path = CString::new(path.to_string_lossy().as_bytes()).ok()?;
    // SAFETY: the path is a C string; RTLD_NOLOAD only finds the framework already loaded.
    let handle = unsafe { dlopen(path.as_ptr(), RTLD_LAZY | RTLD_NOLOAD) };
    (!handle.is_null()).then_some(handle)
}
#[cfg(target_os = "linux")]
fn library() -> Option<*mut c_void> {
    // SAFETY: a C string; RTLD_NOLOAD only finds the library already loaded.
    let handle = unsafe { dlopen(c"libcef.so".as_ptr(), RTLD_LAZY | RTLD_NOLOAD) };
    (!handle.is_null()).then_some(handle)
}
#[cfg(target_os = "windows")]
fn library() -> Option<*mut c_void> {
    let name: Vec<u16> = "libcef.dll".encode_utf16().chain([0]).collect();
    // SAFETY: a NUL-terminated name; the module is only looked up, never loaded.
    let handle = unsafe { GetModuleHandleW(name.as_ptr()) };
    (!handle.is_null()).then_some(handle)
}

/// The function `name` of the library `handle`, if it has it.
fn symbol(handle: *mut c_void, name: &CStr) -> Option<*mut c_void> {
    // SAFETY: a handle `library` gave, and a C string.
    #[cfg(not(target_os = "windows"))]
    let symbol = unsafe { dlsym(handle, name.as_ptr()) };
    // SAFETY: a module `library` found, and a C string.
    #[cfg(target_os = "windows")]
    let symbol = unsafe { GetProcAddress(handle, name.as_ptr()) };
    (!symbol.is_null()).then_some(symbol)
}

/// Whether Chromium `major` brings a match it found into view itself, as Chromium 160 does and 158 does not.
fn scrolls_to_match(major: c_int) -> bool {
    major >= 160
}

/// Whether the Chromium that runs does: the `cef` crate may be for an older one, and Bark's own scroll after
/// Chromium's would go past the match.
pub(crate) fn brings_match_into_view() -> bool {
    static BRINGS: OnceLock<bool> = OnceLock::new();
    *BRINGS.get_or_init(|| {
        let Some(version) = library().and_then(|handle| symbol(handle, c"cef_version_info")) else {
            return false;
        };
        // SAFETY: CEF's own function of this signature (`cef_version_info.h`).
        let version =
            unsafe { std::mem::transmute::<*mut c_void, extern "C" fn(c_int) -> c_int>(version) };
        // CHROME_VERSION_MAJOR.
        scrolls_to_match(version(4))
    })
}

type Changed = extern "C" fn(extension: *const c_char, browser: c_int);
type RunAction = extern "C" fn(c_int, *const c_char, *mut *mut c_char) -> c_int;
type ActionState = extern "C" fn(c_int, *const c_char) -> *mut c_char;
type WatchActions = extern "C" fn(c_int, Changed);
type HoldAwake = extern "C" fn(browser: c_int, held: c_int) -> c_int;
type Free = extern "C" fn(*mut c_char);
type Answered = extern "C" fn(serial: i64, listed: *const c_char, error: *const c_char);
type AskExtensions =
    extern "C" fn(*mut sys::_cef_request_context_t, *const c_char, i64, Answered) -> c_int;

struct Api {
    run_action: RunAction,
    action_state: ActionState,
    watch_actions: WatchActions,
    free: Free,
    /// `bark_cef_extensions`, which a build of the patch before it has not got.
    extensions: Option<AskExtensions>,
    /// `bark_cef_hold_awake`, of a build whose freezing asks Bark first (`cef-tab-freezing.patch`).
    hold_awake: Option<HoldAwake>,
}

/// The patch's entry points, once the framework is loaded; `None` in stock CEF.
fn api() -> Option<&'static Api> {
    static API: OnceLock<Option<Api>> = OnceLock::new();
    API.get_or_init(|| {
        let handle = library()?;
        let find = |name: &CStr| symbol(handle, name);
        // SAFETY: each symbol is the patch's function of the signature `bark_api.mm` gives it.
        unsafe {
            Some(Api {
                run_action: std::mem::transmute::<*mut c_void, RunAction>(find(
                    c"bark_cef_run_action",
                )?),
                action_state: std::mem::transmute::<*mut c_void, ActionState>(find(
                    c"bark_cef_action_state",
                )?),
                watch_actions: std::mem::transmute::<*mut c_void, WatchActions>(find(
                    c"bark_cef_watch_actions",
                )?),
                free: std::mem::transmute::<*mut c_void, Free>(find(c"bark_cef_free")?),
                extensions: find(c"bark_cef_extensions")
                    .map(|symbol| std::mem::transmute::<*mut c_void, AskExtensions>(symbol)),
                hold_awake: find(c"bark_cef_hold_awake")
                    .map(|symbol| std::mem::transmute::<*mut c_void, HoldAwake>(symbol)),
            })
        }
    })
    .as_ref()
}

/// Whether pages are Chrome's tabs: the framework has Bark's patch.
pub(crate) fn available() -> bool {
    api().is_some()
}

/// Whether the framework can keep a page from freezing for Bark, which it must before any may freeze.
pub(crate) fn can_hold_awake() -> bool {
    api().is_some_and(|api| api.hold_awake.is_some())
}

/// Has Chromium keep the page of browser `browser` awake, or lets it freeze the page while it is hidden.
/// Without freezing every page is awake, and this does nothing.
pub(crate) fn hold_awake(browser: i32, held: bool) {
    if let Some(hold) = api().and_then(|api| api.hold_awake) {
        hold(browser, held.into());
    }
}

/// The string the patch gave, freed.
fn take(api: &Api, value: *mut c_char) -> Option<String> {
    if value.is_null() {
        return None;
    }
    // SAFETY: a C string the patch made, freed once read.
    let text = unsafe { CStr::from_ptr(value) }
        .to_string_lossy()
        .into_owned();
    (api.free)(value);
    Some(text)
}

/// What a click on an extension's toolbar button does once Chrome has run it.
pub(crate) enum Clicked {
    /// The extension was told (`action.onClicked`), or the button is off for the tab.
    Done,
    /// The extension's popup is to show, at this address.
    Popup(String),
    /// The extension's side panel is to open or close.
    SidePanel,
}

/// Clicks `extension`'s toolbar button over the tab of browser `browser`, as Chrome's toolbar does: the
/// extension is given the tab (`activeTab`) and, with no popup, told of the click. `None` with no
/// such tab or extension, or no patch.
pub(crate) fn run_action(browser: i32, extension: &str) -> Option<Clicked> {
    let api = api()?;
    let extension = CString::new(extension).ok()?;
    let mut popup: *mut c_char = std::ptr::null_mut();
    let result = (api.run_action)(browser, extension.as_ptr(), &mut popup);
    let popup = take(api, popup);
    match result {
        0 => Some(Clicked::Done),
        1 => popup.map(Clicked::Popup),
        2 => Some(Clicked::SidePanel),
        _ => None,
    }
}

/// What `extension`'s toolbar button shows over the tab of browser `browser`, as the patch's JSON.
pub(crate) fn action_state(browser: i32, extension: &str) -> Option<serde_json::Value> {
    let api = api()?;
    let extension = CString::new(extension).ok()?;
    let state = take(api, (api.action_state)(browser, extension.as_ptr()))?;
    serde_json::from_str(&state).ok()
}

/// Has `changed` called with each change to an extension's button, in the profile of browser `browser`.
pub(crate) fn watch_actions(browser: i32, changed: Changed) {
    if let Some(api) = api() {
        (api.watch_actions)(browser, changed)
    }
}

thread_local! {
    /// Tabs Chrome made itself in a window of Bark's, by their browser's id, until they have an address.
    static STRAYS: std::cell::RefCell<std::collections::HashSet<i32>> = Default::default();
}

/// The shell's profile whose session `browser` is in.
fn profile_of(browser: &cef::Browser) -> Option<String> {
    let mut context = browser.host()?.request_context()?;
    crate::with(|state| {
        state
            .contexts
            .iter()
            .find(|(_, known)| known.is_sharing_with(Some(&mut context)) == 1)
            .map(|(profile, _)| profile.clone())
    })
    .flatten()
}

/// Gives the shell a tab Chrome made itself, as the keeper's (`extensions.rs`): its address opens as a tab
/// of Bark's in its profile, and Chrome's closes.
fn adopt(browser: &mut cef::Browser, url: &str) {
    use cef::ImplBrowser;
    STRAYS.with(|strays| strays.borrow_mut().remove(&browser.identifier()));
    match profile_of(browser) {
        Some(profile) => crate::extensions::send_stray(browser, &profile, url),
        None => {
            if let Some(host) = browser.host() {
                host.close_browser(1)
            }
        }
    }
}

// The client of a tab Chrome makes itself in a window of Bark's, in Bark's build of CEF: what an extension
// opens (`tabs.create`, `windows.create`, `runtime.openOptionsPage`, a welcome page on install) and a
// page's link to a new tab that Chrome opens itself.
wrap_client! {
    pub(crate) struct StrayClient {
        life_span: cef::LifeSpanHandler,
        display: cef::DisplayHandler,
    }

    impl Client {
        fn life_span_handler(&self) -> Option<cef::LifeSpanHandler> {
            Some(self.life_span.clone())
        }
        fn display_handler(&self) -> Option<cef::DisplayHandler> {
            Some(self.display.clone())
        }
    }
}

/// The client every tab Chrome makes itself gets (`BrowserProcessHandler::default_client`).
pub(crate) fn stray_client() -> cef::Client {
    StrayClient::new(StrayLifeSpan::new(), StrayDisplay::new())
}

wrap_display_handler! {
    struct StrayDisplay;

    impl DisplayHandler {
        fn on_address_change(
            &self,
            browser: Option<&mut cef::Browser>,
            frame: Option<&mut cef::Frame>,
            url: Option<&cef::CefString>,
        ) {
            let (Some(browser), Some(url)) = (browser, url.map(crate::text)) else { return };
            if frame.is_some_and(|frame| frame.is_main() != 1) || !crate::extensions::sent_somewhere(&url) {
                return;
            }
            if STRAYS.with(|strays| strays.borrow().contains(&browser.identifier())) {
                adopt(browser, &url)
            }
        }
    }
}

wrap_life_span_handler! {
    struct StrayLifeSpan;

    impl LifeSpanHandler {
        fn on_after_created(&self, browser: Option<&mut cef::Browser>) {
            let Some(browser) = browser else { return };
            STRAYS.with(|strays| strays.borrow_mut().insert(browser.identifier()));
            let url = browser
                .main_frame()
                .map(|frame| cef::CefString::from(&frame.url()).to_string())
                .unwrap_or_default();
            if crate::extensions::sent_somewhere(&url) {
                adopt(browser, &url)
            }
        }

        fn on_before_close(&self, browser: Option<&mut cef::Browser>) {
            use cef::ImplBrowser;
            if let Some(browser) = browser {
                STRAYS.with(|strays| strays.borrow_mut().remove(&browser.identifier()));
            }
        }
    }
}

thread_local! {
    /// The extensions requests Chrome has not answered yet, by their serial, with their profile.
    static ASKED: RefCell<HashMap<i64, (String, crate::Pending)>> = RefCell::new(HashMap::new());
}

extern "C" fn answered(serial: i64, listed: *const c_char, error: *const c_char) {
    let Some((_, pending)) = ASKED.with(|asked| asked.borrow_mut().remove(&serial)) else {
        return;
    };
    // SAFETY: the patch passes C strings, or null, that live through this call.
    let read = |text: *const c_char| {
        (!text.is_null()).then(|| {
            unsafe { CStr::from_ptr(text) }
                .to_string_lossy()
                .into_owned()
        })
    };
    pending.answer(match (read(listed), read(error)) {
        (_, Some(error)) => Err(error),
        (Some(listed), None) => serde_json::from_str(&listed).map_err(|error| error.to_string()),
        (None, None) => Ok(Value::Null),
    });
}

/// Whether the framework can be asked for a profile's extensions without a keeper.
pub(crate) fn can_ask_extensions() -> bool {
    api().is_some_and(|api| api.extensions.is_some())
}

/// Asks the profile of `context` for its extensions directly, as `extensions.rs` otherwise asks its
/// keeper's `chrome://extensions`: `request` is the shell's (`list`, `load`, `remove`, `enable`). Gives
/// `pending` back when the framework cannot: stock CEF, a patch before this, or a profile not ready.
pub(crate) fn ask_extensions(
    profile: &str,
    context: &RequestContext,
    request: &Value,
    pending: crate::Pending,
) -> Result<(), crate::Pending> {
    let Some(ask) = api().and_then(|api| api.extensions) else {
        return Err(pending);
    };
    let Ok(request) = CString::new(request.to_string()) else {
        return Err(pending);
    };
    let serial = pending.serial;
    ASKED.with(|asked| asked.borrow_mut().insert(serial, (profile.to_owned(), pending)));
    // The function takes a reference to the context, as CEF's own do.
    // SAFETY: the context is alive while `context` is, and the reference added is the patch's to release.
    unsafe { context.add_ref() };
    if ask(
        ImplRequestContext::get_raw(context),
        request.as_ptr(),
        serial,
        answered,
    ) == 1
    {
        return Ok(());
    }
    ASKED
        .with(|asked| asked.borrow_mut().remove(&serial))
        .map_or(Ok(()), |(_, pending)| Err(pending))
}

/// Fails what Chrome has not answered for the profile, or for every profile: Chrome drops its answer when
/// the profile goes before an extension is done loading.
pub(crate) fn forget_asked(profile: Option<&str>) {
    let gone: Vec<crate::Pending> = ASKED.with(|asked| {
        let mut asked = asked.borrow_mut();
        let serials: Vec<i64> = asked
            .iter()
            .filter(|(_, (of, _))| profile.is_none_or(|profile| of == profile))
            .map(|(serial, _)| *serial)
            .collect();
        serials
            .iter()
            .filter_map(|serial| asked.remove(serial).map(|(_, pending)| pending))
            .collect()
    });
    for pending in gone {
        pending.answer(Err("The profile closed".into()));
    }
}
