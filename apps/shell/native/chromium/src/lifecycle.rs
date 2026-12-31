//! Starting Chromium on first use, its profiles' request contexts, and shutting it down as Bark quits.

use super::*;

/// Starts CEF on first use, with its data in `root` (the profile folder's `Chromium`).
pub(crate) fn start(root: &str) -> bool {
    if STATE.with(|state| state.borrow().is_some()) {
        return true;
    }
    if SHUT.load(Ordering::Acquire) || !load() {
        return false;
    }
    let Some(platform) = platform_settings() else {
        return false;
    };
    let root = PathBuf::from(root);
    let settings = Settings {
        external_message_pump: 1,
        command_line_args_disabled: 1,
        root_cache_path: CefString::from(root.to_string_lossy().as_ref()),
        persist_session_cookies: 1,
        log_severity: LogSeverity::WARNING,
        // Chromium's log goes to Bark's own (its last lines when it crashes), or, for working on Bark, to
        // the file `BARK_CHROMIUM_LOG` names.
        log_file: CefString::from(
            std::env::var("BARK_CHROMIUM_LOG")
                .unwrap_or_default()
                .as_str(),
        ),
        ..platform
    };
    // Before CEF starts, which may say its context is up while it does (`on_context_initialized`).
    STATE.with(|state| {
        *state.borrow_mut() = Some(State {
            root,
            refused: REFUSED_DOWNLOADS,
            ..Default::default()
        })
    });
    let args = args::Args::new();
    let mut app = BarkApp::new();
    if initialize(
        Some(args.as_main_args()),
        Some(&settings),
        Some(&mut app),
        sandbox_info().cast(),
    ) != 1
    {
        eprintln!("Chromium did not start");
        STATE.with(|state| state.borrow_mut().take());
        return false;
    }
    true
}

/// Closes every page and shuts Chromium down, as the process ends, when it was started: CEF asks that
/// each browser be gone first, which it is given a moment for.
pub fn shutdown() {
    if SHUT.load(Ordering::Acquire) || STATE.with(|state| state.borrow().is_none()) {
        return;
    }
    let ids: Vec<i64> = with(|state| {
        state
            .pages
            .keys()
            .chain(state.making.keys())
            .copied()
            .collect()
    })
    .unwrap_or_default();
    for id in ids {
        dispose(id, false);
    }
    let parked: Vec<i32> = with(|state| state.parked.keys().copied().collect()).unwrap_or_default();
    for key in parked {
        unpark(key, true);
    }
    // No run loop turns for their time to be up: those still running their `unload` close now.
    let unloading: Vec<(i32, Option<View>)> = with(|state| {
        state
            .unloading
            .keys()
            .map(|key| {
                let view = state.closing.get(key).and_then(|(_, container)| container.as_ref());
                (*key, view.map(Container::view))
            })
            .collect()
    })
    .unwrap_or_default();
    for (key, container) in unloading {
        give_up_unloading(key, container);
    }
    extensions::shutdown();
    let sweepers: Vec<i64> =
        with(|state| state.sweepers.keys().copied().collect()).unwrap_or_default();
    for id in sweepers {
        retire_sweeper(id);
    }
    popups::close_of(None);
    let open = || {
        with(|state| {
            !state.closing.is_empty() || state.making.values().any(|making| making.submitted)
        })
        .unwrap_or(false)
            || popups::any()
    };
    // No run loop turns while the app quits: CEF's work is done here, as CEF asks for it (`work_until`),
    // in a pool of its own for what it lets go of, until every page is gone or they have had their time.
    work_until(
        Instant::now() + Duration::from_secs(2),
        Duration::from_millis(SHUTDOWN_IDLE_MS),
        || !open(),
    );
    let closed = !open();
    // Each profile's cookies are written out, which is what must survive the quit.
    let flushing = Rc::new(Cell::new(0usize));
    let managers: Vec<CookieManager> = with(|state| {
        state
            .contexts
            .values()
            .filter_map(|context| context.cookie_manager(None))
            .collect()
    })
    .unwrap_or_default();
    for manager in managers {
        let mut flushed = BarkFlushed::new(flushing.clone());
        if manager.flush_store(Some(&mut flushed)) == 1 {
            flushing.set(flushing.get() + 1);
        }
    }
    // Each store says it is written (`BarkFlushed`), as one turn of CEF's work runs its callback.
    work_until(
        Instant::now() + Duration::from_secs(1),
        Duration::from_millis(SHUTDOWN_IDLE_MS),
        || flushing.get() == 0,
    );
    // What CEF objects the state holds are let go before CEF goes, and the work that lets them go done.
    let state = STATE.with(|state| state.borrow_mut().take());
    drop(state);
    // Nothing says when CEF has let everything go: its work is done for as long as `SETTLE_MS`, whenever
    // it asks.
    work_until(
        Instant::now() + Duration::from_millis(SETTLE_MS),
        Duration::from_millis(SHUTDOWN_IDLE_MS),
        || false,
    );
    SHUT.store(true, Ordering::Release);
    // CEF waits for a browser that is still open, which would hold the quit: the process ends anyway,
    // without what CEF writes as it shuts down (Local Storage, history), so it is said.
    if !closed {
        eprintln!(
            "Chromium's pages did not close as Bark quit: it ends without shutting Chromium down"
        );
        return;
    }
    // CEF's shutdown writes each profile's Local Storage, history and extension data out. It takes tens of
    // milliseconds (38 with 22 tabs and two extensions); were it ever to hang on its own threads, the
    // quit ends the process after `SHUTDOWN_MS`, as it would have without it (`fast_exit`), and says so.
    // The watchdog waits to hear that CEF's shutdown returned, and no longer than `SHUTDOWN_MS`.
    let (shut_down, watched) = std::sync::mpsc::channel::<()>();
    std::thread::spawn(move || {
        if let Err(std::sync::mpsc::RecvTimeoutError::Timeout) =
            watched.recv_timeout(Duration::from_millis(SHUTDOWN_MS))
        {
            eprintln!("Chromium's shutdown took over {SHUTDOWN_MS} ms: Bark ends without it");
            // SAFETY: ends the process at once, as Rune's own fast exit does.
            unsafe extern "C" {
                fn _exit(code: i32) -> !;
            }
            unsafe { _exit(0) }
        }
    });
    cef::shutdown();
    let _ = shut_down.send(());
}

/// How long CEF's shutdown is given before the process ends without it: far beyond what it takes, so a
/// slow disk or a large profile is never cut off while it writes, and a hang still ends.
pub(crate) const SHUTDOWN_MS: u64 = 5000;

wrap_completion_callback! {
    pub(crate) struct BarkFlushed {
        flushing: Rc<Cell<usize>>,
    }

    impl CompletionCallback {
        fn on_complete(&self) {
            self.flushing.set(self.flushing.get().saturating_sub(1));
        }
    }
}

/// The longest shutdown waits for CEF to ask for its work before doing it anyway: CEF asks for what its
/// threads finish, and this covers what it never asks for, as the pump's beat does (`PUMP_MS`), sooner.
const SHUTDOWN_IDLE_MS: u64 = 10;

/// How long CEF's work goes on after the last page closed, for what the pages held to be let go.
pub(crate) const SETTLE_MS: u64 = 150;

/// Chromium's profile preferences Bark sets on every request context, which a switch or feature cannot.
/// `translate.enabled`: Chromium 160 has no `Translate` feature to turn off, so Translate's offer and the
/// language list it fetches from Google are turned off as Chrome's own setting does.
pub(crate) const PROFILE_PREFS: &[(&str, bool)] = &[("translate.enabled", false)];

/// The devices a page may ask for that Chrome offers in a chooser hung from its own window. Bark's window is
/// not one, and opening the chooser took the whole browser down, so every site is refused instead, as if the
/// person had turned the permission off in Chrome: the request fails and the page goes on.
const REFUSED_DEVICES: &[ContentSettingTypes] = &[
    ContentSettingTypes::USB_GUARD,
    ContentSettingTypes::SERIAL_GUARD,
    ContentSettingTypes::HID_GUARD,
    ContentSettingTypes::BLUETOOTH_GUARD,
];

/// What Chromium keeps of the answers to the permissions Bark asks the person about (`permissions.ts`): Local
/// Network Access (the computer itself, and devices on its network), and the embargo Chromium puts on a
/// prompt ignored or dismissed often, after which it no longer asks. Chromium saves a prompt's Allow or Block
/// for the site and does not ask again, but the decisions are Bark's, kept in `site-permissions.json` and
/// changed in the site controls: so Chromium is to keep none, and ask each time. A Block kept before Bark
/// asked about the local network refuses a command line tool's sign-in without a word, whatever the person
/// chooses since. Cleared after every answer as well as at startup: Chromium checks the local network on
/// each request, so clearing an Allow takes nothing from a page already let through.
pub(crate) const ASKED_EXCEPTIONS: &[&str] = &[
    "profile.content_settings.exceptions.loopback_network",
    "profile.content_settings.exceptions.local_network",
    "profile.content_settings.exceptions.local_network_access",
    "profile.content_settings.exceptions.permission_autoblocking_data",
];

/// What Chromium keeps of the location and notification answers, cleared only at startup: a page watching the
/// location stops when its grant goes, so an Allow is kept for as long as Bark runs, and a change in the site
/// controls reaches Chromium at the next start. A site shows a notification without asking, so its Allow is
/// kept too, and Bark's own decisions are given to Chromium in place of those cleared (`notices.rs`).
pub(crate) const STARTUP_EXCEPTIONS: &[&str] = &[
    "profile.content_settings.exceptions.geolocation",
    "profile.content_settings.exceptions.notifications",
];

/// Clears what Chromium kept of the answers in `ASKED_EXCEPTIONS`, so it asks Bark again next time.
pub(crate) fn forget_chromium_answers(context: &RequestContext) {
    clear_exceptions(context, ASKED_EXCEPTIONS)
}

fn clear_exceptions(context: &RequestContext, names: &[&str]) {
    for &name in names {
        let key = CefString::from(name);
        let (Some(mut value), Some(mut empty)) = (value_create(), dictionary_value_create()) else {
            continue;
        };
        value.set_dictionary(Some(&mut empty));
        // Made from "", as in `set_profile_prefs`.
        let mut error = CefString::from("");
        if context.set_preference(Some(&key), Some(&mut value), Some(&mut error)) == 0 {
            eprintln!("Chromium did not clear {name}: {error}");
        }
    }
}

/// Sets `PROFILE_PREFS` on a request context once it is up: set before, Chromium refuses them. What
/// Chromium kept of answers Bark gives (`ASKED_EXCEPTIONS`, `STARTUP_EXCEPTIONS`) goes too.
pub(crate) fn set_profile_prefs(context: &RequestContext, which: &str) {
    forget_chromium_answers(context);
    clear_exceptions(context, STARTUP_EXCEPTIONS);
    for &device in REFUSED_DEVICES {
        context.set_content_setting(None, None, device, ContentSettingValues::BLOCK);
    }
    for &(name, on) in PROFILE_PREFS {
        let key = CefString::from(name);
        let Some(mut value) = value_create() else {
            continue;
        };
        value.set_bool(i32::from(on));
        // Made from "", not `default()`: a default `CefString` reaches CEF as a null pointer, and CEF refuses
        // the call without setting anything.
        let mut error = CefString::from("");
        if context.set_preference(Some(&key), Some(&mut value), Some(&mut error)) == 0 {
            eprintln!("Chromium did not take {name} for {which}: {error}");
        }
        // Read by the Chromium smoke run, which shows the preference as Chromium holds it.
        if crate::smoke_run() {
            let held = context
                .preference(Some(&key))
                .map(|value| value.bool() != 0);
            eprintln!("bark-chromium: preference {name} {held:?} ({which})");
        }
    }
}

/// The profile's request context: on disk under its `store` for a persistent profile, in memory otherwise.
/// Always drops the `STATE` borrow before calling CEF, so synchronous CEF callbacks cannot panic with `BorrowMutError`.
pub(crate) fn context_for(profile: &str, store: Option<&str>) -> Option<RequestContext> {
    let existing = with(|state| state.contexts.get(profile).cloned()).flatten();
    if existing.is_some() {
        return existing;
    }
    let root = with(|state| state.root.clone())?;
    let cache = store
        .map(|store| root.join(store).to_string_lossy().into_owned())
        .unwrap_or_default();
    let settings = RequestContextSettings {
        cache_path: CefString::from(cache.as_str()),
        persist_session_cookies: 1,
        ..Default::default()
    };
    let made =
        request_context_create_context(Some(&settings), Some(&mut BarkContext::new(profile.into())))?;
    let file = store.map(|store| root.join(store).join(ORIGINS_FILE));
    with(|state| {
        state.contexts.insert(profile.into(), made.clone());
        state
            .known
            .entry(profile.into())
            .or_insert_with(|| Known::load(file));
    });
    Some(made)
}
