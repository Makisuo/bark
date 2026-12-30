//! Chromium's app and browser process: its switches, its context coming up, and its components (Widevine).

use super::*;

wrap_app! {
    pub(crate) struct BarkApp;

    impl App {
        fn on_before_command_line_processing(
            &self,
            process_type: Option<&CefString>,
            command_line: Option<&mut CommandLine>,
        ) {
            let Some(line) = command_line else { return };
            // Asked for the browser process with no type, and for each helper with its own.
            let browser = process_type.is_none_or(|kind| kind.to_string().is_empty());
            for switch in SWITCHES {
                line.append_switch(Some(&CefString::from(*switch)));
            }
            // A smoke run's hidden window is never on screen, and a headless run's is clear, so Chromium
            // may count its pages as covered and hold back what they load and play, as it does for a
            // window behind another. It is told not to, as Chrome's own tests tell it.
            if std::env::var("BARK_HEADLESS").as_deref() == Ok("1")
                || (crate::smoke_run()
                    && std::env::var("BARK_WINDOW").as_deref() == Ok("hidden"))
            {
                line.append_switch(Some(&CefString::from(
                    "disable-backgrounding-occluded-windows",
                )));
            }
            // Chromium fades its own dialogs in (a passkey's, an extension's permissions) by telling the
            // window server, past the alpha a headless run holds its windows at (`Headless.swift`), so a
            // person saw them. Without the fade a dialog keeps the window's own alpha.
            if std::env::var("BARK_HEADLESS").as_deref() == Ok("1") {
                line.append_switch(Some(&CefString::from("disable-modal-animations")));
            }
            line.append_switch_with_value(
                Some(&CefString::from("component-updater")),
                Some(&CefString::from(ON_REQUEST)),
            );
            // Chromium keeps the key it encrypts cookies with in the keychain ("Bark Chromium Safe
            // Storage"), which allows it only to the exact build that asked: a bare executable, rebuilt
            // by every run in the workspace, would ask for the login password each time. Only Bark.app,
            // which is signed and stays the same app, uses the keychain. A headless run of it on a profile
            // of its own (an update tried from end to end) has nobody to answer the question either.
            #[cfg(target_os = "macos")]
            if helper().is_none()
                || (std::env::var_os("BARK_HEADLESS").is_some_and(|v| v == "1")
                    && std::env::var_os("BARK_PROFILE_DIR").is_some())
            {
                line.append_switch(Some(&CefString::from("use-mock-keychain")));
            }
            // Chromium hands its features on to its other processes itself.
            let freezing = if browser {
                Freezing::asked(
                    std::env::var("BARK_TAB_FREEZING").ok().as_deref(),
                    tabs::can_hold_awake(),
                )
            } else {
                Freezing::Off
            };
            line.append_switch_with_value(
                Some(&CefString::from("disable-features")),
                Some(&CefString::from(freezing.disabled_features().as_str())),
            );
            if let Some(enabled) = freezing.enabled_features() {
                line.append_switch_with_value(
                    Some(&CefString::from("enable-features")),
                    Some(&CefString::from(enabled)),
                );
            }
            // The Chromium smoke run lists the switches Chromium starts with, as chrome://version does.
            if browser && crate::smoke_run() {
                eprintln!(
                    "bark-chromium: tab freezing {freezing:?}; this CEF {} keep a page awake for Bark",
                    if tabs::can_hold_awake() { "can" } else { "cannot" }
                );
                eprintln!(
                    "bark-chromium: command line {}",
                    CefString::from(&line.command_line_string())
                );
            }
        }

        fn browser_process_handler(&self) -> Option<BrowserProcessHandler> {
            Some(BarkProcess::new())
        }
    }
}

wrap_browser_process_handler! {
    pub(crate) struct BarkProcess;

    impl BrowserProcessHandler {
        fn on_context_initialized(&self) {
            let (queue, held) = with(|state| {
                state.ready = true;
                (std::mem::take(&mut state.queue), std::mem::take(&mut state.held))
            })
            .unwrap_or_default();
            for id in queue {
                submit(id);
            }
            for envelope in held {
                apply(envelope, std::ptr::null_mut());
            }
            // The global context, which Chrome's own windows and a page with no profile of Bark's use.
            if let Some(global) = request_context_get_global_context() {
                set_profile_prefs(&global, "the global context");
            }
            widevine();
            // Chromium's videos float in the Mac's own player (`PictureInPicture.swift`).
            #[cfg(target_os = "macos")]
            // SAFETY: on the main thread, with the framework loaded.
            unsafe {
                crate::macos::bark_chromium_picture_in_picture()
            };
        }

        // In Bark's build of CEF, the tabs Chrome opens itself in a window of Bark's (`tabs.rs`). Stock
        // CEF makes none, and gives this to what is made with no client of its own.
        fn default_client(&self) -> Option<Client> {
            tabs::available().then(tabs::stray_client)
        }

        fn on_schedule_message_pump_work(&self, delay_ms: i64) {
            // Asked from any of CEF's threads.
            schedule_pump(delay_ms);
        }
    }
}

/// Widevine's CDM, by its id among Chromium's components: Google's module that plays protected media.
pub(crate) const WIDEVINE: &str = "oimompecagnajdejgnnjijobebaeigek";

/// Chromium's switches in Bark (docs/rune-chromium.md, "Google's services and security updates"): the
/// calls to Google a browser of Bark's does not make, and Chrome's own prompts it has no place for.
///
/// `disable-background-networking` is not among them: in Chromium 160 it is what stops Safe Browsing's list
/// updates (`safe_browsing/db/chrome_sb_protocol_config_provider.cc`). What else it held back stays off without it:
///
/// - Translate's language list: Translate is off by `PROFILE_PREFS` (`translate.enabled`).
/// - Metrics uploads: `metrics-recording-only`.
/// - Web Store extension updates: Bark installs extensions unpacked, and the updater skips every location
///   but the Web Store's and policy's (`Manifest::IsAutoUpdateableLocation`; docs/extensions.md).
/// - The intranet redirect probe: off by default since Chromium 97 (`IntranetRedirectorBehavior`), and it
///   asks only the Mac's own DNS server.
/// - The upgrade detector's checks: compiled only into Google Chrome (`enable_update_notifications`).
/// - Variations (field trials): an unbranded build like CEF's has no server to fetch them from unless
///   `--variations-server-url` names one.
pub(crate) const SWITCHES: &[&str] = &[
    // Domain Reliability: reports of failed requests to Google's own sites, sent to Google.
    "disable-domain-reliability",
    // Chrome Sync: Bark syncs its own way (docs/sync.md).
    "disable-sync",
    "no-default-browser-check",
    "no-first-run",
    // UMA: metrics recorded in memory, never uploaded.
    "metrics-recording-only",
    // Signing in to a server is asked of the shell (`auth_credentials`), not in Chrome's own prompt, which a
    // page in a view of Bark's has nowhere to show.
    "disable-chrome-login-prompt",
];

/// Chromium's features Bark turns off (`--disable-features`).
pub(crate) const DISABLED_FEATURES: &[&str] = &[
    // Optimization hints and the models they download from Google.
    "OptimizationHints",
    // Casting (Cast, DIAL), which looks for devices on the network.
    "MediaRouter",
    // Autofill's form-type queries to Google.
    "AutofillServerCommunication",
    // A hidden tab keeps its last frame in GPU memory for an instant switch back: about 21 MB for a
    // 1440×900 window on a Retina display, up to 59 MB for a full-screen 5K one. Chromium keeps five, and
    // ten when memory is plentiful; Bark keeps five (not yet measured in Bark: docs/rune-chromium.md,
    // "Memory").
    "ScalableFrameEviction",
    // The HTTPS-First warning as a dialog on the tab. Chromium makes a tab's dialog a child of its browser
    // window's widget and CHECKs that there is one (`TabDialogManager::CreateTabScopedDialog`). Bark's
    // window has none, so a page it warned of ended Bark, and again at each start while its tab was the
    // one shown. Off, the warning is a page, as it was.
    "HttpsFirstDialogUi",
];

/// Whether Chromium freezes hidden pages: their timers and scripts stop, and run for a few seconds each
/// minute (docs/rune-chromium.md, "Memory"). Off unless `BARK_TAB_FREEZING` asks for it, and in a CEF that
/// cannot keep a page awake for Bark (`tabs::can_hold_awake`), which would freeze one an agent drives.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Freezing {
    Off,
    /// `BARK_TAB_FREEZING=1`: Chromium's own waits.
    On,
    /// `BARK_TAB_FREEZING=quick`: waits of a second or two and no tab spared for its recent use, for a check.
    Quick,
}

impl Freezing {
    pub(crate) fn asked(asked: Option<&str>, can_hold_awake: bool) -> Self {
        match asked {
            Some("1") if can_hold_awake => Self::On,
            Some("quick") if can_hold_awake => Self::Quick,
            _ => Self::Off,
        }
    }

    /// `--enable-features`. `InfiniteTabsFreezing` freezes hidden tabs past the five used last. With
    /// `BarkTabFreezing` (`tab-freezing.patch`) it does so only to a page the shell let go
    /// (`tabs::hold_awake`), hidden for five minutes, with no live connection or request in the last one.
    pub(crate) fn enabled_features(self) -> Option<&'static str> {
        match self {
            Self::Off => None,
            Self::On => Some("InfiniteTabsFreezing,BarkTabFreezing"),
            Self::Quick => Some(
                "InfiniteTabsFreezing:num_protected_tabs/0,\
                 BarkTabFreezing:live_connection_protection_time/1s,\
                 CPUMeasurementInFreezingPolicy:freezing_visible_protection_time/1s",
            ),
        }
    }

    /// `--disable-features`: `DISABLED_FEATURES`, and with freezing on two more.
    ///
    /// - `DiscardFrozenBrowsingInstancesWithGrowingPMF` discards a frozen page whose memory grows, which would
    ///   reload it without asking what it holds, as Bark's sleep asks.
    /// - `LoadingTasksUnfreezable` keeps a page with a request on its way in the back/forward cache, and so
    ///   has Blink (`resource_loader.cc`) no longer say that a page has one. `tab-freezing.patch` hears of
    ///   requests only from that, so with it a page would freeze in the middle of an answer or an upload.
    pub(crate) fn disabled_features(self) -> String {
        let mut disabled = DISABLED_FEATURES.to_vec();
        if self != Self::Off {
            disabled.extend([
                "DiscardFrozenBrowsingInstancesWithGrowingPMF",
                "LoadingTasksUnfreezable",
            ]);
        }
        disabled.join(",")
    }
}

/// How the component updater runs (`--component-updater`): its periodic check, which would fetch every
/// component Chromium registers (19 in CEF 158: models, Privacy Sandbox lists and the like), waits a year,
/// so no session reaches it, and it sends Google no pings. Bark asks it only for what it wants, by id:
/// Widevine (`widevine`) and, once Widevine's request is done, the security components
/// (`security_components`), one request at a time. One installed before registers as Chromium starts,
/// without asking.
pub(crate) const ON_REQUEST: &str = "initial-delay=31536000,disable-pings";

/// The components that keep Chromium's certificate checks and Safe Browsing current, as Chrome keeps them,
/// by id and what they are. Out of date, a revoked certificate still passes and a new phishing page's
/// download warnings lag.
pub(crate) const SECURITY_COMPONENTS: &[(&str, &str)] = &[
    // Revoked certificates and keys (CRLSet), pushed by Google within hours of a revocation.
    ("hfnkpimlhhgieaddgfemjhofmfblmnib", "CRLSet"),
    // PKI metadata: Certificate Transparency's log list (Chromium refuses CT-required certificates once
    // its built-in list is ten weeks old), key pins and the Chrome Root Store's updates.
    ("efniojlnjndmcbiieegkicadnoecjjef", "PKI metadata"),
    // Safe Browsing's file type policies: which downloads are dangerous, for its download warnings.
    ("khaoiebndkojlmppeemjhbpbandiljpe", "File type policies"),
];

/// How often the security components are asked for again: Chrome's own check interval.
pub(crate) const SECURITY_COMPONENTS_EVERY_MS: i64 = 5 * 3600 * 1000;

/// How soon they are asked for again after a round in which one was not installed or failed to update.
pub(crate) const SECURITY_COMPONENTS_RETRY_MS: i64 = 30 * 60 * 1000;

/// Whether the security components have been started, which Widevine's request does once it is done.
static SECURITY_STARTED: AtomicBool = AtomicBool::new(false);

/// Whether a request of this round of the security components failed.
static SECURITY_FAILED: AtomicBool = AtomicBool::new(false);

/// Starts the security components once, after Widevine's request: one request at a time to the updater.
pub(crate) fn start_security_components() {
    if !SECURITY_STARTED.swap(true, Ordering::AcqRel) {
        later(0, Box::new(|| security_components(0)));
    }
}

/// Asks the component updater for each security component once Chromium has registered them, then every
/// `SECURITY_COMPONENTS_EVERY_MS`. A launch keeps what an earlier one installed and asks only to update it.
///
/// Registration is looked for every `WIDEVINE_LOOK_MS` on the main queue, which waits for nothing
/// meanwhile: CEF's component updater says nothing as it registers its components (`cef_component_updater_t`
/// has lookups and `update` alone), so there is no callback to wait for.
pub(crate) fn security_components(looked: u32) {
    if SHUT.load(Ordering::Acquire) {
        return;
    }
    let Some(updater) = component_updater_get() else {
        return;
    };
    let registered = SECURITY_COMPONENTS.iter().all(|(id, _)| {
        updater
            .component_by_id(Some(&CefString::from(*id)))
            .is_some()
    });
    if !registered && looked < WIDEVINE_LOOKS {
        return later(
            WIDEVINE_LOOK_MS,
            Box::new(move || security_components(looked + 1)),
        );
    }
    SECURITY_FAILED.store(false, Ordering::Release);
    security_component(0);
}

/// Asks for the security component at `index`, and for the next once it is done: one at a time, as
/// Chrome's own check does. Three asked at once came back with nothing for two of them.
pub(crate) fn security_component(index: usize) {
    if SHUT.load(Ordering::Acquire) {
        return;
    }
    let Some(&(id, name)) = SECURITY_COMPONENTS.get(index) else {
        let every = if SECURITY_FAILED.load(Ordering::Acquire) {
            SECURITY_COMPONENTS_RETRY_MS
        } else {
            SECURITY_COMPONENTS_EVERY_MS
        };
        return later(every, Box::new(|| security_components(WIDEVINE_LOOKS)));
    };
    let Some(updater) = component_updater_get() else {
        return;
    };
    let Some(component) = updater.component_by_id(Some(&CefString::from(id))) else {
        eprintln!("Chromium registered no {name} component ({id})");
        SECURITY_FAILED.store(true, Ordering::Release);
        return security_component(index + 1);
    };
    // Not yet installed, it is asked for as a person would (foreground), as Widevine is; an update after
    // that in the background, as Chrome's periodic check asks.
    let priority = if installed_version(&component).is_none() {
        sys::cef_component_update_priority_t::CEF_COMPONENT_UPDATE_PRIORITY_FOREGROUND
    } else {
        sys::cef_component_update_priority_t::CEF_COMPONENT_UPDATE_PRIORITY_BACKGROUND
    };
    let mut done = BarkSecurityComponent::new(index);
    updater.update(
        Some(&CefString::from(id)),
        ComponentUpdatePriority::from(priority),
        Some(&mut done),
    );
}

/// A component's version, when one is installed (`0.0.0.0` is none).
pub(crate) fn installed_version(component: &Component) -> Option<String> {
    let version = CefString::from(&component.version()).to_string();
    (!version.is_empty() && version != "0.0.0.0").then_some(version)
}

wrap_component_update_callback! {
    pub(crate) struct BarkSecurityComponent {
        index: usize,
    }

    impl ComponentUpdateCallback {
        fn on_complete(&self, _component_id: Option<&CefString>, error: ComponentUpdateError) {
            if SHUT.load(Ordering::Acquire) {
                return;
            }
            let (id, name) = SECURITY_COMPONENTS[self.index];
            let version = component_updater_get()
                .and_then(|updater| updater.component_by_id(Some(&CefString::from(id))))
                .and_then(|component| installed_version(&component));
            let failed = !matches!(
                error.as_ref(),
                sys::cef_component_update_error_t::CEF_COMPONENT_UPDATE_ERROR_NONE
            );
            if version.is_none() || failed {
                SECURITY_FAILED.store(true, Ordering::Release);
            }
            // Read by the Chromium smoke run, which lists each with its version.
            if crate::smoke_run() {
                eprintln!(
                    "bark-chromium: security component {name} ({id}) {} ({:?})",
                    version.as_deref().unwrap_or("not installed"),
                    error.as_ref()
                );
            }
            // Asked from the updater's own callback, the next request would start inside this one.
            let next = self.index + 1;
            later(0, Box::new(move || security_component(next)));
        }
    }
}

/// Whether Widevine's CDM is installed, which is when Chromium plays protected media with it.
pub(crate) fn widevine_installed(updater: &ComponentUpdater) -> bool {
    updater
        .component_by_id(Some(&CefString::from(WIDEVINE)))
        .is_some_and(|component| installed_version(&component).is_some())
}

/// Tells the shell where Widevine is (`engine/chromium/engine.ts`): `Ready`, `Pending` while its CDM is
/// fetched, or `Unsupported` when it could not be.
pub(crate) fn widevine_state(state: &str) {
    emit("Widevine", 0, json!({ "state": state }));
}

/// Asks the component updater for Widevine's CDM, the one component it fetches, once Chromium's context is
/// up: the first time to install it, and after that to update it. A page loaded before it is installed
/// finds no key system until it loads again.
pub(crate) fn widevine() {
    widevine_state("Pending");
    widevine_registered(0);
}

/// How often, and how many times, `widevine_registered` looks for Widevine among the components.
pub(crate) const WIDEVINE_LOOK_MS: i64 = 250;
pub(crate) const WIDEVINE_LOOKS: u32 = 120;

/// How long the security components wait for Widevine's request before they start without it.
pub(crate) const WIDEVINE_WAIT_MS: i64 = 2 * 60 * 1000;
// A request that never completes holds the security components back less than a failed round would.
const _: () = assert!(WIDEVINE_WAIT_MS > 0 && WIDEVINE_WAIT_MS < SECURITY_COMPONENTS_RETRY_MS);

/// Asks for Widevine's CDM once Chromium has registered its components, which it does a moment after its
/// context is up: asked before, the updater does not know it. Looked for on a timer, as the security components are
/// (`security_components`): the updater has no callback for its components' registration.
pub(crate) fn widevine_registered(looked: u32) {
    if SHUT.load(Ordering::Acquire) {
        return;
    }
    let Some(updater) = component_updater_get() else {
        start_security_components();
        return widevine_state("Unsupported");
    };
    if updater
        .component_by_id(Some(&CefString::from(WIDEVINE)))
        .is_none()
    {
        if looked >= WIDEVINE_LOOKS {
            eprintln!("Chromium registered no Widevine component");
            start_security_components();
            return widevine_state("Unsupported");
        }
        return later(
            WIDEVINE_LOOK_MS,
            Box::new(move || widevine_registered(looked + 1)),
        );
    }
    // Installed on an earlier launch, it registered as Chromium started, and plays now.
    if widevine_installed(&updater) {
        widevine_state("Ready");
    }
    // A request that never completes still lets the security components start.
    later(WIDEVINE_WAIT_MS, Box::new(start_security_components));
    let mut done = BarkWidevine::new();
    updater.update(
        Some(&CefString::from(WIDEVINE)),
        ComponentUpdatePriority::from(
            sys::cef_component_update_priority_t::CEF_COMPONENT_UPDATE_PRIORITY_FOREGROUND,
        ),
        Some(&mut done),
    );
}

wrap_component_update_callback! {
    pub(crate) struct BarkWidevine;

    impl ComponentUpdateCallback {
        fn on_complete(&self, _component_id: Option<&CefString>, error: ComponentUpdateError) {
            if SHUT.load(Ordering::Acquire) {
                return;
            }
            let installed = component_updater_get().is_some_and(|updater| widevine_installed(&updater));
            if !installed {
                eprintln!("Widevine's CDM was not installed ({:?})", error.as_ref());
            }
            widevine_state(if installed { "Ready" } else { "Unsupported" });
            start_security_components();
        }
    }
}
