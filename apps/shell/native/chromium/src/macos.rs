use super::*;
/// Where the framework is: `Frameworks` beside the folder of the executable, as in an app bundle.
pub(super) fn framework() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?.canonicalize().ok()?;
    let path = exe
        .parent()?
        .join("../Frameworks/Chromium Embedded Framework.framework");
    path.exists().then(|| path.canonicalize().ok()).flatten()
}

/// The helper Chromium runs its other processes with in an app bundle: `bark-rune Helper.app` beside
/// the framework (`scripts/pack-rune.sh`). CEF names it after this executable, and Chromium takes a
/// renderer's and the GPU process's variant, `bark-rune Helper (Renderer).app` and `(GPU)`, from that
/// name. `None` for a bare executable, as a workspace run builds, which is its own helper (`child`).
pub(super) fn helper() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let name = format!("{} Helper", exe.file_name()?.to_string_lossy());
    let path = framework()?
        .parent()?
        .join(format!("{name}.app/Contents/MacOS/{name}"));
    path.exists().then_some(path)
}

/// Loads the framework, once. `false` when this build has none beside it.
pub(super) fn load() -> bool {
    thread_local!(static LOADED: Cell<Option<bool>> = const { Cell::new(None) });
    LOADED.with(|loaded| {
        if let Some(done) = loaded.get() {
            return done;
        }
        let done = framework().is_some_and(|path| {
            let Ok(path) = CString::new(
                path.join("Chromium Embedded Framework")
                    .to_string_lossy()
                    .as_bytes(),
            ) else {
                return false;
            };
            // SAFETY: the path is a C string that lives through the call.
            load_library(Some(unsafe { &*path.as_ptr() })) == 1
        });
        if done {
            let _ = api_hash(sys::CEF_API_VERSION_LAST, 0);
        }
        loaded.set(Some(done));
        done
    })
}

unsafe extern "C" {
    /// Gives the app the methods Chromium asks of `NSApp` (`CrAppControlProtocol`), in `Pages.swift`.
    pub(super) fn bark_chromium_app();
    /// Hands Swift the function it sends Chromium's commands to.
    pub(super) fn bark_chromium_install(command: extern "C" fn(*const c_char, *mut c_void));
    /// Gives back the container Swift lent a page (`passRetained`), once Chromium is done with it.
    pub(super) fn bark_chromium_release(id: i64, view: *mut c_void);
    /// Takes Chromium's view out of a page's container, which ends its browser.
    pub(super) fn bark_chromium_teardown(view: *mut c_void);
    /// A container for a sweeper (`with_target`), in no window, lent as a page's is (`passRetained`).
    pub(super) fn bark_chromium_container() -> *mut c_void;
    /// Shows a page's dialog as a sheet over its window, and gives `done` the answer once (`dialog`).
    pub(super) fn bark_chromium_dialog(
        id: i64,
        kind: *const c_char,
        origin: *const c_char,
        message: *const c_char,
        fill: *const c_char,
        context: *mut c_void,
        done: extern "C" fn(*mut c_void, bool, *const c_char),
    );
    /// Takes away the page's dialogs, answered as dismissed.
    pub(super) fn bark_chromium_dismiss(id: i64);
    static _dispatch_main_q: c_void;
    fn dispatch_async_f(
        queue: *const c_void,
        context: *mut c_void,
        work: extern "C" fn(*mut c_void),
    );
    fn dispatch_after_f(
        when: u64,
        queue: *const c_void,
        context: *mut c_void,
        work: extern "C" fn(*mut c_void),
    );
    fn dispatch_time(when: u64, delta: i64) -> u64;
    fn pthread_main_np() -> i32;
    pub(super) fn objc_autoreleasePoolPush() -> *mut c_void;
    pub(super) fn objc_autoreleasePoolPop(pool: *mut c_void);

    /// Runs Bark's shortcut for a key the page left unused, the `NSEvent` CEF hands `OnKeyEvent` (`Pages.swift`).
    fn bark_chromium_unhandled_key(event: *mut c_void) -> bool;
    /// Whether the app says what it uses a permission for (`Pages.swift`).
    pub(super) fn bark_chromium_described(permission: *const c_char) -> bool;
    /// The name of the app that opens a link, copied with `strdup`, or null.
    pub(super) fn bark_chromium_app_for(url: *const c_char) -> *mut c_char;
    /// Opens a link in the app the system opens it in.
    pub(super) fn bark_chromium_open(url: *const c_char);
    /// WebKit's script for where a page's icon may be, copied with `strdup`.
    pub(super) fn bark_chromium_icon_script() -> *mut c_char;
    /// Fetches the first of the addresses (a JSON array) that is a picture, and gives `done` it, or "".
    pub(super) fn bark_chromium_icon(
        candidates: *const c_char,
        context: *mut c_void,
        done: extern "C" fn(*mut c_void, *const c_char),
    );
    fn free(pointer: *mut c_void);
}

/// Offers Chromium pages to Swift when this build has the framework beside it.
pub fn install() {
    if framework().is_some() {
        // SAFETY: called on the main thread once the window is up; Swift keeps the function.
        unsafe { bark_chromium_install(command) };
    }
}

/// Puts `work` on the main queue after `delay_ms` (0 or less: as soon as the queue gets to it).
pub(super) fn dispatch(delay_ms: i64, context: *mut c_void, work: extern "C" fn(*mut c_void)) {
    // SAFETY: the main queue lives as long as the process; `work` owns the context.
    unsafe {
        let queue = &raw const _dispatch_main_q;
        if delay_ms <= 0 {
            dispatch_async_f(queue, context, work);
        } else {
            dispatch_after_f(
                dispatch_time(0, delay_ms.saturating_mul(1_000_000)),
                queue,
                context,
                work,
            );
        }
    }
}

pub(super) fn on_main_thread() -> bool {
    // SAFETY: a plain query of the calling thread.
    unsafe { pthread_main_np() != 0 }
}

/// Gives a Chromium command to its page, from Swift. `view` is the container a new page goes into, which
/// Swift lends for as long as Chromium needs it (`release`).
extern "C" fn command(json: *const c_char, view: *mut c_void) {
    // SAFETY: Swift passes a C string that lives through this synchronous call.
    let text = unsafe { CStr::from_ptr(json) }.to_str().ok();
    let cmd = text.and_then(|text| serde_json::from_str::<Value>(text).ok());
    match cmd {
        Some(cmd) => apply(&cmd, view),
        // A container lent with a command that cannot be read is given back at once.
        None if !view.is_null() => release(0, Container(view)),
        None => {}
    }
    beat();
}

/// Whether the app says what it uses `permission` for (its `Info.plist`), without which macOS ends it
/// when a page asks: a bare executable says nothing, so nobody is asked.
pub(super) fn described(permission: &str) -> bool {
    let Ok(name) = CString::new(permission) else {
        return false;
    };
    // SAFETY: a C string that lives through the call, on the main thread.
    unsafe { bark_chromium_described(name.as_ptr()) }
}

/// The name of the app that opens `url`, when one does.
pub(super) fn app_for(url: &str) -> Option<String> {
    let url = CString::new(url).ok()?;
    // SAFETY: a C string that lives through the call; Swift gives a copy of its own, or null.
    let name = unsafe { bark_chromium_app_for(url.as_ptr()) };
    if name.is_null() {
        return None;
    }
    // SAFETY: a C string Swift made with `strdup`, freed once read.
    let text = unsafe { CStr::from_ptr(name) }
        .to_string_lossy()
        .into_owned();
    unsafe { free(name.cast()) };
    Some(text)
}

/// Finds a loaded page's icon as WebKit's pages find theirs: the page says where its icons may be
/// (WebKit's `iconCandidates`, run in the page), and Swift fetches the first that is a picture, with no
/// cookies and apart from every profile (`fetchIcon`), and draws it as the sidebar does, SVG too. An icon
/// that arrives once the page has another document is dropped.
pub(super) fn resolve_icon(id: i64) {
    let page = with(|state| {
        state
            .pages
            .get(&id)
            .map(|page| (page.commits, page.url.clone()))
    });
    let Some((commits, url)) = page.flatten() else {
        return;
    };
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return;
    }
    let script = ICON_SCRIPT.with(|script| script.clone());
    let params =
        json!({ "expression": format!("(() => {{\n{script}\n}})()"), "returnByValue": true });
    devtools(
        id,
        "Runtime.evaluate",
        params,
        Box::new(move |id, result| {
            let Ok(Value::Array(candidates)) = evaluated(result) else {
                return;
            };
            let Ok(text) = CString::new(Value::Array(candidates).to_string()) else {
                return;
            };
            let context = Box::into_raw(Box::new((id, commits))).cast::<c_void>();
            // SAFETY: Swift calls `found` once, on the main thread, with the context given here.
            unsafe { bark_chromium_icon(text.as_ptr(), context, found) };
        }),
    );
    extern "C" fn found(context: *mut c_void, picture: *const c_char) {
        // SAFETY: the context is the box `resolve_icon` made, given back exactly once.
        let (id, commits) = *unsafe { Box::from_raw(context.cast::<(i64, u64)>()) };
        // SAFETY: Swift passes a NUL-terminated string that lives for this call.
        let picture = unsafe { CStr::from_ptr(picture) }
            .to_string_lossy()
            .into_owned();
        let current = with(|state| state.pages.get(&id).map(|page| page.commits)).flatten();
        if current == Some(commits) {
            emit("Favicon", id, json!({ "icon": picture }));
        }
    }
}

thread_local! {
    /// WebKit's script for where a page's icon may be, from Swift once.
    static ICON_SCRIPT: String = {
        // SAFETY: Swift returns a `strdup` copy, freed here once it is read.
        unsafe {
            let copy = bark_chromium_icon_script();
            if copy.is_null() {
                return String::new();
            }
            let script = CStr::from_ptr(copy).to_string_lossy().into_owned();
            free(copy.cast());
            script
        }
    };
}

/// Gives Swift back the container of the page `id`.
pub(super) fn release(id: i64, container: Container) {
    // SAFETY: on the main thread; each container Swift lent is given back once, here.
    unsafe { bark_chromium_release(id, container.0) }
}

/// A browser kept for its downloads (`parked`) is already off screen: its container left the window as the
/// shell let it go (`dispose` in `Pages.swift`).
pub(super) fn hide_parked(_: &Container) {}

/// Ends a browser by taking its view away, as its close asks (`do_close`).
pub(super) fn teardown(container: Container) {
    // SAFETY: on the main thread, with a container Rust still holds.
    unsafe { bark_chromium_teardown(container.0) }
}

pub(super) fn platform_settings() -> Option<Settings> {
    // SAFETY: on the main thread, before CEF reads NSApp.
    unsafe { bark_chromium_app() };
    let framework = framework()?;
    // In Bark.app the helpers run sandboxed, each entering the sandbox before it loads the framework,
    // and CEF finds them by this executable's name (`helper`): a path given to it would run every
    // process from that one helper, not the variant each kind needs (a renderer's may JIT). A bare
    // executable runs its helpers as itself, which cannot enter the sandbox.
    let bundled = helper().is_some();
    let subprocess = if bundled {
        PathBuf::new()
    } else {
        std::env::current_exe().unwrap_or_default()
    };
    // The app the helpers belong to: `Frameworks` is in its `Contents`.
    let bundle = bundled
        .then(|| framework.parent()?.parent()?.parent().map(PathBuf::from))
        .flatten()
        .unwrap_or_default();
    Some(Settings {
        no_sandbox: i32::from(!bundled),
        browser_subprocess_path: CefString::from(subprocess.to_string_lossy().as_ref()),
        main_bundle_path: CefString::from(bundle.to_string_lossy().as_ref()),
        framework_dir_path: CefString::from(framework.to_string_lossy().as_ref()),
        keychain_service_name: CefString::from("Bark Chromium Safe Storage"),
        keychain_account_name: CefString::from("Bark"),
        ..Default::default()
    })
}
pub(super) fn shutdown_work() {
    // SAFETY: balance the autorelease pool on the main thread.
    unsafe {
        let pool = objc_autoreleasePoolPush();
        do_message_loop_work();
        objc_autoreleasePoolPop(pool);
    }
}

// A page's key comes back from Chromium when the page left it unused (`OnKeyEvent`), and Bark runs the shortcut
// it let the page have first (Prefer Websites, Use Both), as Chrome does: so ⌘F finds in Google Docs and ⌘P
// opens VS Code's quick open. Bark's own keys were taken before the page (`beforePage` in `AppHost.swift`).
wrap_keyboard_handler! {
    pub(super) struct PageKeys;
    impl KeyboardHandler {
        fn on_key_event(&self, _browser: Option<&mut Browser>, event: Option<&KeyEvent>, os_event: *mut u8) -> i32 {
            if event.is_none_or(|e| e.type_ != KeyEventType::RAWKEYDOWN) || os_event.is_null() {
                return 0;
            }
            (unsafe { bark_chromium_unhandled_key(os_event.cast()) }).into()
        }
    }
}
