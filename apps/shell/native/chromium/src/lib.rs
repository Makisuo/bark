//! Chromium pages beside WebKit's, through the Chromium Embedded Framework (CEF), in a build with the
//! `chromium` feature.
//!
//! A Chromium page is a windowed CEF browser in a container owned by the native host.
//! AppKit, Win32 and X11 handle window placement and focus. The shell
//! speaks to it with the commands and events every page has (`transport.ts`). Every command meant for
//! Chromium names `engine: "chromium"`, and only those reach here; every line said from here names it
//! too, so the shell never takes an event, an answer or a download of Chromium's for WebKit's. A page's
//! id is the shell's, and a download's is Chromium's own. What a page is asked that only its renderer
//! knows (a script's value, a picture of it) goes through the DevTools protocol, which the browser
//! process speaks without code of ours in the renderer.
//!
//! Installed macOS builds use sandboxed helper apps beside the framework. Workspace builds
//! run helpers from the same executable (`child`). CEF shares Rune's main event thread.

#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
pub use macos::install;
#[cfg(target_os = "macos")]
use macos::*;
#[cfg(not(target_os = "macos"))]
pub mod desktop;
#[cfg(not(target_os = "macos"))]
use desktop::*;

mod blocking;
mod extensions;
mod popups;
mod sound;
mod tabs;

use cef::*;
use serde_json::{Value, json};
use std::ffi::{CStr, CString, c_char};
use std::{
    cell::{Cell, RefCell},
    collections::{BTreeSet, HashMap, HashSet, VecDeque},
    ffi::c_void,
    io::Write,
    path::PathBuf,
    rc::Rc,
    sync::atomic::{AtomicBool, AtomicU64, Ordering},
    time::{Duration, Instant},
};

#[cfg(not(target_os = "windows"))]
fn sandbox_info() -> *mut c_void {
    std::ptr::null_mut()
}

/// Runs Chromium's helper process this is, when it is one (`--type=…`), and gives its exit code.
pub fn child() -> Option<i32> {
    if !std::env::args().any(|arg| arg.starts_with("--type=")) {
        return None;
    }
    if !load() {
        return Some(1);
    }
    let args = args::Args::new();
    let mut app = BarkApp::new();
    Some(execute_process(
        Some(args.as_main_args()),
        Some(&mut app),
        sandbox_info().cast(),
    ))
}

/// Whether Chromium was shut down (`shutdown`): nothing of it is called after.
static SHUT: AtomicBool = AtomicBool::new(false);

extern "C" fn run_boxed(context: *mut c_void) {
    // SAFETY: `context` is the box `later` or `on_main` leaked, run once.
    let work = unsafe { Box::from_raw(context.cast::<Box<dyn FnOnce()>>()) };
    work();
}

/// Runs `work` on the main thread after `delay_ms`, asked from the main thread: what it holds never
/// crosses to another.
fn later(delay_ms: i64, work: Box<dyn FnOnce()>) {
    debug_assert!(
        on_main_thread(),
        "`later` is the main thread's; use `on_main`"
    );
    dispatch(delay_ms, Box::into_raw(Box::new(work)).cast(), run_boxed);
}

/// Runs `work` on the main thread, asked from any thread (CEF's network thread asks this way).
fn on_main(work: Box<dyn FnOnce() + Send>) {
    let work: Box<dyn FnOnce()> = work;
    dispatch(0, Box::into_raw(Box::new(work)).cast(), run_boxed);
}

/// The browser and callback of a server's sign-in, taken from Chromium's network thread, where it asks
/// (`auth_credentials`), to the main thread, where its page is.
struct SignInCrossing(Browser, AuthCallback);

// SAFETY: a `Browser` and an `AuthCallback` are CEF's reference-counted objects, whose counts are atomic
// and whose methods CEF lets any thread of the browser process call; nothing else crosses in this.
unsafe impl Send for SignInCrossing {}

impl SignInCrossing {
    /// What crossed. A closure that calls this holds the whole `SignInCrossing`, which is `Send`, rather
    /// than its fields alone, which are not.
    fn into_inner(self) -> (Browser, AuthCallback) {
        (self.0, self.1)
    }
}

/// The latest of the pumps CEF asked for: each ask replaces the one before, as `cefclient`'s timer does.
static PUMP_TICKET: AtomicU64 = AtomicU64::new(0);

/// Does CEF's work after `delay_ms`, in place of any pump asked for before, from any thread.
fn schedule_pump(delay_ms: i64) {
    extern "C" fn due(context: *mut c_void) {
        if context as u64 == PUMP_TICKET.load(Ordering::Acquire) {
            pump();
        }
    }
    let delay = delay_ms.clamp(0, PUMP_MS);
    let ticket = PUMP_TICKET.fetch_add(1, Ordering::AcqRel).wrapping_add(1);
    dispatch(delay, ticket as usize as *mut c_void, due);
}

thread_local! {
    static PUMPING: Cell<bool> = const { Cell::new(false) };
    /// CEF asked for its work while it was being done: it is done again right after.
    static AGAIN: Cell<bool> = const { Cell::new(false) };
}

/// The work CEF asked for, done on the main thread, and never inside itself.
fn pump() {
    if SHUT.load(Ordering::Acquire) {
        return;
    }
    if PUMPING.with(|pumping| pumping.replace(true)) {
        AGAIN.with(|again| again.set(true));
        return;
    }
    // A press is said before the work that brings the page's click it begins.
    #[cfg(target_os = "linux")]
    bark_desktop::poll_presses();
    do_message_loop_work();
    #[cfg(target_os = "linux")]
    desktop::drain_events();
    PUMPING.with(|pumping| pumping.set(false));
    if AGAIN.with(|again| again.replace(false)) {
        schedule_pump(0);
    }
}

/// The longest CEF waits for its work while it has any, as `cefclient`'s pump does.
const PUMP_MS: i64 = 1000 / 30;

/// Whether Chromium has anything under way that its work moves along: a page, one being made or closed,
/// a download, or a request of the shell's.
fn busy() -> bool {
    PENDING.with(Cell::get) > 0
        || with(|state| {
            !state.pages.is_empty()
                || !state.making.is_empty()
                || !state.closing.is_empty()
                || !state.parked.is_empty()
                || !state.downloads.is_empty()
                || !state.held.is_empty()
                || !state.sweepers.is_empty()
        })
        .unwrap_or(false)
}

/// Keeps the pump going while Chromium is busy, at `PUMP_MS`, beside the work CEF schedules.
fn heartbeat() {
    if SHUT.load(Ordering::Acquire) || !busy() {
        BEATING.with(|beating| beating.set(false));
        return;
    }
    pump();
    later(PUMP_MS, Box::new(heartbeat));
}
thread_local!(static BEATING: Cell<bool> = const { Cell::new(false) });

/// Starts the heartbeat, when it is not going.
fn beat() {
    if !BEATING.with(|beating| beating.replace(true)) {
        later(0, Box::new(heartbeat));
    }
}

fn emit(tag: &str, id: i64, mut fields: Value) {
    if let Value::Object(map) = &mut fields {
        map.insert("_tag".into(), tag.into());
        map.insert("id".into(), id.into());
        map.insert("engine".into(), "chromium".into());
    }
    let mut out = std::io::stdout().lock();
    let _ = writeln!(out, "{fields}");
    let _ = out.flush();
}

fn reply(serial: i64, result: Result<Value, String>) {
    match result {
        Ok(value) => emit("Result", serial, json!({ "value": value })),
        Err(error) => emit("Result", serial, json!({ "value": null, "error": error })),
    }
}

thread_local!(static PENDING: Cell<usize> = const { Cell::new(0) });

/// A request of the shell's, answered exactly once: one let go unanswered answers that it failed.
pub(crate) struct Pending {
    pub(crate) serial: i64,
    answered: Cell<bool>,
}

impl Pending {
    fn new(serial: i64) -> Self {
        PENDING.with(|pending| pending.set(pending.get() + 1));
        beat();
        Pending {
            serial,
            answered: Cell::new(false),
        }
    }

    pub(crate) fn answer(&self, result: Result<Value, String>) {
        if !self.answered.replace(true) {
            PENDING.with(|pending| pending.set(pending.get().saturating_sub(1)));
            reply(self.serial, result);
        }
    }
}

impl Drop for Pending {
    fn drop(&mut self) {
        self.answer(Err("Chromium let the request go".into()));
    }
}

/// Work to do once, as soon as the queue gets to it, when CEF says it is done or lets go of what was to
/// say so.
struct Then(RefCell<Option<Box<dyn FnOnce()>>>);

impl Then {
    fn new(work: impl FnOnce() + 'static) -> Self {
        Then(RefCell::new(Some(Box::new(work))))
    }

    fn run(&self) {
        if let Some(work) = self.0.borrow_mut().take() {
            later(0, work);
        }
    }
}

impl Drop for Then {
    fn drop(&mut self) {
        self.run();
    }
}

/// The container the native host made for a page, which Rust holds until Chromium is done with it.
#[derive(Clone, Copy)]
struct Container(*mut c_void);
impl Container {
    fn child(self) -> WindowInfo {
        // Use the embedded browser style for native child windows. The Chrome
        // runtime expects a tab strip and a Chrome-owned top-level window.
        let info = WindowInfo {
            #[cfg(not(target_os = "macos"))]
            runtime_style: RuntimeStyle::ALLOY,
            ..Default::default()
        };
        info.set_as_child(
            self.handle(),
            &Rect {
                x: 0,
                y: 0,
                width: 1,
                height: 1,
            },
        )
    }

    fn handle(self) -> sys::cef_window_handle_t {
        #[cfg(target_os = "macos")]
        {
            self.0.cast()
        }
        #[cfg(target_os = "linux")]
        {
            self.0 as u64
        }
        #[cfg(target_os = "windows")]
        {
            sys::HWND(self.0.cast())
        }
    }
}

/// Closes the browser `key`, which is closing: Chromium is told, and its view goes unless the close
/// already took it (CEF may close the browser, and Swift get its container back, before `close_browser`
/// returns).
fn close(browser: &Browser, key: i32, container: Option<Container>) {
    if let Some(host) = browser.host() {
        host.close_browser(1);
    }
    let open = with(|state| state.closing.contains_key(&key)).unwrap_or(false);
    if let Some(container) = container.filter(|_| open) {
        teardown(container);
    }
}

/// How a page got where it is among its Back and Forward (`step` in `transport.ts`): where it is, and the
/// address of each entry, which tells a step along them from a new one.
#[derive(Default, Clone, Debug, PartialEq)]
struct Trail {
    index: i32,
    total: i32,
    urls: Vec<String>,
}

/// What to do with the DevTools protocol's answer to a message a page sent.
type Answer = Box<dyn FnOnce(i64, Result<Value, String>)>;

/// The search the shell last asked of a page: what it found is told under its request.
#[derive(Default)]
struct Search {
    text: String,
    request: i64,
    /// The match Chromium last said is the active one, counted from 1.
    active: i32,
    /// How many matches there are, once Chromium has finished counting.
    matches: Option<i32>,
    /// Whether it goes toward the end of the page.
    forward: bool,
    /// Whether it was stepped to its first match: Chromium counts a page that is not in the key window
    /// without making any match the active one.
    stepped: bool,
}

struct Page {
    browser: Browser,
    container: Container,
    /// Its Back and Forward as last told.
    trail: Trail,
    loading: bool,
    /// The load that failed: the end of it is said as that, not as a finish. A later document at another
    /// address clears it, so a load another cut short does not keep the next from finishing, and so does
    /// any document after a load that was only stopped (`aborted`), which shows no page of its failure.
    failed: Option<Failure>,
    /// How many documents it has committed, to tell an address change of a new document from one in it.
    commits: u64,
    url: String,
    /// Where its main frame is going, from when it starts until it commits.
    navigating: Option<String>,
    /// Whether the shell sent it anywhere yet: until then it shows nothing, and says nothing.
    navigated: bool,
    /// Whether it asked to close (`window.close()`), which is said to the shell once.
    close_asked: bool,
    /// The shell closes it as a person would (`tryClose`): a `beforeunload` that asks to stay asks the
    /// shell (`Leave`), and the close, once the page may go, is said as `Close`.
    trying_close: bool,
    /// What Chromium waits on while the page hangs (`Unresponsive`), until the shell answers (`hang`) or
    /// the page answers again.
    unresponsive: Option<UnresponsiveProcessCallback>,
    /// The search the shell last asked of it.
    find: Search,
    /// The isolated worlds made in its document, by the shell's number for each.
    worlds: HashMap<i64, i64>,
    /// The profile it is in, whose downloads and data are its.
    profile: String,
    /// When the person last answered its question about another app: until `EXTERNAL_QUIET_MS` after,
    /// it asks none, as a page that asks again as soon as it hears no would ask forever.
    external_answered: Option<Instant>,
    /// The pictures asked of it after the one Chromium is taking (`capture`), or none while it takes none.
    /// Those still waiting when it goes are answered that they failed.
    captures: Option<VecDeque<(Rc<Pending>, Option<f64>)>>,
    /// The identifiers of the blocking scripts its documents run (`install_blocking`), while it has them.
    blocking_scripts: Vec<String>,
    /// Whether its documents run no blocking script, as its site is paused in its profile: it has none
    /// while it is going to or showing such a site.
    blocking_off: bool,
    /// Whether it is changing that script now, and whether the script changed again meanwhile: one change
    /// at a time, so none is added twice or left behind.
    blocking_busy: bool,
    blocking_again: bool,
    /// A reload asked for while it changed the script (`fromOrigin` or not), made once the new one is in:
    /// pausing blocking on a site reloads the page, which must run without the script.
    blocking_reload: Option<bool>,

    _observer: Option<Registration>,
}

/// A page the shell asked for that Chromium has not made yet: waiting for Chromium's context, or made
/// and not yet given (`on_after_created`).
struct Making {
    container: Container,
    profile: String,
    cmd: Value,
    /// Given to Chromium to make.
    submitted: bool,
    /// The shell let it go meanwhile: it closes as it is made.
    dropped: bool,
    /// Where the shell sent it before Chromium made it: it is made there, or goes there once made.
    url: Option<String>,
    /// It was made at the address the shell sent it to.
    sent: bool,
}

/// A main frame's load that failed, at `url`.
struct Failure {
    url: String,
    /// Stopped (`ERR_ABORTED`) rather than failed: Chromium shows nothing for it, so the next document,
    /// even at the same address (a reload), is not its error page.
    aborted: bool,
}

/// Chromium's error for a load that was stopped, or replaced by another.
const ERR_ABORTED: i32 = -3;

/// A question a page waits on, until the shell answers it with its serial (`transport.ts`).
enum Question {
    SignIn(AuthCallback),
    Trust(Callback),
    Media(MediaAccessCallback, u32),
    /// A prompt, with CEF's id for it, which it names when the prompt is gone without an answer.
    Prompt(PermissionPromptCallback, u64),
    External(String),
    /// "Leave site?" as the shell closes the page (`tryClose`): `true` leaves.
    Leave(JsdialogCallback),
}

/// What a download does next, done once the state is let go, since CEF may call back into it.
#[derive(Debug, PartialEq)]
enum Step<B, I> {
    /// It is written to the path the shell chose.
    Place(B, String),
    /// What waits to hear where it goes is let go unanswered, which is how CEF cancels it before then.
    Let(B),
    Cancel(I),
    Pause(I),
    Resume(I),
}

/// One download's own state, from the first word of it Chromium says (`on_before_download` and
/// `on_download_updated` come in either order) to its end. `B` waits to hear where it goes, and `I`
/// pauses, resumes and cancels it.
struct Flow<B, I> {
    before: Option<B>,
    item: Option<I>,
    /// Chromium was told where it goes, and writes it there until it is cancelled through `item`.
    placed: bool,
    cancelled: bool,
    /// A pause or resume the shell asked for before Chromium gave what does it.
    paused: Option<bool>,
}

impl<B, I> Default for Flow<B, I> {
    fn default() -> Self {
        Flow {
            before: None,
            item: None,
            placed: false,
            cancelled: false,
            paused: None,
        }
    }
}

impl<B, I: Clone> Flow<B, I> {
    /// Chromium waits to hear where the download goes.
    fn before(&mut self, callback: B) -> Vec<Step<B, I>> {
        if self.cancelled {
            return vec![Step::Let(callback)];
        }
        self.before = Some(callback);
        vec![]
    }

    /// Chromium gave what pauses, resumes and cancels it: what the shell asked of it before is done now.
    fn item(&mut self, callback: I) -> Vec<Step<B, I>> {
        let first = self.item.replace(callback.clone()).is_none();
        if !first {
            return vec![];
        }
        if self.cancelled {
            return vec![Step::Cancel(callback)];
        }
        match self.paused.take() {
            Some(true) => vec![Step::Pause(callback)],
            Some(false) => vec![Step::Resume(callback)],
            None => vec![],
        }
    }

    /// The shell chose where it goes.
    fn to(&mut self, path: String) -> Vec<Step<B, I>> {
        if self.cancelled {
            return vec![];
        }
        let Some(before) = self.before.take() else {
            return vec![];
        };
        self.placed = true;
        vec![Step::Place(before, path)]
    }

    /// The shell does not want it.
    fn cancel(&mut self) -> Vec<Step<B, I>> {
        if std::mem::replace(&mut self.cancelled, true) {
            return vec![];
        }
        let mut steps = Vec::new();
        if let Some(before) = self.before.take() {
            steps.push(Step::Let(before));
        }
        if let Some(item) = &self.item {
            steps.push(Step::Cancel(item.clone()));
        }
        steps
    }

    /// The shell paused it, or resumed it.
    fn pause(&mut self, pause: bool) -> Vec<Step<B, I>> {
        if self.cancelled {
            return vec![];
        }
        match &self.item {
            Some(item) if pause => vec![Step::Pause(item.clone())],
            Some(item) => vec![Step::Resume(item.clone())],
            None => {
                self.paused = Some(pause);
                vec![]
            }
        }
    }
}

type DownloadStep = Step<BeforeDownloadCallback, DownloadItemCallback>;

/// A download, by Chromium's id for it, from the first word of it until it ends.
#[derive(Default)]
struct Download {
    flow: Flow<BeforeDownloadCallback, DownloadItemCallback>,
    /// The shell was told of it (`Download`), and is told how it ends.
    announced: bool,
    profile: String,
    /// The browser it came from, by CEF's identifier: one the shell lets go meanwhile is kept until it
    /// ends (`parked`).
    browser: Option<i32>,
}

fn run_steps(steps: Vec<DownloadStep>) {
    for step in steps {
        match step {
            Step::Place(before, path) => before.cont(Some(&CefString::from(path.as_str())), 0),
            Step::Let(before) => drop(before),
            Step::Cancel(item) => item.cancel(),
            Step::Pause(item) => item.pause(),
            Step::Resume(item) => item.resume(),
        }
    }
}

#[derive(Default)]
struct State {
    pages: HashMap<i64, Page>,
    /// Each browser's page, by CEF's identifier for it.
    ids: HashMap<i32, i64>,
    /// The pages asked for and not made yet.
    making: HashMap<i64, Making>,
    /// The order pages waiting for Chromium's context were asked for in.
    queue: Vec<i64>,
    /// Browsers on their way out, by CEF's identifier, with the page each was and its container, which
    /// is given back once the browser is gone (`on_before_close`).
    closing: HashMap<i32, (i64, Option<Container>)>,
    /// Each profile's request context: its cookies, cache and storage.
    contexts: HashMap<String, RequestContext>,
    /// Where persistent profiles keep their data, under the folder CEF was started with.
    root: PathBuf,
    next_message: i32,
    /// What each DevTools message sent waits to do with its answer, by the message's id, with the browser
    /// it went to (CEF's identifier) and the shell's page that browser is (0 for a sweeper's).
    answers: HashMap<i32, (i32, i64, Answer)>,
    /// Whether Chromium's context is up: a browser made before is not made (`on_context_initialized`).
    ready: bool,
    /// What the shell asked of a session before then, done as it is.
    held: Vec<Value>,
    /// The questions pages wait on, by serial, with the page that asked.
    questions: HashMap<i64, (i64, Question)>,
    last_question: i64,
    downloads: HashMap<u32, Download>,
    /// Downloads that ended: what Chromium says of one after is not heard.
    ended: HashSet<u32>,
    /// Downloads the shell started (`download`), by the browser and address they started in: those are
    /// no page's.
    starting: Vec<(i32, String)>,
    /// The id the next download that never began is given, from `REFUSED_DOWNLOADS`.
    refused: i64,
    /// Each profile's known origins (`Known`), from when its request context is made.
    known: HashMap<String, Known>,
    /// The sweepers made, by their id (`SWEEPERS`), until they close.
    sweepers: HashMap<i64, Sweeper>,
    next_sweeper: i64,
    /// Browsers the shell let go while a download of theirs was arriving, by CEF's identifier, with the
    /// shell's id the page had and its view: kept, on a blank page, until their downloads end
    /// (`unpark`), as Chromium stops telling of a download once the browser it came from is gone.
    parked: HashMap<i32, (i64, Browser, Container)>,
    /// Browsers running their `unload` as they close (`dispose` with `unload`), by CEF's identifier, until
    /// they are gone or have had `UNLOAD_GIVE_UP_MS`: closed at once if Chromium shuts down first.
    unloading: HashMap<i32, Browser>,
    /// The dialogs pages wait on, by the token Swift answers with, with the page that showed each.
    #[cfg(target_os = "macos")]
    dialogs: HashMap<u64, (i64, JsdialogCallback)>,
    #[cfg(target_os = "macos")]
    next_dialog: u64,
}

thread_local!(static STATE: RefCell<Option<State>> = const { RefCell::new(None) });

fn with<R>(f: impl FnOnce(&mut State) -> R) -> Option<R> {
    STATE.with(|state| state.borrow_mut().as_mut().map(f))
}

/// The shell's page that `browser` is, while it is the shell's.
fn page_of(browser: Option<&mut Browser>) -> Option<i64> {
    let id = browser?.identifier();
    with(|state| state.ids.get(&id).copied()).flatten()
}

/// The page, once the shell sent it somewhere: what Chromium does before (its empty first document) is
/// not the shell's to hear.
fn shown_page(browser: Option<&mut Browser>) -> Option<i64> {
    let id = page_of(browser)?;
    with(|state| state.pages.get(&id).is_some_and(|page| page.navigated))
        .unwrap_or(false)
        .then_some(id)
}

/// Starts CEF on first use, with its data in `root` (the profile folder's `Chromium`).
fn start(root: &str) -> bool {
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
    let unloading: Vec<(i32, Option<Container>)> = with(|state| {
        state
            .unloading
            .keys()
            .map(|key| (*key, state.closing.get(key).and_then(|(_, container)| *container)))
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
    // No run loop turns while the app quits: what CEF's work lets go of goes in a pool of its own.
    let work = || {
        shutdown_work();
        std::thread::sleep(Duration::from_millis(5));
    };
    let deadline = Instant::now() + Duration::from_secs(2);
    while open() && Instant::now() < deadline {
        work();
    }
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
    let deadline = Instant::now() + Duration::from_secs(1);
    while flushing.get() > 0 && Instant::now() < deadline {
        work();
    }
    // What CEF objects the state holds are let go before CEF goes, and the work that lets them go done.
    let state = STATE.with(|state| state.borrow_mut().take());
    drop(state);
    let deadline = Instant::now() + Duration::from_millis(SETTLE_MS);
    while Instant::now() < deadline {
        work();
    }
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
    static SHUT_DOWN: AtomicBool = AtomicBool::new(false);
    std::thread::spawn(|| {
        std::thread::sleep(Duration::from_millis(SHUTDOWN_MS));
        if !SHUT_DOWN.load(Ordering::Acquire) {
            eprintln!("Chromium's shutdown took over {SHUTDOWN_MS} ms: Bark ends without it");
            // SAFETY: ends the process at once, as Rune's own fast exit does.
            unsafe extern "C" {
                fn _exit(code: i32) -> !;
            }
            unsafe { _exit(0) }
        }
    });
    cef::shutdown();
    SHUT_DOWN.store(true, Ordering::Release);
}

/// How long CEF's shutdown is given before the process ends without it: far beyond what it takes, so a
/// slow disk or a large profile is never cut off while it writes, and a hang still ends.
const SHUTDOWN_MS: u64 = 5000;

wrap_completion_callback! {
    struct BarkFlushed {
        flushing: Rc<Cell<usize>>,
    }

    impl CompletionCallback {
        fn on_complete(&self) {
            self.flushing.set(self.flushing.get().saturating_sub(1));
        }
    }
}

/// How long CEF's work goes on after the last page closed, for what the pages held to be let go.
const SETTLE_MS: u64 = 150;

/// Chromium's profile preferences Bark sets on every request context, which a switch or feature cannot.
/// `translate.enabled`: Chromium 158 has no `Translate` feature to turn off, so Translate's offer and the
/// language list it fetches from Google are turned off as Chrome's own setting does.
const PROFILE_PREFS: &[(&str, bool)] = &[("translate.enabled", false)];

/// Sets `PROFILE_PREFS` on a request context once it is up: set before, Chromium refuses them.
fn set_profile_prefs(context: &RequestContext, which: &str) {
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
        if std::env::var("BARK_TRIAL_SMOKE").as_deref() == Ok("1") {
            let held = context
                .preference(Some(&key))
                .map(|value| value.bool() != 0);
            eprintln!("bark-chromium: preference {name} {held:?} ({which})");
        }
    }
}

/// The profile's request context: on disk under its `store` for a persistent profile, in memory otherwise.
fn context(state: &mut State, profile: &str, store: Option<&str>) -> Option<RequestContext> {
    if let Some(found) = state.contexts.get(profile) {
        return Some(found.clone());
    }
    let cache = store
        .map(|store| state.root.join(store).to_string_lossy().into_owned())
        .unwrap_or_default();
    let settings = RequestContextSettings {
        cache_path: CefString::from(cache.as_str()),
        persist_session_cookies: 1,
        ..Default::default()
    };
    let made =
        request_context_create_context(Some(&settings), Some(&mut BarkContext::new(profile.into())))?;
    state.contexts.insert(profile.into(), made.clone());
    let file = store.map(|store| state.root.join(store).join(ORIGINS_FILE));
    state
        .known
        .entry(profile.into())
        .or_insert_with(|| Known::load(file));
    Some(made)
}

fn string(cmd: &Value, key: &str) -> Option<String> {
    cmd.get(key).and_then(Value::as_str).map(str::to_owned)
}

fn apply(cmd: &Value, view: *mut c_void) {
    let op = cmd.get("op").and_then(Value::as_str).unwrap_or_default();
    let id = cmd.get("id").and_then(Value::as_i64).unwrap_or_default();
    let serial = cmd.get("serial").and_then(Value::as_i64);
    match op {
        "create" => create(cmd, id, view),
        "cookies" | "setCookies" | "clear" => {
            let Some(serial) = serial else { return };
            session(op, cmd, serial)
        }
        "download" => start_download(cmd),
        "extensions" => {
            if let Some(serial) = serial {
                match string(cmd, "action").as_deref() {
                    Some("run") => run_action(cmd, serial),
                    Some("state") => action_state(cmd, serial),
                    _ => extensions::request(cmd, serial),
                }
            }
        }
        "downloadTo" | "downloadPause" | "downloadResume" | "downloadCancel" => {
            let Some(download) = cmd.get("download").and_then(Value::as_i64) else {
                return;
            };
            download_command(op, cmd, download)
        }
        "credentials" | "trust" | "external" | "permission" | "leave" => {
            if let Some(serial) = serial {
                answer(op, cmd, id, serial)
            }
        }
        "retire" => {
            if let Some(profile) = string(cmd, "profile") {
                retire(&profile)
            }
        }
        "dispose" => dispose(id, cmd.get("unload").and_then(Value::as_bool) == Some(true)),
        "blocking" => set_blocking(cmd),
        "blockingPaused" => set_blocking_paused(cmd),
        "navigate" if with(|state| state.making.contains_key(&id)) == Some(true) => {
            // Sent somewhere before Chromium made it: it is made there, or goes there once made.
            let url = string(cmd, "url");
            with(|state| {
                if let Some(making) = state.making.get_mut(&id) {
                    making.url = url
                }
            });
        }
        _ => {
            let Some(browser) =
                with(|state| state.pages.get(&id).map(|page| page.browser.clone())).flatten()
            else {
                if let Some(serial) = serial {
                    reply(serial, Err("No such page".into()));
                }
                return;
            };
            page_command(op, cmd, id, serial, &browser);
        }
    }
}

/// The browser of the shell's page `page` in `cmd`, and the extension it names.
fn action_target(cmd: &Value) -> Option<(i32, String)> {
    let page = cmd.get("page").and_then(Value::as_i64)?;
    let extension = string(cmd, "extension")?;
    let browser =
        with(|state| state.pages.get(&page).map(|page| page.browser.identifier())).flatten()?;
    Some((browser, extension))
}

/// A click on an extension's toolbar button over a page, run by Chrome (`tabs.rs`): answered with
/// `{ popup }` when its popup is to show, `{ sidePanel: true }` for its side panel and `{}` when the
/// extension was told, or with null when Chrome cannot run it (stock CEF, or no such page).
fn run_action(cmd: &Value, serial: i64) {
    let clicked =
        action_target(cmd).and_then(|(browser, extension)| tabs::run_action(browser, &extension));
    reply(
        serial,
        Ok(match clicked {
            None => Value::Null,
            Some(tabs::Clicked::Done) => json!({}),
            Some(tabs::Clicked::Popup(url)) => json!({ "popup": url }),
            Some(tabs::Clicked::SidePanel) => json!({ "sidePanel": true }),
        }),
    )
}

/// What an extension's toolbar button shows over a page (`tabs.rs`), or null.
fn action_state(cmd: &Value, serial: i64) {
    let state =
        action_target(cmd).and_then(|(browser, extension)| tabs::action_state(browser, &extension));
    reply(serial, Ok(state.unwrap_or(Value::Null)))
}

/// An extension's toolbar button changed, over one page or (`page` 0) every page.
extern "C" fn action_changed(extension: *const c_char, browser: i32) {
    if extension.is_null() {
        return;
    }
    // SAFETY: the patch gives a C string that lives through the call.
    let extension = unsafe { CStr::from_ptr(extension) }
        .to_string_lossy()
        .into_owned();
    let page = with(|state| state.ids.get(&browser).copied())
        .flatten()
        .unwrap_or(0);
    emit(
        "ActionChanged",
        0,
        json!({ "extension": extension, "page": page }),
    );
}

/// The page `id` failed to be made: the shell hears so, and Swift gets its container back.
fn failed(id: i64, container: Option<Container>, message: &str) {
    emit("Failed", id, json!({ "message": message }));
    if let Some(container) = container {
        release(id, container);
    }
}

fn create(cmd: &Value, id: i64, view: *mut c_void) {
    let container = (!view.is_null()).then_some(Container(view));
    let (Some(profile), Some(root)) = (string(cmd, "profile"), string(cmd, "root")) else {
        return failed(id, container, "A Chromium page needs a profile");
    };
    let Some(container) = container.filter(|_| start(&root)) else {
        return failed(id, container, "Chromium is unavailable");
    };
    let known = with(|state| state.pages.contains_key(&id) || state.making.contains_key(&id));
    if known == Some(true) {
        return failed(id, Some(container), "The page is already made");
    }
    let ready = with(|state| {
        state.making.insert(
            id,
            Making {
                container,
                profile,
                cmd: cmd.clone(),
                submitted: false,
                dropped: false,
                url: None,
                sent: false,
            },
        );
        state.queue.push(id);
        state.ready
    })
    .unwrap_or(false);
    if ready {
        submit(id);
    }
}

/// Gives Chromium the page `id` to make, once its context is up.
fn submit(id: i64) {
    let found = with(|state| {
        state.queue.retain(|queued| *queued != id);
        let making = state.making.get_mut(&id)?;
        if making.submitted {
            return None;
        }
        making.submitted = true;
        let store = string(&making.cmd, "store");
        let popup = string(&making.cmd, "popup").as_deref() == Some("1");
        let (container, profile, url) =
            (making.container, making.profile.clone(), making.url.take());
        making.sent = url.is_some();
        Some((
            container,
            url,
            popup,
            context(state, &profile, store.as_deref()),
        ))
    })
    .flatten();
    let Some((container, url, popup, context)) = found else {
        return;
    };
    let undo = || with(|state| state.making.remove(&id));
    let Some(mut context) = context else {
        undo();
        return failed(
            id,
            Some(container),
            "Chromium has no session for the profile",
        );
    };
    let info = container.child();
    // With Bark's patch, a page is a tab of Chrome's in a Chrome window that is the container's window
    // (`tabs.rs`); in stock CEF, Chrome style with a parent view is refused and the page is Alloy style.
    // An extension's popup is no tab, and stays Alloy style.
    let info = if tabs::available() && !popup {
        WindowInfo {
            runtime_style: RuntimeStyle::from(sys::cef_runtime_style_t::CEF_RUNTIME_STYLE_CHROME),
            ..info
        }
    } else {
        info
    };
    let mut client = BarkClient::make(id);
    let settings = BrowserSettings::default();
    // With no address, Chromium makes the page with nothing in it, and no entry in its Back and
    // Forward. Made on Chromium's turn: the page is the shell's once it is (`on_after_created`).
    let url = url.map(|url| CefString::from(url.as_str()));
    if browser_host_create_browser(
        Some(&info),
        Some(&mut client),
        url.as_ref(),
        Some(&settings),
        None,
        Some(&mut context),
    ) != 1
    {
        undo();
        failed(id, Some(container), "Chromium could not make the page");
    }
}

/// What became of a page Chromium made.
enum Made {
    /// The shell's from now on, with where it was sent while Chromium made it, the media player's script
    /// it runs in every document and Bark's isolated world's (`isolated-page.ts`), when the shell gave
    /// them, and whether it is an extension's popup.
    Live(Option<String>, Option<String>, Option<String>, bool),
    Close(Option<Container>),
}

/// The page Chromium made for the shell's `id`, which commands reach from now on, unless the shell let it
/// go meanwhile.
fn made(id: i64, browser: Browser) {
    let key = browser.identifier();
    let observer = browser.host().and_then(|host| {
        let mut observer = BarkDevTools::new();
        host.add_dev_tools_message_observer(Some(&mut observer))
    });
    let outcome = with(|state| match state.making.remove(&id) {
        Some(making) if !making.dropped => {
            state.ids.insert(key, id);
            // Made at an address, or with one still to go to: either way the shell sent it there.
            let sent = making.sent || making.url.is_some();
            state.pages.insert(
                id,
                Page {
                    browser: browser.clone(),
                    container: making.container,
                    trail: Trail::default(),
                    loading: false,
                    failed: None,
                    commits: 0,
                    url: String::new(),
                    navigating: None,
                    navigated: sent,
                    close_asked: false,
                    trying_close: false,
                    unresponsive: None,
                    find: Search::default(),
                    worlds: HashMap::new(),
                    profile: making.profile,
                    external_answered: None,
                    captures: None,
                    blocking_scripts: Vec::new(),
                    blocking_off: false,
                    blocking_busy: false,
                    blocking_again: false,
                    blocking_reload: None,
                    _observer: observer,
                },
            );
            let popup = string(&making.cmd, "popup").as_deref() == Some("1");
            Made::Live(
                making.url,
                string(&making.cmd, "mediaScript"),
                string(&making.cmd, "isolatedScript"),
                popup,
            )
        }
        making => {
            let container = making.map(|making| making.container);
            state.closing.insert(key, (id, container));
            Made::Close(container)
        }
    });
    match outcome {
        Some(Made::Live(url, media, isolated, popup)) => {
            #[cfg(not(target_os = "macos"))]
            desktop::created(id, &browser);
            emit("Ready", id, json!({}));
            tabs::watch_actions(key, action_changed);
            let load = move |browser: &Browser| {
                if let (Some(url), Some(frame)) = (url, browser.main_frame()) {
                    frame.load_url(Some(&CefString::from(url.as_str())));
                }
            };
            // Its first page runs the scripts too: it loads once they are in.
            let then: Box<dyn FnOnce(i64)> = Box::new(move |id| {
                let browser =
                    with(|state| state.pages.get(&id).map(|page| page.browser.clone())).flatten();
                if let Some(browser) = browser {
                    load(&browser)
                }
            });
            match media {
                // Its first page runs the script too: it loads once the script is in. A page made at its
                // address has its first document before then, as Chromium puts a page's agent in only with
                // a document: the script runs in that document too, so a tab opened at a site reports its
                // media and says when its Widevine fails. The script runs once a document, so one that ran
                // it already is left be. A popup's own script, before the media player's, is not run again.
                Some(script) => install_media(
                    id,
                    script.clone(),
                    Box::new(move |id| {
                        let isolated_first = isolated.clone();
                        install_isolated(
                            id,
                            isolated,
                            Box::new(move |id| {
                                let committed =
                                    with(|state| state.pages.get(&id).map(|page| page.commits > 0)).flatten();
                                let Some(committed) = committed else {
                                    return;
                                };
                                if committed && !popup {
                                    devtools(
                                        id,
                                        "Runtime.evaluate",
                                        json!({ "expression": script }),
                                        Box::new(|_, _| {}),
                                    );
                                    if let Some(isolated) = isolated_first {
                                        run_isolated(id, isolated);
                                    }
                                }
                                then(id)
                            }),
                        )
                    }),
                ),
                // No media script, but the blocking script still runs in its documents.
                None if !blocking_scripts().is_empty() => devtools(
                    id,
                    "Page.enable",
                    json!({}),
                    Box::new(move |id, _| install_blocking(id, true, then)),
                ),
                None => then(id),
            }
        }
        // Closed once CEF is done making it: it goes on with the browser after `on_after_created`.
        Some(Made::Close(container)) => later(0, Box::new(move || close(&browser, key, container))),
        None => {}
    }
}

/// How long a page the shell let go may take over its `beforeunload` and `unload` (`dispose` with
/// `unload`) before it is closed without them.
const UNLOAD_GIVE_UP_MS: i64 = 5000;

/// The shell let the page `id` go: one not made yet is never made, and one made closes. Whatever it
/// waited on is answered, now, as refused. With `unload` the page first runs its `beforeunload` (answered
/// Leave, never asked: `on_before_unload_dialog`) and its `unload`, for `UNLOAD_GIVE_UP_MS` at most, so
/// what a site saves as it closes is saved. One with a download arriving is kept until it ends (`parked`).
fn dispose(id: i64, unload: bool) {
    enum Gone {
        Queued(Container),
        Live(Box<Page>),
        Parked(Box<Page>),
    }
    let gone = with(|state| {
        if let Some(making) = state.making.get_mut(&id) {
            if making.submitted {
                making.dropped = true;
                return None;
            }
            state.queue.retain(|queued| *queued != id);
            return state
                .making
                .remove(&id)
                .map(|making| Gone::Queued(making.container));
        }
        let page = state.pages.remove(&id)?;
        let key = page.browser.identifier();
        state.ids.remove(&key);
        state.starting.retain(|(at, _)| *at != key);
        if state.downloads.values().any(|download| download.browser == Some(key)) {
            state.parked.insert(key, (id, page.browser.clone(), page.container));
            return Some(Gone::Parked(Box::new(page)));
        }
        state.closing.insert(key, (id, Some(page.container)));
        Some(Gone::Live(Box::new(page)))
    })
    .flatten();
    match gone {
        Some(Gone::Queued(container)) => release(id, container),
        Some(Gone::Live(page) | Gone::Parked(page)) => {
            forget_questions(id);
            #[cfg(target_os = "macos")]
            forget_dialogs(id);
            sound::forget(id);
            // The windows it opened close with it, as a WebKit page's do.
            popups::close_of(Some(id));
            let key = page.browser.identifier();
            for (asked, then) in take_answers(key) {
                then(asked, Err("The page closed".into()));
            }
            let parked = with(|state| state.parked.contains_key(&key)).unwrap_or(false);
            if parked {
                // Its page goes, running its `unload`, and the browser stays, out of sight, for its downloads.
                hide_parked(&page.container);
                if let Some(frame) = page.browser.main_frame() {
                    frame.load_url(Some(&CefString::from("about:blank")));
                }
            } else if !with(|state| state.closing.contains_key(&key)).unwrap_or(false) {
                // Its answered questions already closed it (`forget_questions`): it is gone.
            } else if unload {
                // It runs its `beforeunload` and `unload`, and its view goes once Chromium closes it
                // (`do_close`), or once it has had its time.
                with(|state| state.unloading.insert(key, page.browser.clone()));
                if let Some(host) = page.browser.host() {
                    host.close_browser(0);
                }
                let container = page.container;
                // Only the key is kept meanwhile: a browser gone sooner is not held on to.
                later(UNLOAD_GIVE_UP_MS, Box::new(move || give_up_unloading(key, Some(container))));
            } else {
                // Its view goes, which ends the browser whether or not Chromium asks (`do_close`).
                close(&page.browser, key, Some(page.container));
            }
        }
        None => {}
    }
}

/// The browser `key` had its time to run its `unload` (`dispose`), or Chromium shuts down: it closes now,
/// if it is still closing.
fn give_up_unloading(key: i32, container: Option<Container>) {
    let browser = with(|state| {
        let browser = state.unloading.remove(&key)?;
        state.closing.contains_key(&key).then_some(browser)
    })
    .flatten();
    if let Some(browser) = browser {
        close(&browser, key, container);
    }
}

/// The browser `key`, kept for its downloads (`parked`), closes once none of them is arriving, or now
/// with `now` (Chromium shuts down).
fn unpark(key: i32, now: bool) {
    let found = with(|state| {
        let arriving = state.downloads.values().any(|download| download.browser == Some(key));
        if arriving && !now {
            return None;
        }
        let (id, browser, container) = state.parked.remove(&key)?;
        state.closing.insert(key, (id, Some(container)));
        Some((browser, container))
    })
    .flatten();
    if let Some((browser, container)) = found {
        close(&browser, key, Some(container));
    }
}

/// The profile is gone: its session, and every download of its that is not done.
fn retire(profile: &str) {
    extensions::retire(profile);
    let keys: Vec<u32> = with(|state| {
        state.contexts.remove(profile);
        state.known.remove(profile);
        state
            .downloads
            .iter()
            .filter(|(_, download)| download.profile == profile)
            .map(|(key, _)| *key)
            .collect()
    })
    .unwrap_or_default();
    for key in keys {
        cancel_download(key);
    }
}

/// Chromium's zoom level for a factor: each level is 20% larger than the one before.
fn level(factor: f64) -> f64 {
    if factor > 0. {
        factor.ln() / 1.2f64.ln()
    } else {
        0.
    }
}

fn page_command(op: &str, cmd: &Value, id: i64, serial: Option<i64>, browser: &Browser) {
    let host = browser.host();
    match op {
        // Closed as a person closes it: Chromium runs its `beforeunload`, which may ask to stay
        // (`on_before_unload_dialog`), then its `unload`, and says the page may go (`do_close`), which the
        // shell hears as `Close`.
        "tryClose" => {
            with(|state| {
                state.pages.get_mut(&id).map(|page| {
                    page.trying_close = true;
                    page.close_asked = false;
                })
            });
            if let Some(host) = host {
                host.close_browser(0)
            }
        }
        // The shell's answer to `Unresponsive`: Chromium gives the page longer, and says so again if it
        // still hangs, or ends its renderer, which then goes as a crash does.
        "hang" => {
            let waiting = with(|state| state.pages.get_mut(&id)?.unresponsive.take()).flatten();
            if let Some(callback) = waiting {
                if cmd.get("kill").and_then(Value::as_bool) == Some(true) {
                    callback.terminate()
                } else {
                    callback.wait()
                }
            }
        }
        "navigate" => {
            let url = string(cmd, "url").unwrap_or_default();
            let offset = cmd.get("offset").and_then(Value::as_i64).unwrap_or(0);
            with(|state| state.pages.get_mut(&id).map(|page| page.navigated = true));
            // A step along its own Back and Forward, when the entry there is the one the shell means;
            // otherwise the address is loaded.
            let now = trail(browser);
            let along = (offset == -1 || offset == 1)
                && usize::try_from(i64::from(now.index) + offset)
                    .ok()
                    .and_then(|at| now.urls.get(at))
                    == Some(&url);
            if along && offset == -1 {
                browser.go_back()
            } else if along {
                browser.go_forward()
            } else if let Some(frame) = browser.main_frame() {
                frame.load_url(Some(&CefString::from(url.as_str())))
            }
        }
        "reload" => {
            let from_origin = cmd.get("fromOrigin").and_then(Value::as_bool) == Some(true);
            let held = with(|state| {
                state.pages.get_mut(&id).is_some_and(|page| {
                    if page.blocking_busy {
                        page.blocking_reload = Some(from_origin);
                    }
                    page.blocking_busy
                })
            }) == Some(true);
            if !held {
                if from_origin {
                    browser.reload_ignore_cache()
                } else {
                    browser.reload()
                }
            }
        }
        "focus" => {
            if let Some(host) = host {
                host.set_focus(1)
            }
        }
        "zoom" => {
            let factor = cmd.get("value").and_then(Value::as_f64).unwrap_or(1.);
            if let Some(host) = host {
                host.set_zoom_level(level(factor))
            }
        }
        // The site controls' Dark Mode: Chrome's own dark mode for web contents, which darkens a light page's
        // colours and images, for this page alone. Set through its DevTools session, which keeps it for every
        // document the page loads after, in this renderer or another; turned off, the override is cleared.
        "autoDark" => {
            let dark = cmd.get("value").and_then(Value::as_bool) == Some(true);
            devtools(
                id,
                "Emulation.setAutoDarkModeOverride",
                if dark {
                    json!({ "enabled": true })
                } else {
                    json!({})
                },
                Box::new(|id, answer| {
                    if let Err(error) = answer {
                        eprintln!("Page {id} could not be drawn dark: {error}");
                    }
                }),
            );
        }
        "mute" => {
            let muted = cmd.get("value").and_then(Value::as_bool) == Some(true);
            if let Some(host) = host {
                host.set_audio_muted(muted.into())
            }
        }
        "devtools" => {
            if let Some(host) = host {
                // A client of its own: given none, CEF gives Developer Tools the default one (`default_client`),
                // which would send it to the shell as a stray tab and close it.
                host.show_dev_tools(
                    Some(&WindowInfo::default()),
                    Some(&mut DevToolsClient::new()),
                    None,
                    None,
                )
            }
        }
        "print" => {
            if let Some(host) = host {
                host.print()
            }
        }
        "find" => {
            let text = string(cmd, "text").unwrap_or_default();
            let request = cmd.get("request").and_then(Value::as_i64).unwrap_or(0);
            let backwards = cmd.get("backwards").and_then(Value::as_bool) == Some(true);
            let next = with(|state| {
                state.pages.get_mut(&id).is_some_and(|page| {
                    let again = page.find.text == text;
                    page.find = Search {
                        text: text.clone(),
                        request,
                        forward: !backwards,
                        ..Search::default()
                    };
                    again
                })
            })
            .unwrap_or(false);
            if let Some(host) = host {
                host.find(
                    Some(&CefString::from(text.as_str())),
                    (!backwards).into(),
                    0,
                    next.into(),
                )
            }
        }
        "stopFind" => {
            let clear = cmd.get("clear").and_then(Value::as_bool) == Some(true);
            with(|state| {
                state
                    .pages
                    .get_mut(&id)
                    .map(|page| page.find = Search::default())
            });
            if let Some(host) = host {
                host.stop_finding(clear.into())
            }
        }
        "script" => {
            if let Some(serial) = serial {
                script(id, serial, cmd)
            }
        }
        "capture" => {
            if let Some(serial) = serial {
                capture(id, serial, cmd.get("maxWidth").and_then(Value::as_f64))
            }
        }
        // A link the page's owner let be a window (`popups.rs`).
        "popup" => {
            if let Some(url) = string(cmd, "url") {
                popups::open(id, browser, &url)
            }
        }
        // The sidebar's media player's buttons, and its progress bar (`media-page.ts`).
        "mediaAction" => {
            let action = string(cmd, "value").unwrap_or_default();
            if ["play", "pause", "previoustrack", "nexttrack"].contains(&action.as_str()) {
                media_call(id, "mediaAction", json!(action))
            }
        }
        "mediaSeek" => {
            let seconds = cmd.get("value").and_then(Value::as_f64);
            if let Some(seconds) = seconds.filter(|seconds| seconds.is_finite() && *seconds >= 0.) {
                media_call(id, "mediaSeek", json!(seconds))
            }
        }
        // Agent control's requests (`engine/chromium/devtools.ts`).
        "agent" => agent(id, serial, cmd),
        _ => {
            if let Some(serial) = serial {
                reply(serial, Err(format!("Chromium pages do not do {op} yet")))
            }
        }
    }
}

/// The binding the media player's script tells the shell through (`media-page.ts`, `engine.ts`).
const MEDIA_BINDING: &str = "__barkMedia";
/// The longest media report the shell is given, as WebKit's pages give it.
const MEDIA_REPORT_LIMIT: usize = 65536;

/// Gives the page `id` the media player's script, in every document from its next on, with the binding it
/// speaks through; then `next`, whether or not the page took it.
fn install_media(id: i64, script: String, next: Box<dyn FnOnce(i64)>) {
    // Chromium puts a binding in a document, and runs a document's scripts, only for an agent that has the
    // page's runtime and page domains on.
    devtools(
        id,
        "Runtime.enable",
        json!({}),
        Box::new(move |id, _| {
            devtools(
                id,
                "Runtime.addBinding",
                json!({ "name": MEDIA_BINDING }),
                Box::new(move |id, _| {
                    devtools(
                        id,
                        "Page.enable",
                        json!({}),
                        Box::new(move |id, _| {
                            devtools(
                                id,
                                "Page.addScriptToEvaluateOnNewDocument",
                                json!({ "source": script }),
                                Box::new(move |id, _| install_blocking(id, true, next)),
                            )
                        }),
                    )
                }),
            )
        }),
    );
}

/// The binding Bark's isolated world tells the shell through (`isolated-page.ts`): Chromium gives it to
/// that world alone, so the page's own scripts cannot call it.
const ISOLATED_BINDING: &str = "__barkIsolated";
/// Bark's isolated world in each frame, as both engines name it.
const ISOLATED_WORLD: &str = "bark-isolated";

thread_local! {
    /// Each page's execution contexts of Bark's isolated world, as Chromium says they come and go: the
    /// only ones whose call of the isolated world's binding is heard.
    static ISOLATED_CONTEXTS: RefCell<HashMap<i64, HashSet<i64>>> = RefCell::default();
}

/// Hears what Chromium says of page `id`'s execution contexts, to know its isolated world's.
fn isolated_contexts(id: i64, method: &str, params: &Value) {
    ISOLATED_CONTEXTS.with_borrow_mut(|contexts| match method {
        "Runtime.executionContextCreated" => {
            let context = &params["context"];
            if context["name"].as_str() == Some(ISOLATED_WORLD)
                && let Some(made) = context["id"].as_i64()
            {
                contexts.entry(id).or_default().insert(made);
            }
        }
        "Runtime.executionContextDestroyed" => {
            if let (Some(known), Some(gone)) =
                (contexts.get_mut(&id), params["executionContextId"].as_i64())
            {
                known.remove(&gone);
            }
        }
        "Runtime.executionContextsCleared" => {
            contexts.remove(&id);
        }
        _ => (),
    })
}

/// Whether the context `called` from is one of page `id`'s isolated world's.
fn in_isolated_world(id: i64, called: Option<i64>) -> bool {
    called.is_some_and(|called| {
        ISOLATED_CONTEXTS.with_borrow(|contexts| {
            contexts
                .get(&id)
                .is_some_and(|known| known.contains(&called))
        })
    })
}

/// Gives the page `id` Bark's isolated world in every document from its next on, its script, and the
/// binding that world alone has; then `next`, whether or not the page took them. Only the page's main
/// target hears it: a cross-origin frame Chromium puts in a process of its own has none of it.
fn install_isolated(id: i64, script: Option<String>, next: Box<dyn FnOnce(i64)>) {
    let Some(script) = script else {
        return next(id);
    };
    // A click the shell won't answer stays the engine's.
    #[cfg(not(target_os = "macos"))]
    if !hears_presses() {
        return next(id);
    }
    // Its own runtime and page domains, whatever else the page has on: the contexts it is told of are
    // how a call of the binding is known to be the world's (`in_isolated_world`).
    devtools(
        id,
        "Runtime.enable",
        json!({}),
        Box::new(move |id, _| {
            devtools(
                id,
                "Page.enable",
                json!({}),
                Box::new(move |id, _| {
                    devtools(
                        id,
                        "Runtime.addBinding",
                        json!({ "name": ISOLATED_BINDING, "executionContextName": ISOLATED_WORLD }),
                        Box::new(move |id, _| {
                            devtools(
                                id,
                                "Page.addScriptToEvaluateOnNewDocument",
                                json!({ "source": script, "worldName": ISOLATED_WORLD }),
                                Box::new(move |id, _| next(id)),
                            )
                        }),
                    )
                }),
            )
        }),
    );
}

/// Runs Bark's isolated world's script in the page's document that came before it was installed, in that
/// world of its main frame.
fn run_isolated(id: i64, script: String) {
    devtools(
        id,
        "Page.getFrameTree",
        json!({}),
        Box::new(move |id, tree| {
            let Some(frame) = tree
                .ok()
                .and_then(|tree| tree.pointer("/frameTree/frame/id").cloned())
            else {
                return;
            };
            devtools(
                id,
                "Page.createIsolatedWorld",
                json!({ "frameId": frame, "worldName": ISOLATED_WORLD }),
                Box::new(move |id, made| {
                    let Some(context) = made
                        .ok()
                        .and_then(|made| made.get("executionContextId").and_then(Value::as_i64))
                    else {
                        return;
                    };
                    devtools(
                        id,
                        "Runtime.evaluate",
                        json!({ "expression": script, "contextId": context }),
                        Box::new(|_, _| {}),
                    );
                }),
            )
        }),
    );
}

/// What Bark's isolated world said (`isolated-page.ts`): the link under the pointer, or a click Bark
/// answers itself (`link-page.ts`), as the page's `Message` on the shell's channel for it.
fn isolated_said(id: i64, said: &str) {
    if said.len() > MEDIA_REPORT_LIMIT {
        return;
    }
    let Ok(said) = serde_json::from_str::<Value>(said) else {
        return;
    };
    if said.get("channel").and_then(Value::as_str) != Some("link") {
        return;
    }
    if let Some(report) = said.get("payload").filter(|report| report.is_object()) {
        emit(
            "Message",
            id,
            json!({ "channel": "bark:link", "payload": report }),
        )
    }
}

/// The scripts every page's documents run for Bark's ad and tracker blocking, in the page's world and in
/// Bark's own (`page-script.ts`), each "" for none: one pair for the process, whichever thread the shell's
/// command came in on.
static BLOCKING_SCRIPTS: std::sync::Mutex<(String, String)> =
    std::sync::Mutex::new((String::new(), String::new()));

/// The world the hiding script runs in: the page's own scripts see none of its rules.
const BLOCKING_WORLD: &str = "Bark blocking";

/// The blocking scripts with the world each runs in: none in the page's, Bark's otherwise.
fn blocking_scripts() -> Vec<(String, Option<&'static str>)> {
    let (page, isolated) = BLOCKING_SCRIPTS.lock().map(|held| held.clone()).unwrap_or_default();
    [(page, None), (isolated, Some(BLOCKING_WORLD))]
        .into_iter()
        .filter(|(script, _)| !script.is_empty())
        .collect()
}

/// Gives each page the blocking scripts again when it is to run none on a site paused in its profile, or
/// run them again on one that is not.
fn pause_blocking(pages: impl IntoIterator<Item = (i64, String)>) {
    for (id, url) in pages {
        let changed = with(|state| {
            state.pages.get_mut(&id).is_some_and(|page| {
                let off = blocking::paused(&page.profile, &url);
                std::mem::replace(&mut page.blocking_off, off) != off
            })
        }) == Some(true);
        if changed {
            install_blocking(id, false, Box::new(|_| {}));
        }
    }
}

/// Whether the page's scripts are to change for a document at `url`: its site's pause in the page's profile
/// is not what the scripts it has now were given for.
fn blocking_changes(id: i64, url: &str) -> bool {
    with(|state| {
        state
            .pages
            .get(&id)
            .is_some_and(|page| blocking::paused(&page.profile, url) != page.blocking_off)
    }) == Some(true)
}

/// Changes the page's scripts for a document at `url`, then sends its main frame there.
fn pause_blocking_then(id: i64, url: String) {
    with(|state| {
        state.pages.get_mut(&id).map(|page| {
            page.blocking_off = blocking::paused(&page.profile, &url);
        })
    });
    install_blocking(
        id,
        false,
        Box::new(move |id| {
            let browser = with(|state| state.pages.get(&id).map(|page| page.browser.clone())).flatten();
            if let Some(frame) = browser.and_then(|browser| browser.main_frame()) {
                frame.load_url(Some(&CefString::from(url.as_str())));
            }
        }),
    );
}

/// The pages and where each shows, or goes.
fn page_urls() -> Vec<(i64, String)> {
    with(|state| {
        state
            .pages
            .iter()
            .map(|(id, page)| (*id, page.navigating.clone().unwrap_or_else(|| page.url.clone())))
            .collect()
    })
    .unwrap_or_default()
}

/// The shell's ad and tracker blocking (`op: "blocking"`): its rules from now on, for every request, and
/// its scripts for every page's next document.
fn set_blocking(cmd: &Value) {
    blocking::set(cmd);
    let scripts = (
        string(cmd, "pageScript").unwrap_or_default(),
        string(cmd, "isolatedScript").unwrap_or_default(),
    );
    let changed = BLOCKING_SCRIPTS
        .lock()
        .map(|mut held| std::mem::replace(&mut *held, scripts.clone()) != scripts)
        .unwrap_or(false);
    let pages = page_urls();
    if changed {
        for (id, url) in pages {
            with(|state| {
                state
                    .pages
                    .get_mut(&id)
                    .map(|page| page.blocking_off = blocking::paused(&page.profile, &url))
            });
            install_blocking(id, false, Box::new(|_| {}));
        }
    } else {
        pause_blocking(pages);
    }
}

/// The sites each profile paused blocking on changed, and nothing else (`op: "blockingPaused"`). The shell
/// reloads the page it paused, which waits for its scripts to change.
fn set_blocking_paused(cmd: &Value) {
    blocking::set_paused(cmd);
    pause_blocking(page_urls());
}

/// Gives the page `id` the blocking scripts as they are now, or none on a paused site, in place of any it
/// had; then `next`, whether or not the page took them. Its media player's script put the page's agent on
/// already (`install_media`).
///
/// `now` also runs them in the documents the page has, for a page's first: Chromium makes a new page's
/// renderer only for its first navigation, and answers its agent only then, so the first document has
/// started before the scripts are in.
fn install_blocking(id: i64, now: bool, next: Box<dyn FnOnce(i64)>) {
    // A change under way takes this one up when it is done.
    let busy = with(|state| {
        state.pages.get_mut(&id).map(|page| {
            if page.blocking_busy {
                page.blocking_again = true;
            }
            std::mem::replace(&mut page.blocking_busy, true)
        })
    })
    .flatten();
    if busy != Some(false) {
        return next(id);
    }
    let (old, off) = with(|state| {
        state
            .pages
            .get_mut(&id)
            .map(|page| (std::mem::take(&mut page.blocking_scripts), page.blocking_off))
    })
    .flatten()
    .unwrap_or_default();
    let scripts = if off { Vec::new() } else { blocking_scripts() };
    let done = move |id: i64, identifiers: Vec<String>| {
        let after = with(|state| {
            state.pages.get_mut(&id).map(|page| {
                page.blocking_scripts = identifiers;
                page.blocking_busy = false;
                let again = std::mem::take(&mut page.blocking_again);
                (again, page.blocking_reload.take(), page.browser.clone())
            })
        })
        .flatten();
        next(id);
        let Some((again, reload, browser)) = after else { return };
        if again {
            // The scripts changed again: the reload waits for those too.
            with(|state| state.pages.get_mut(&id).map(|page| page.blocking_reload = reload));
            install_blocking(id, false, Box::new(|_| {}));
        } else if reload == Some(true) {
            browser.reload_ignore_cache()
        } else if reload == Some(false) {
            browser.reload()
        }
    };
    remove_scripts(
        id,
        old,
        Box::new(move |id| add_scripts(id, scripts, now, Vec::new(), Box::new(done))),
    );
}

/// Takes the scripts `identifiers` out of the page's next documents, one after another; then `next`.
fn remove_scripts(id: i64, mut identifiers: Vec<String>, next: Box<dyn FnOnce(i64)>) {
    let Some(identifier) = identifiers.pop() else {
        return next(id);
    };
    devtools(
        id,
        "Page.removeScriptToEvaluateOnNewDocument",
        json!({ "identifier": identifier }),
        Box::new(move |id, _| remove_scripts(id, identifiers, next)),
    )
}

/// Puts `scripts` in the page's next documents, each in its world, one after another; then `done` with
/// the identifier of each it took.
fn add_scripts(
    id: i64,
    mut scripts: Vec<(String, Option<&'static str>)>,
    now: bool,
    mut added: Vec<String>,
    done: Box<dyn FnOnce(i64, Vec<String>)>,
) {
    if scripts.is_empty() {
        return done(id, added);
    }
    let (source, world) = scripts.remove(0);
    let mut params = json!({ "source": source, "runImmediately": now });
    if let Some(world) = world {
        params["worldName"] = json!(world);
    }
    devtools(
        id,
        "Page.addScriptToEvaluateOnNewDocument",
        params,
        Box::new(move |id, answer| {
            if let Some(identifier) = answer
                .ok()
                .and_then(|value| value.get("identifier").and_then(Value::as_str).map(str::to_owned))
            {
                added.push(identifier);
            }
            add_scripts(id, scripts, now, added, done)
        }),
    )
}

/// What the media player's script said, as the page's `Message` on the channel it names. The page's own
/// scripts can call the binding too, so the shell decodes what it says before using it.
fn media_said(id: i64, said: &str) {
    if said.len() > MEDIA_REPORT_LIMIT {
        return;
    }
    let Ok(said) = serde_json::from_str::<Value>(said) else {
        return;
    };
    match said.get("channel").and_then(Value::as_str) {
        Some("media") => {
            if let Some(report) = said.get("payload").filter(|report| report.is_object()) {
                emit(
                    "Message",
                    id,
                    json!({ "channel": "bark:media", "payload": report }),
                )
            }
        }
        // A frame inside the page: whether it plays something a player is for (`media-page.ts`).
        Some("frameMedia") => {
            if let Some(report) = said.get("payload").filter(|report| report.is_object()) {
                emit(
                    "Message",
                    id,
                    json!({ "channel": "bark:frame-media", "payload": report }),
                )
            }
        }
        Some("backToTab") => emit(
            "Message",
            id,
            json!({ "channel": "bark:back-to-tab", "payload": null }),
        ),
        // Whether a frame is heard (`sound.rs`).
        Some("sound") => sound::said(id, said.get("payload")),
        // Widevine failing in a frame (`widevine-page.ts`), for the shell to move the site to WebKit.
        Some("widevine") => {
            if let Some(failure) = said.get("payload").filter(|failure| failure.is_object()) {
                emit(
                    "Message",
                    id,
                    json!({ "channel": "bark:widevine", "payload": failure }),
                )
            }
        }
        _ => {}
    }
}

/// Runs the media player's `call` with `argument` through its script in the page, as a person's press:
/// a page's handler may play, which Chromium lets only a gesture do.
fn media_call(id: i64, call: &str, argument: Value) {
    let expression = format!(
        "(() => {{ const run = window[Symbol.for({})]; if (typeof run === 'function') run({argument}) }})()",
        json!(format!("bark.{call}")),
    );
    devtools(
        id,
        "Runtime.evaluate",
        json!({ "expression": expression, "userGesture": true }),
        Box::new(|_, _| {}),
    );
}

/// Sends the page's renderer a DevTools protocol message, and gives what it answers to `then`, exactly
/// once: an error when the page is gone, or goes before it answers.
fn devtools(id: i64, method: &str, params: Value, then: Answer) {
    devtools_in(id, None, method, params, then)
}

/// `devtools` in a session of the page's: a frame's or a popup's that Chromium attached the page's agent
/// to (`Target.attachedToTarget`), or none for the page's own.
fn devtools_in(id: i64, session: Option<&str>, method: &str, params: Value, then: Answer) {
    let target = with(|state| {
        let browser = &state.pages.get(&id)?.browser;
        Some((browser.identifier(), browser.host()?))
    })
    .flatten();
    let Some((key, host)) = target else {
        return then(id, Err("The page is gone".into()));
    };
    send_devtools_in(key, id, &host, session, method, params, then);
}

/// Sends the browser `key` (the shell's page `id`, or 0 for none) a DevTools protocol message through
/// `host`, and gives what it answers to `then`, exactly once.
fn send_devtools(key: i32, id: i64, host: &BrowserHost, method: &str, params: Value, then: Answer) {
    send_devtools_in(key, id, host, None, method, params, then)
}

fn send_devtools_in(
    key: i32,
    id: i64,
    host: &BrowserHost,
    session: Option<&str>,
    method: &str,
    params: Value,
    then: Answer,
) {
    let Some(message) = with(|state| {
        state.next_message += 1;
        state.next_message
    }) else {
        return then(id, Err("Chromium is gone".into()));
    };
    with(|state| state.answers.insert(message, (key, id, then)));
    let mut text = json!({ "id": message, "method": method, "params": params });
    if let Some(session) = session {
        text["sessionId"] = session.into();
    }
    let text = text.to_string();
    if host.send_dev_tools_message(Some(text.as_bytes())) != 1 {
        let then = with(|state| state.answers.remove(&message)).flatten();
        if let Some((_, id, then)) = then {
            then(id, Err("The page did not take the message".into()));
        }
    }
}

/// Takes, now, every answer the browser `key`'s DevTools agent still owed: what is sent to it after this
/// is another agent's, whose answers are its own.
fn take_answers(key: i32) -> Vec<(i64, Answer)> {
    with(|state| {
        let messages: Vec<i32> = state
            .answers
            .iter()
            .filter(|(_, (at, _, _))| *at == key)
            .map(|(message, _)| *message)
            .collect();
        messages
            .into_iter()
            .filter_map(|message| state.answers.remove(&message))
            .map(|(_, id, then)| (id, then))
            .collect()
    })
    .unwrap_or_default()
}

/// What `Runtime.evaluate` gave: the value, or the exception the script threw.
fn evaluated(result: Result<Value, String>) -> Result<Value, String> {
    let result = result?;
    if let Some(details) = result.get("exceptionDetails") {
        let text = details
            .pointer("/exception/description")
            .or_else(|| details.get("text"))
            .and_then(Value::as_str)
            .unwrap_or("Script failed");
        return Err(text.to_owned());
    }
    Ok(result
        .pointer("/result/value")
        .cloned()
        .unwrap_or(Value::Null))
}

/// Runs a script in the page's main world, or in the isolated world the shell numbers `world`, which is
/// made in the page's document the first time it is asked for.
fn script(id: i64, serial: i64, cmd: &Value) {
    let code = string(cmd, "code").unwrap_or_default();
    let gesture = cmd.get("gesture").and_then(Value::as_bool) == Some(true);
    let wait = gesture || cmd.get("awaitPromise").and_then(Value::as_bool) == Some(true);
    let world = cmd.get("world").and_then(Value::as_i64);
    let pending = Rc::new(Pending::new(serial));
    if cmd.get("frames").and_then(Value::as_bool) == Some(true) {
        return script_in_frames(id, code, gesture, pending);
    }
    let run = move |id: i64, context: Option<i64>, pending: Rc<Pending>| {
        let mut params = json!({
            "expression": code,
            "returnByValue": true,
            "userGesture": gesture,
            "awaitPromise": wait,
        });
        if let Some(context) = context {
            params["contextId"] = context.into();
        }
        devtools(
            id,
            "Runtime.evaluate",
            params,
            Box::new(move |_, result| pending.answer(evaluated(result))),
        );
    };
    let Some(world) = world else {
        return run(id, None, pending);
    };
    if let Some(context) = with(|state| {
        state
            .pages
            .get(&id)
            .and_then(|page| page.worlds.get(&world).copied())
    })
    .flatten()
    {
        return run(id, Some(context), pending);
    }
    // The world is of this document: one made as another commits is used once and not kept.
    let commits = with(|state| state.pages.get(&id).map(|page| page.commits)).flatten();
    devtools(
        id,
        "Page.getFrameTree",
        json!({}),
        Box::new(move |id, tree| {
            let Some(frame) = tree
                .ok()
                .and_then(|tree| tree.pointer("/frameTree/frame/id").cloned())
            else {
                return pending.answer(Err("The page has no frame".into()));
            };
            devtools(
                id,
                "Page.createIsolatedWorld",
                json!({ "frameId": frame, "worldName": format!("bark-{world}") }),
                Box::new(move |id, made| {
                    let Some(context) = made
                        .ok()
                        .and_then(|made| made.get("executionContextId").and_then(Value::as_i64))
                    else {
                        return pending.answer(Err("Chromium made no isolated world".into()));
                    };
                    with(|state| {
                        state
                            .pages
                            .get_mut(&id)
                            .filter(|page| Some(page.commits) == commits)
                            .map(|page| page.worlds.insert(world, context))
                    });
                    run(id, Some(context), pending);
                }),
            );
        }),
    );
}

/// Runs `code`, an expression, in every frame of the page in its process, each in an isolated world of
/// Bark's own (the page's scripts can neither call it nor see what it keeps, and Chromium gives a frame the
/// same world each time it is named), as if the person had clicked only with `gesture`: a pause gives no
/// frame the activation a popup or a play needs. Answers a list, one result a frame, or
/// `null` where it could not run. A frame of another site in a process of its own is not in the page's
/// frame tree, and is not reached.
fn script_in_frames(id: i64, code: String, gesture: bool, pending: Rc<Pending>) {
    devtools(
        id,
        "Page.getFrameTree",
        json!({}),
        Box::new(move |id, tree| {
            let mut frames = Vec::new();
            if let Some(root) = tree.ok().as_ref().and_then(|tree| tree.get("frameTree")) {
                collect_frames(root, &mut frames);
            }
            if frames.is_empty() {
                return pending.answer(Ok(json!([])));
            }
            let results = Rc::new(RefCell::new(vec![Value::Null; frames.len()]));
            let left = Rc::new(Cell::new(frames.len()));
            for (index, frame) in frames.into_iter().enumerate() {
                let (results, left, pending, code) =
                    (results.clone(), left.clone(), pending.clone(), code.clone());
                let done = move |value: Value| {
                    results.borrow_mut()[index] = value;
                    left.set(left.get() - 1);
                    if left.get() == 0 {
                        pending.answer(Ok(Value::Array(results.take())));
                    }
                };
                devtools(
                    id,
                    "Page.createIsolatedWorld",
                    json!({ "frameId": frame, "worldName": "bark-frames" }),
                    Box::new(move |id, made| {
                        let Some(context) = made
                            .ok()
                            .and_then(|made| made.get("executionContextId").and_then(Value::as_i64))
                        else {
                            return done(Value::Null);
                        };
                        devtools(
                            id,
                            "Runtime.evaluate",
                            json!({
                                "expression": code,
                                "contextId": context,
                                "returnByValue": true,
                                "userGesture": gesture,
                                "awaitPromise": true,
                            }),
                            Box::new(move |_, result| done(evaluated(result).unwrap_or(Value::Null))),
                        );
                    }),
                );
            }
        }),
    );
}

/// The ids of `node`'s frame and of every frame inside it, from `Page.getFrameTree`.
fn collect_frames(node: &Value, out: &mut Vec<Value>) {
    if let Some(frame) = node.pointer("/frame/id") {
        out.push(frame.clone());
    }
    for child in node.get("childFrames").and_then(Value::as_array).into_iter().flatten() {
        collect_frames(child, out);
    }
}

/// A picture of the page as base64: a PNG, or a JPEG no wider than `max_width` pixels when one is given.
///
/// The page takes one at a time, the next once Chromium answered the last. For a clip, Chromium emulates
/// a viewport over the page and, when the picture is taken, puts back the emulation it found: a picture
/// asked while another is taken (a tab's snapshot after each load stops, and as it hides) finds the
/// other's, and puts that back last. The page is then drawn moved down by as much as it is scrolled, with
/// nothing above, until it reloads.
fn capture(id: i64, serial: i64, max_width: Option<f64>) {
    let pending = Rc::new(Pending::new(serial));
    let now = with(|state| {
        let Some(page) = state.pages.get_mut(&id) else {
            return Some(pending.clone());
        };
        match &mut page.captures {
            Some(queue) => {
                queue.push_back((pending.clone(), max_width));
                None
            }
            None => {
                page.captures = Some(VecDeque::new());
                Some(pending.clone())
            }
        }
    })
    .flatten();
    if let Some(pending) = now {
        take_picture(id, pending, max_width)
    }
}

/// The page's picture was taken, or failed: it takes the next it was asked for, or none.
fn captured(id: i64) {
    let next = with(|state| {
        let page = state.pages.get_mut(&id)?;
        let next = page.captures.as_mut()?.pop_front();
        if next.is_none() {
            page.captures = None;
        }
        next
    })
    .flatten();
    if let Some((pending, max_width)) = next {
        take_picture(id, pending, max_width)
    }
}

fn take_picture(id: i64, pending: Rc<Pending>, max_width: Option<f64>) {
    // The next picture is taken once this one is answered, or let go unanswered.
    let done = Rc::new(Then::new(move || captured(id)));
    let shot = move |id: i64, params: Value, pending: Rc<Pending>| {
        let done = done.clone();
        devtools(
            id,
            "Page.captureScreenshot",
            params,
            Box::new(move |_, result| {
                pending.answer(result.map(|shot| shot.get("data").cloned().unwrap_or(Value::Null)));
                done.run();
            }),
        )
    };
    let Some(max_width) = max_width.filter(|width| *width > 0.) else {
        return shot(id, json!({ "format": "png" }), pending);
    };
    devtools(
        id,
        "Page.getLayoutMetrics",
        json!({}),
        Box::new(move |id, metrics| {
            let metrics = metrics.unwrap_or_default();
            let viewport = metrics
                .get("cssVisualViewport")
                .cloned()
                .unwrap_or_default();
            let number = |key: &str| viewport.get(key).and_then(Value::as_f64).unwrap_or(0.);
            let (width, height) = (number("clientWidth"), number("clientHeight"));
            if width <= 0. || height <= 0. {
                return shot(id, json!({ "format": "jpeg" }), pending);
            }
            // A small page is never enlarged for a snapshot.
            let scale = (max_width / width).min(1.);
            shot(
                id,
                json!({
                    "format": "jpeg",
                    "quality": 80,
                    "clip": {
                        "x": number("pageX"), "y": number("pageY"),
                        "width": width, "height": height, "scale": scale,
                    },
                }),
                pending,
            )
        }),
    );
}

/// A page's dialog that waits for the agent driving it, unshown (`agent_dialog`).
// Only the macOS dialog handler (`BarkDialogs`) uses it: Chromium shows its own dialogs elsewhere.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
struct AgentDialog {
    kind: String,
    origin: String,
    message: String,
    fill: String,
    callback: JsdialogCallback,
}

thread_local! {
    /// The pages an agent drives (`watch`), each with the dialogs that wait for it.
    static DRIVEN: RefCell<HashMap<i64, Vec<AgentDialog>>> = RefCell::new(HashMap::new());
}

fn driven(id: i64) -> bool {
    DRIVEN.with(|driven| driven.borrow().contains_key(&id))
}

/// Agent control's requests of a page (`engine/chromium/devtools.ts`), which speak the page's own DevTools
/// protocol: `protocol` sends a command, in a session of the page's or its own, and answers what Chromium
/// answered; `watch` starts or stops the page's events coming back on the line (`Protocol`), and its
/// dialogs waiting for the agent.
fn agent(id: i64, serial: Option<i64>, cmd: &Value) {
    match cmd
        .get("action")
        .and_then(Value::as_str)
        .unwrap_or_default()
    {
        "watch" => {
            watch(id, cmd.get("value").and_then(Value::as_bool) == Some(true));
            if let Some(serial) = serial {
                reply(serial, Ok(Value::Null))
            }
        }
        "protocol" => {
            let Some(serial) = serial else { return };
            let pending = Pending::new(serial);
            let Some(method) = string(cmd, "method") else {
                return pending.answer(Err("A protocol command names its method".into()));
            };
            let params = string(cmd, "params")
                .and_then(|params| serde_json::from_str::<Value>(&params).ok())
                .filter(Value::is_object)
                .unwrap_or_else(|| json!({}));
            // The page's dialog is answered where it waits (`agent_dialog`), in whichever frame's session.
            let waiting = (method == "Page.handleJavaScriptDialog")
                .then(|| answer_agent_dialog(id))
                .flatten();
            if let Some(waiting) = waiting {
                let accept = params.get("accept").and_then(Value::as_bool) == Some(true);
                let text = params
                    .get("promptText")
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                waiting
                    .callback
                    .cont(accept.into(), Some(&CefString::from(text)));
                return pending.answer(Ok(json!({})));
            }
            let session = string(cmd, "session");
            devtools_in(
                id,
                session.as_deref(),
                &method,
                params,
                Box::new(move |_, result| pending.answer(result)),
            );
        }
        action => {
            if let Some(serial) = serial {
                reply(
                    serial,
                    Err(format!("Chromium pages do not do {action} for agents")),
                )
            }
        }
    }
}

/// An agent starts or stops driving the page. Letting go undoes what agent control turned on in the
/// page's session, which the shell's own requests share (its frames' sessions, focus emulation), and shows
/// the dialogs that waited for it.
fn watch(id: i64, on: bool) {
    if on {
        DRIVEN.with(|driven| {
            driven.borrow_mut().entry(id).or_default();
        });
        return;
    }
    let Some(waiting) = DRIVEN.with(|driven| driven.borrow_mut().remove(&id)) else {
        return;
    };
    let ignore = || -> Answer { Box::new(|_, _| {}) };
    devtools(
        id,
        "Target.setAutoAttach",
        json!({ "autoAttach": false, "waitForDebuggerOnStart": false }),
        ignore(),
    );
    devtools(
        id,
        "Emulation.setFocusEmulationEnabled",
        json!({ "enabled": false }),
        ignore(),
    );
    for each in waiting {
        // Chromium shows its own dialogs there, and none waits for an agent: one that did is dismissed.
        #[cfg(not(target_os = "macos"))]
        each.callback.cont(0, None);
        #[cfg(target_os = "macos")]
        dialog(
            id,
            &each.kind,
            &each.origin,
            &each.message,
            &each.fill,
            each.callback,
        );
    }
}

/// Keeps the dialog of a page an agent drives from showing: Chromium tells the agent of it
/// (`Page.javascriptDialogOpening`), which answers it (`Page.handleJavaScriptDialog`), and it shows as any
/// other once the agent lets go first. `false` when no agent drives the page.
// Only the macOS dialog handler (`BarkDialogs`) uses it: Chromium shows its own dialogs elsewhere.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn agent_dialog(
    id: i64,
    kind: &str,
    origin: &str,
    message: &str,
    fill: &str,
    callback: &JsdialogCallback,
) -> bool {
    DRIVEN.with(|driven| {
        let mut driven = driven.borrow_mut();
        let Some(waiting) = driven.get_mut(&id) else {
            return false;
        };
        waiting.push(AgentDialog {
            kind: kind.to_owned(),
            origin: origin.to_owned(),
            message: message.to_owned(),
            fill: fill.to_owned(),
            callback: callback.clone(),
        });
        true
    })
}

/// The dialog that has waited longest for the agent driving page `id`, taken to be answered. The agent
/// answers it here rather than through Chromium's own `Page.handleJavaScriptDialog`, which would answer
/// the page apart from the callback CEF holds, and leave that to answer it twice.
fn answer_agent_dialog(id: i64) -> Option<AgentDialog> {
    DRIVEN.with(|driven| {
        let mut driven = driven.borrow_mut();
        let waiting = driven.get_mut(&id)?;
        (!waiting.is_empty()).then(|| waiting.remove(0))
    })
}

/// The dialogs that waited for the agent driving page `id` are over: Chromium took them away with the
/// page's.
// Only the macOS dialog handler (`BarkDialogs`) uses it: Chromium shows its own dialogs elsewhere.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn forget_agent_dialogs(id: i64) {
    DRIVEN.with(|driven| {
        if let Some(waiting) = driven.borrow_mut().get_mut(&id) {
            waiting.clear()
        }
    });
}

/// What a driven page's DevTools agent said that the observer's parsed calls leave out (`protocol_message`).
#[derive(Debug, PartialEq)]
enum Said {
    /// An event, as the shell hears it (`Protocol` in `transport.ts`): its method, its parameters and the
    /// session it is from.
    Event(Value),
    /// The answer to a message sent in a session of the page's (a frame's, a popup's), which CEF passes
    /// on only whole.
    Answer(i32, Result<Value, String>),
}

/// What a message from a driven page's DevTools agent is to the shell: an event, the answer to a message
/// sent in a session, or nothing (an answer in the page's own session, which CEF gives parsed, and what
/// agent control never reads and a page says often: its console, the media player's binding).
fn protocol_message(message: &[u8]) -> Option<Said> {
    let message = serde_json::from_slice::<Value>(message).ok()?;
    let session = message.get("sessionId").and_then(Value::as_str);
    if let Some(id) = message.get("id").and_then(Value::as_i64) {
        session?;
        let answer = match message.get("error") {
            Some(error) => Err(failure(error)),
            None => Ok(message.get("result").cloned().unwrap_or_else(|| json!({}))),
        };
        return Some(Said::Answer(i32::try_from(id).ok()?, answer));
    }
    let method = message.get("method").and_then(Value::as_str)?;
    if QUIET_EVENTS.contains(&method) {
        return None;
    }
    let mut event = json!({
        "method": method,
        "params": message.get("params").cloned().unwrap_or_else(|| json!({})),
    });
    if let Some(session) = session {
        event["sessionId"] = session.into();
    }
    Some(Said::Event(event))
}

/// What the DevTools protocol said of a message that failed.
fn failure(error: &Value) -> String {
    error
        .get("message")
        .and_then(Value::as_str)
        .unwrap_or("DevTools method failed")
        .to_owned()
}

/// Gives the answer to DevTools message `message` to what waits for it, when it came from the browser
/// `key` the message went to.
fn settle(key: i32, message: i32, answer: Result<Value, String>) {
    // An answer counts only from the browser its message went to.
    let then = with(|state| match state.answers.get(&message) {
        Some((at, _, _)) if *at == key => state.answers.remove(&message),
        _ => None,
    })
    .flatten();
    let Some((_, id, then)) = then else { return };
    // Answered outside CEF's call, so what follows may send the page another message.
    later(0, Box::new(move || then(id, answer)));
}

/// The events of a driven page that never reach the shell.
const QUIET_EVENTS: [&str; 3] = [
    "Runtime.consoleAPICalled",
    "Runtime.bindingCalled",
    "Runtime.exceptionThrown",
];

/// Waits for Chromium's context with `cmd`, when Chromium is starting: `true` when it waits.
fn hold(cmd: &Value) -> bool {
    let held = with(|state| {
        if !state.ready {
            state.held.push(cmd.clone());
        }
        !state.ready
    })
    .unwrap_or(false);
    if held {
        beat();
    }
    held
}

/// A profile's cookies, set or cleared, as `transport.ts` asks a session. Each is answered once Chromium
/// has done all of it, and never in part.
fn session(op: &str, cmd: &Value, serial: i64) {
    let (Some(profile), Some(root)) = (string(cmd, "profile"), string(cmd, "root")) else {
        return reply(serial, Err("A session request needs a profile".into()));
    };
    if !start(&root) {
        return reply(serial, Err("Chromium is unavailable".into()));
    }
    if hold(cmd) {
        return;
    }
    let store = string(cmd, "store");
    let everything = op == "clear"
        && string(cmd, "origin").is_none()
        && cmd.get("cache").and_then(Value::as_bool) != Some(true);
    if everything && with(|state| !state.contexts.contains_key(&profile)) == Some(true) {
        // Chromium has not opened the profile's data in this process: it is all removed from disk, what
        // no page could reach (a site's storage, its service workers) with the rest.
        return reply(serial, wipe(&profile, store.as_deref()));
    }
    let Some(manager) = with(|state| context(state, &profile, store.as_deref()))
        .flatten()
        .and_then(|context| context.cookie_manager(None))
    else {
        return reply(
            serial,
            Err("Chromium has no cookies for the profile".into()),
        );
    };
    match op {
        "cookies" => {
            let visit = Rc::new(Visit {
                pending: Pending::new(serial),
                found: RefCell::new(Vec::new()),
            });
            let mut visitor = BarkCookies::new(visit.clone());
            if manager.visit_all_cookies(Some(&mut visitor)) != 1 {
                visit
                    .pending
                    .answer(Err("Chromium could not read the cookies".into()));
            }
        }
        "setCookies" => {
            let list = cmd
                .get("cookies")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let batch = Rc::new(Batch {
                pending: Pending::new(serial),
                left: Cell::new(list.len()),
                all: Cell::new(true),
            });
            if list.is_empty() {
                batch.pending.answer(Ok(Value::Null));
            }
            for details in &list {
                let Some((url, cookie)) = cookie_of(details) else {
                    batch.one(false);
                    continue;
                };
                // One already expired is the shell's sign-out (`removal` in `cookie-store.ts`): the cookies
                // of its name sent to its address are deleted, as Chromium does not delete one when set one
                // already expired.
                if expired(details) {
                    let mut done = BarkCookieRemoved::new(batch.clone());
                    if manager.delete_cookies(
                        Some(&CefString::from(url.as_str())),
                        Some(&cookie.name),
                        Some(&mut done),
                    ) != 1
                    {
                        batch.one(false);
                    }
                    continue;
                }
                let mut done = BarkCookieSet::new(batch.clone());
                if manager.set_cookie(
                    Some(&CefString::from(url.as_str())),
                    Some(&cookie),
                    Some(&mut done),
                ) != 1
                {
                    batch.one(false);
                }
            }
        }
        _ => clear(cmd, serial, profile, &manager),
    }
}

/// A profile's data cleared: its cookies (all, or those an origin is sent), then its cache or an origin's
/// storage, which the DevTools protocol clears through a page of the profile's.
fn clear(cmd: &Value, serial: i64, profile: String, manager: &CookieManager) {
    let origin = string(cmd, "origin");
    let cache = cmd.get("cache").and_then(Value::as_bool) == Some(true);
    let clearing = Rc::new(Clearing {
        pending: Pending::new(serial),
        cookies: Cell::new(true),
    });
    let rest = {
        let (clearing, origin) = (clearing.clone(), origin.clone());
        move || clear_storage(clearing, profile, origin, cache)
    };
    if cache {
        return rest();
    }
    match origin {
        Some(origin) => {
            let Some(host) = host_of(&origin) else {
                return clearing
                    .pending
                    .answer(Err("The origin has no host".into()));
            };
            // Every cookie that is sent to the origin's host is found, and once Chromium lets go of the
            // visitor each is deleted on its own, which Chromium confirms; the rest follows once it has
            // confirmed them all.
            let sweep = Rc::new(Sweep {
                host,
                found: RefCell::new(Vec::new()),
                manager: manager.clone(),
                clearing: clearing.clone(),
                then: RefCell::new(Some(Box::new(rest))),
            });
            let mut visitor = BarkSweep::new(sweep.clone());
            if manager.visit_all_cookies(Some(&mut visitor)) != 1 {
                clearing.cookies.set(false);
            }
            drop(sweep);
        }
        None => {
            let mut deleted = BarkCookiesDeleted::new(Rc::new(Then::new(rest)));
            if manager.delete_cookies(None, None, Some(&mut deleted)) != 1 {
                clearing.cookies.set(false);
            }
        }
    }
}

/// The second half of `clear`, through the DevTools protocol of a browser of the profile, which speaks for
/// the whole profile: its cache, an origin's storage, or the storage of every origin the profile knows
/// (`Known`). With no page of the profile open a sweeper does it (`with_target`).
fn clear_storage(clearing: Rc<Clearing>, profile: String, origin: Option<String>, cache: bool) {
    let everything = !cache && origin.is_none();
    let calls: Vec<(&'static str, Value)> = if cache {
        vec![("Network.clearBrowserCache", json!({}))]
    } else {
        let origins = match origin {
            Some(origin) => vec![origin],
            None => with(|state| known_origins(state, &profile)).unwrap_or_default(),
        };
        origins
            .into_iter()
            .map(|origin| {
                (
                    "Storage.clearDataForOrigin",
                    json!({ "origin": origin, "storageTypes": "all" }),
                )
            })
            .collect()
    };
    let swept = profile.clone();
    with_target(
        &profile,
        Box::new(move |target| {
            let target = match target {
                Ok(target) => target,
                Err(error) => return clearing.pending.answer(Err(error)),
            };
            let sweeper = target.sweeper;
            devtools_all(
                target,
                calls,
                Box::new(move |result| {
                    if let Some(sweeper) = sweeper {
                        retire_sweeper(sweeper);
                    }
                    if everything && result.is_ok() {
                        with(|state| forget_origins(state, &swept));
                    }
                    clearing.pending.answer(match result {
                        Ok(()) if clearing.cookies.get() => Ok(Value::Null),
                        Ok(()) => Err("Chromium could not clear the cookies".into()),
                        Err(error) => Err(error),
                    })
                }),
            )
        }),
    );
}

/// Removes a profile's data from disk, which Chromium has not opened in this process: its store's folder,
/// for a persistent profile. A private one keeps nothing until Chromium opens it.
fn wipe(profile: &str, store: Option<&str>) -> Result<Value, String> {
    let Some(store) = store else {
        return Ok(Value::Null);
    };
    let Some(folder) = with(|state| state.root.join(store)) else {
        return Err("Chromium is unavailable".into());
    };
    with(|state| state.known.remove(profile));
    match std::fs::remove_dir_all(&folder) {
        Ok(()) => Ok(Value::Null),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Value::Null),
        Err(error) => Err(format!(
            "Chromium's data for the profile was not removed: {error}"
        )),
    }
}

/// A browser whose DevTools protocol speaks for a profile: one of its pages, or a sweeper made for the
/// purpose, which goes once it is done (`retire_sweeper`).
struct Target {
    key: i32,
    id: i64,
    host: BrowserHost,
    sweeper: Option<i64>,
}

/// What waits for a browser of a profile's to speak the DevTools protocol through (`with_target`).
type Targeted = Box<dyn FnOnce(Result<Target, String>)>;

/// What waits for every one of several DevTools messages to be answered (`devtools_all`).
type AllDone = Box<dyn FnOnce(Result<(), String>)>;

/// Where the ids of sweepers start: far below any page's, which count down from -1.
const SWEEPERS: i64 = i64::MIN / 2;

fn is_sweeper(id: i64) -> bool {
    id <= SWEEPERS
}

/// A browser of a profile that has no page open, made at no address in a container that is in no window,
/// for the DevTools protocol to clear the profile's data through.
struct Sweeper {
    container: Container,
    browser: Option<Browser>,
    /// What waits for it to be made.
    then: Option<Targeted>,
    _observer: Option<Registration>,
}

/// Gives `then` a browser of the profile's to speak the DevTools protocol through: a page of it, the one
/// the shell sent somewhere first, or a sweeper made for it when it has none open.
fn with_target(profile: &str, then: Targeted) {
    let page = with(|state| {
        let mut pages: Vec<(&i64, &Page)> = state
            .pages
            .iter()
            .filter(|(_, page)| page.profile == profile)
            .collect();
        pages.sort_by_key(|(_, page)| !page.navigated);
        let (id, page) = pages.first()?;
        Some(Target {
            key: page.browser.identifier(),
            id: **id,
            host: page.browser.host()?,
            sweeper: None,
        })
    })
    .flatten();
    if let Some(target) = page {
        return then(Ok(target));
    }
    let context = with(|state| state.contexts.get(profile).cloned()).flatten();
    let Some(mut context) = context else {
        return then(Err("Chromium has no session for the profile".into()));
    };
    // SAFETY: on the main thread; Swift lends the container until it is given back (`release`).
    #[cfg(target_os = "macos")]
    let view = unsafe { bark_chromium_container() };
    #[cfg(not(target_os = "macos"))]
    let view = desktop::container();
    if view.is_null() {
        return then(Err(
            "Chromium has nowhere to clear the profile's data".into()
        ));
    }
    let container = Container(view);
    let Some(id) = with(|state| {
        state.next_sweeper += 1;
        let id = SWEEPERS - state.next_sweeper;
        state.sweepers.insert(
            id,
            Sweeper {
                container,
                browser: None,
                then: Some(then),
                _observer: None,
            },
        );
        id
    }) else {
        return release(0, container);
    };
    let info = container.child();
    let mut client = BarkClient::make(id);
    if browser_host_create_browser(
        Some(&info),
        Some(&mut client),
        None,
        Some(&BrowserSettings::default()),
        None,
        Some(&mut context),
    ) != 1
    {
        let then = with(|state| state.sweepers.remove(&id)).flatten();
        release(id, container);
        if let Some(then) = then.and_then(|sweeper| sweeper.then) {
            then(Err(
                "Chromium could not make a sweeper for the profile".into()
            ));
        }
    }
}

/// The sweeper `id` was made: what waits for it is given it.
fn sweeper_made(id: i64, browser: Browser) {
    let observer = browser.host().and_then(|host| {
        let mut observer = BarkDevTools::new();
        host.add_dev_tools_message_observer(Some(&mut observer))
    });
    let then = with(|state| {
        let sweeper = state.sweepers.get_mut(&id)?;
        sweeper.browser = Some(browser.clone());
        sweeper._observer = observer;
        sweeper.then.take()
    })
    .flatten();
    let Some(then) = then else { return };
    let target = browser.host().map(|host| Target {
        key: browser.identifier(),
        id: 0,
        host,
        sweeper: Some(id),
    });
    later(
        0,
        Box::new(move || match target {
            Some(target) => then(Ok(target)),
            None => {
                retire_sweeper(id);
                then(Err("The sweeper has no host".into()))
            }
        }),
    );
}

/// The sweeper `id` is done: its browser closes, and its container goes back to Swift once it has.
fn retire_sweeper(id: i64) {
    let gone = with(|state| {
        let sweeper = state.sweepers.remove(&id)?;
        let browser = sweeper.browser?;
        let key = browser.identifier();
        state.closing.insert(key, (id, Some(sweeper.container)));
        Some((browser, key, sweeper.container))
    })
    .flatten();
    if let Some((browser, key, container)) = gone {
        close(&browser, key, Some(container));
    }
}

/// Sends `target` each of `calls` at once, and `done` once all have answered: the first error, if any.
fn devtools_all(target: Target, calls: Vec<(&'static str, Value)>, done: AllDone) {
    struct All {
        failed: RefCell<Option<String>>,
        done: RefCell<Option<AllDone>>,
    }
    impl Drop for All {
        fn drop(&mut self) {
            if let Some(done) = self.done.take() {
                done(self.failed.take().map_or(Ok(()), Err));
            }
        }
    }
    let all = Rc::new(All {
        failed: RefCell::new(None),
        done: RefCell::new(Some(done)),
    });
    for (method, params) in calls {
        let all = all.clone();
        send_devtools(
            target.key,
            target.id,
            &target.host,
            method,
            params,
            Box::new(move |_, result| {
                if let Err(error) = result {
                    all.failed.borrow_mut().get_or_insert(error);
                }
            }),
        );
    }
}

/// The origins a profile's pages and their frames went to, which hold what it keeps of each site, and
/// which clearing the whole profile clears one by one: Chromium's protocol clears storage by origin, and
/// has no list of them. A persistent profile's are kept beside its data (`ORIGINS_FILE`), so they outlive
/// the process; a private profile's last as long as it.
#[derive(Default)]
struct Known {
    origins: BTreeSet<String>,
    file: Option<PathBuf>,
}

/// Where a persistent profile's known origins are kept, in its store's folder.
const ORIGINS_FILE: &str = "Bark Origins.json";

impl Known {
    fn load(file: Option<PathBuf>) -> Self {
        let origins = file
            .as_ref()
            .and_then(|file| std::fs::read(file).ok())
            .and_then(|bytes| serde_json::from_slice::<Vec<String>>(&bytes).ok())
            .unwrap_or_default();
        Known {
            origins: origins.into_iter().collect(),
            file,
        }
    }

    fn save(&self) {
        if let Some(file) = &self.file {
            let origins: Vec<&String> = self.origins.iter().collect();
            let _ = std::fs::write(file, json!(origins).to_string());
        }
    }
}

/// The page `id` or a frame in it goes to `url`: its origin is the profile's from now on.
fn remember(id: i64, url: &str) {
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return;
    }
    let Some(origin) = origin_of(url) else { return };
    with(|state| {
        let profile = &state.pages.get(&id)?.profile;
        let known = state.known.get_mut(profile)?;
        if known.origins.insert(origin) {
            known.save();
        }
        Some(())
    });
}

/// Every origin the profile knows, with those its open pages show.
fn known_origins(state: &State, profile: &str) -> Vec<String> {
    let mut origins: BTreeSet<String> = state
        .known
        .get(profile)
        .map(|known| known.origins.clone())
        .unwrap_or_default();
    origins.extend(
        state
            .pages
            .values()
            .filter(|page| page.profile == profile)
            .filter_map(|page| origin_of(&page.url)),
    );
    origins.into_iter().collect()
}

/// The profile's data is cleared: it knows only the origins its open pages show, which may store again.
fn forget_origins(state: &mut State, profile: &str) {
    let showing: BTreeSet<String> = state
        .pages
        .values()
        .filter(|page| page.profile == profile)
        .filter_map(|page| origin_of(&page.url))
        .collect();
    if let Some(known) = state.known.get_mut(profile) {
        known.origins = showing;
        known.save();
    }
}

/// Asks the shell `tag` for the page `id`, which waits on `question` until it answers.
fn ask(tag: &str, id: i64, question: Question, mut fields: Value) {
    let Some(serial) = with(|state| {
        state.last_question += 1;
        state.questions.insert(state.last_question, (id, question));
        state.last_question
    }) else {
        return;
    };
    fields["serial"] = serial.into();
    emit(tag, id, fields);
}

/// The shell's answer to a question the page `id` asked. An answer for another page, or for a question
/// that is gone (the page closed, or Chromium took the prompt away), settles nothing.
fn answer(op: &str, cmd: &Value, id: i64, serial: i64) {
    let Some(question) = with(|state| {
        let (page, _) = state.questions.get(&serial)?;
        if *page != id {
            return None;
        }
        state
            .questions
            .remove(&serial)
            .map(|(_, question)| question)
    })
    .flatten() else {
        return;
    };
    let allowed = cmd.get("value").and_then(Value::as_bool) == Some(true);
    match (op, question) {
        ("credentials", Question::SignIn(callback)) => {
            match (string(cmd, "username"), string(cmd, "password")) {
                (Some(name), Some(password)) => callback.cont(
                    Some(&CefString::from(name.as_str())),
                    Some(&CefString::from(password.as_str())),
                ),
                // Nobody signs in: the load goes on to the server's own page for that.
                _ => callback.cancel(),
            }
        }
        ("leave", Question::Leave(callback)) => {
            // Stay: the page is the shell's again, and a later close asks afresh.
            if !allowed {
                with(|state| state.pages.get_mut(&id).map(|page| page.trying_close = false));
            }
            callback.cont(allowed.into(), Some(&CefString::from("")))
        }
        ("trust", Question::Trust(callback)) => {
            if allowed {
                callback.cont()
            } else {
                callback.cancel()
            }
        }
        ("permission", Question::Media(callback, asked)) => {
            if allowed {
                callback.cont(asked)
            } else {
                callback.cancel()
            }
        }
        ("permission", Question::Prompt(callback, _)) => callback.cont(if allowed {
            PermissionRequestResult::ACCEPT
        } else {
            PermissionRequestResult::DENY
        }),
        ("external", Question::External(url)) => {
            #[cfg(not(target_os = "macos"))]
            if allowed && app_for(&url).is_some() {
                bark_desktop::open_link(&url)
            }
            with(|state| {
                state
                    .pages
                    .get_mut(&id)
                    .map(|page| page.external_answered = Some(Instant::now()))
            });
            #[cfg(target_os = "macos")]
            if allowed && let Ok(url) = CString::new(url) {
                // SAFETY: a C string that lives through the call, on the main thread.
                #[cfg(target_os = "macos")]
                unsafe {
                    bark_chromium_open(url.as_ptr())
                }
            }
        }
        // An answer of another kind than the question: it stays asked.
        (_, question) => {
            with(|state| state.questions.insert(serial, (id, question)));
        }
    }
}

/// The page is gone: what it waited on is refused, since Chromium must hear an answer.
fn forget_questions(id: i64) {
    let asked = with(|state| {
        let serials: Vec<i64> = state
            .questions
            .iter()
            .filter(|(_, (page, _))| *page == id)
            .map(|(serial, _)| *serial)
            .collect();
        serials
            .into_iter()
            .filter_map(|serial| state.questions.remove(&serial))
            .map(|(_, question)| question)
            .collect::<Vec<_>>()
    })
    .unwrap_or_default();
    for question in asked {
        match question {
            Question::SignIn(callback) => callback.cancel(),
            Question::Trust(callback) => callback.cancel(),
            Question::Media(callback, _) => callback.cancel(),
            Question::Prompt(callback, _) => callback.cont(PermissionRequestResult::DENY),
            Question::External(_) => {}
            // The page goes anyway.
            Question::Leave(callback) => callback.cont(1, Some(&CefString::from(""))),
        }
    }
}

/// The scheme, host and port of `url`, lowercased, with the port of a scheme that has its own filled in.
fn parts(url: &str) -> Option<(String, String, Option<u16>)> {
    let (scheme, rest) = url.split_once("://")?;
    let scheme = scheme.to_ascii_lowercase();
    let authority = rest.split(['/', '?', '#']).next()?;
    let authority = authority.rsplit('@').next()?;
    if authority.is_empty() {
        return None;
    }
    let (host, port) = match authority.strip_prefix('[') {
        Some(v6) => {
            let (host, after) = v6.split_once(']')?;
            (format!("[{host}]"), after.strip_prefix(':'))
        }
        None => match authority.rsplit_once(':') {
            Some((host, port)) => (host.to_owned(), Some(port)),
            None => (authority.to_owned(), None),
        },
    };
    let port = match port.filter(|port| !port.is_empty()) {
        Some(port) => Some(port.parse::<u16>().ok()?),
        None => default_port(&scheme),
    };
    Some((scheme, host.to_ascii_lowercase(), port))
}

fn default_port(scheme: &str) -> Option<u16> {
    match scheme {
        "https" | "wss" => Some(443),
        "http" | "ws" => Some(80),
        _ => None,
    }
}

/// The origin of `url` as the site controls name a site, `scheme://host[:port]`, or none for an address
/// that has no host.
fn origin_of(url: &str) -> Option<String> {
    let (scheme, host, port) = parts(url)?;
    Some(
        match port.filter(|port| Some(*port) != default_port(&scheme)) {
            Some(port) => format!("{scheme}://{host}:{port}"),
            None => format!("{scheme}://{host}"),
        },
    )
}

/// The host of `url`, lowercased.
fn host_of(url: &str) -> Option<String> {
    parts(url).map(|(_, host, _)| host)
}

/// Whether two addresses are of one site, `host:port`, as WebKit's pages tell a page's own site from one
/// it loads something of (`siteKey` in `PageEngine.swift`).
fn same_site(a: &str, b: &str) -> bool {
    let site = |url: &str| parts(url).map(|(_, host, port)| (host, port));
    site(a).is_some_and(|a| Some(a) == site(b))
}

/// Whether a cookie of `domain` is sent to `host`: a host's own cookie to that host alone, and a
/// domain's (a dot first) to it and every host under it.
fn sent_to(domain: &str, host: &str) -> bool {
    let (domain, host) = (domain.to_ascii_lowercase(), host.to_ascii_lowercase());
    match domain.strip_prefix('.') {
        Some(shared) => host == shared || host.ends_with(&format!(".{shared}")),
        None => host == domain,
    }
}

/// Whether `origin` is the page's own, rather than that of a frame in it.
fn own_origin(id: i64, origin: &str) -> bool {
    with(|state| {
        state
            .pages
            .get(&id)
            .is_some_and(|page| origin_of(&page.url).as_deref() == Some(origin))
    })
    .unwrap_or(false)
}

/// What a page asks for, as the shell names it (`Permission` in `transport.ts`): none when it asks for
/// anything else, or anything the app cannot have.
fn permissions_of(asked: &[(bool, &'static str)]) -> Option<Vec<&'static str>> {
    let named: Vec<&'static str> = asked
        .iter()
        .filter(|(wanted, _)| *wanted)
        .map(|(_, name)| *name)
        .collect();
    (!named.is_empty() && named.iter().all(|name| described(name))).then_some(named)
}

/// Chromium's names for what is wrong with a certificate (`net/base/net_error_list.h`), which the
/// browser has words for.
fn certificate_error(code: i32) -> &'static str {
    match code {
        -200 => "net::ERR_CERT_COMMON_NAME_INVALID",
        -201 => "net::ERR_CERT_DATE_INVALID",
        -202 => "net::ERR_CERT_AUTHORITY_INVALID",
        -203 => "net::ERR_CERT_CONTAINS_ERRORS",
        -204 => "net::ERR_CERT_NO_REVOCATION_MECHANISM",
        -205 => "net::ERR_CERT_UNABLE_TO_CHECK_REVOCATION",
        -206 => "net::ERR_CERT_REVOKED",
        -208 => "net::ERR_CERT_WEAK_SIGNATURE_ALGORITHM",
        -210 => "net::ERR_CERT_NON_UNIQUE_NAME",
        -211 => "net::ERR_CERT_WEAK_KEY",
        -212 => "net::ERR_CERT_NAME_CONSTRAINT_VIOLATION",
        -213 => "net::ERR_CERT_VALIDITY_TOO_LONG",
        -214 => "net::ERR_CERTIFICATE_TRANSPARENCY_REQUIRED",
        -216 => "net::ERR_CERT_KNOWN_INTERCEPTION_BLOCKED",
        _ => "net::ERR_CERT_INVALID",
    }
}

/// The certificate's fingerprint as WebKit's pages give it: `sha256/` and the base64 of the SHA-256 of
/// its DER bytes.
fn fingerprint(info: &Sslinfo) -> String {
    use base64::Engine as _;
    let Some(der) = info.x509_certificate().and_then(|cert| cert.derencoded()) else {
        return String::new();
    };
    let mut bytes = vec![0; der.size()];
    der.data(Some(&mut bytes), 0);
    let digest = <sha2::Sha256 as sha2::Digest>::digest(&bytes);
    format!(
        "sha256/{}",
        base64::engine::general_purpose::STANDARD.encode(digest)
    )
}

/// The schemes a page goes to itself; any other is a link another app opens.
const WEB_SCHEMES: [&str; 15] = [
    // An extension's own pages: its popup, its options, a page it opens in a tab.
    "chrome-extension",
    "http",
    "https",
    "about",
    "data",
    "blob",
    "file",
    "javascript",
    "ws",
    "wss",
    "filesystem",
    "chrome",
    "chrome-error",
    "devtools",
    "view-source",
];

/// The page went to a link another app opens: it stays where it is, and the shell asks the person,
/// one question at a time, and none for a while after one is answered. A frame asks only when a
/// person pressed something in it.
fn external(id: i64, url: String, source: String, main_frame: bool, gesture: bool) {
    let quiet = with(|state| {
        let asking = state
            .questions
            .values()
            .any(|(page, question)| *page == id && matches!(question, Question::External(_)));
        let answered = state
            .pages
            .get(&id)
            .and_then(|page| page.external_answered)
            .is_some_and(|at| at.elapsed().as_millis() < EXTERNAL_QUIET_MS);
        let gone = !state.pages.contains_key(&id);
        asking || answered || gone
    })
    .unwrap_or(true);
    if quiet || !(main_frame || gesture) {
        return;
    }
    let Some(app) = app_for(&url) else { return };
    ask(
        "External",
        id,
        Question::External(url.clone()),
        json!({ "url": url, "app": app, "source": source, "mainFrame": main_frame }),
    );
}

const EXTERNAL_QUIET_MS: u128 = 3000;

/// Downloads `url` in the profile, as a link to it would, in a page of the profile's (`download` in
/// `transport.ts`). With none open there is nothing to download in: it starts, and is cut off.
fn start_download(cmd: &Value) {
    let (Some(profile), Some(url)) = (string(cmd, "profile"), string(cmd, "url")) else {
        return;
    };
    let started = string(cmd, "root").is_some_and(|root| start(&root))
        || STATE.with(|state| state.borrow().is_some());
    if started && hold(cmd) {
        return;
    }
    let browser = with(|state| {
        let mut pages: Vec<&Page> = state
            .pages
            .values()
            .filter(|page| page.profile == profile)
            .collect();
        pages.sort_by_key(|page| !page.navigated);
        pages.first().map(|page| page.browser.clone())
    })
    .flatten();
    let Some((browser, host)) =
        browser.and_then(|browser| browser.host().map(|host| (browser, host)))
    else {
        let id = with(|state| {
            state.refused += 1;
            state.refused - 1
        })
        .unwrap_or(REFUSED_DOWNLOADS);
        let name = url
            .rsplit('/')
            .next()
            .filter(|name| !name.is_empty())
            .unwrap_or("download");
        emit(
            "Download",
            id,
            json!({ "profile": profile, "name": name, "url": url }),
        );
        return emit(
            "DownloadDone",
            id,
            json!({ "state": "Interrupted", "message": "No Chromium page of the profile is open." }),
        );
    };
    let key = browser.identifier();
    with(|state| state.starting.push((key, url.clone())));
    host.start_download(Some(&CefString::from(url.as_str())));
}

/// Where the ids of downloads that never began start: past every id Chromium gives one, which counts up
/// from 1 for the process.
const REFUSED_DOWNLOADS: i64 = 1 << 31;

/// Cancels the download `key`, as the shell asked or its profile went. One that was never placed, and that
/// Chromium has said nothing of since it waited to hear where it goes, is cancelled by letting that wait
/// go, after which Chromium may say nothing more: it is ended here. One that was placed is writing: it
/// stays, flagged, until Chromium gives what cancels it (`on_download_updated`), which then does.
fn cancel_download(key: u32) {
    let found = with(|state| {
        let download = state.downloads.get_mut(&key)?;
        let steps = download.flow.cancel();
        let unheard = !download.flow.placed && download.flow.item.is_none();
        let announced = download.announced;
        let browser = download.browser;
        if unheard {
            state.downloads.remove(&key);
            state.ended.insert(key);
        }
        Some((steps, unheard && announced, browser.filter(|_| unheard)))
    })
    .flatten();
    let Some((steps, ended, browser)) = found else { return };
    run_steps(steps);
    if let Some(browser) = browser {
        unpark(browser, false);
    }
    if ended {
        emit(
            "DownloadDone",
            i64::from(key),
            json!({ "state": "Cancelled" }),
        );
    }
}

fn download_command(op: &str, cmd: &Value, download: i64) {
    let Ok(key) = u32::try_from(download) else {
        return;
    };
    if op == "downloadCancel" {
        return cancel_download(key);
    }
    let steps = with(|state| {
        let found = state.downloads.get_mut(&key)?;
        Some(match op {
            "downloadTo" => found.flow.to(string(cmd, "path").unwrap_or_default()),
            "downloadPause" => found.flow.pause(true),
            _ => found.flow.pause(false),
        })
    })
    .flatten()
    .unwrap_or_default();
    run_steps(steps);
}

/// Chromium's names for a cookie's `SameSite`, as `CookieDetails` (`packages/engine`) gives them.
const SAME_SITE: [(&str, sys::cef_cookie_same_site_t); 4] = [
    (
        "unspecified",
        sys::cef_cookie_same_site_t::CEF_COOKIE_SAME_SITE_UNSPECIFIED,
    ),
    (
        "no_restriction",
        sys::cef_cookie_same_site_t::CEF_COOKIE_SAME_SITE_NO_RESTRICTION,
    ),
    (
        "lax",
        sys::cef_cookie_same_site_t::CEF_COOKIE_SAME_SITE_LAX_MODE,
    ),
    (
        "strict",
        sys::cef_cookie_same_site_t::CEF_COOKIE_SAME_SITE_STRICT_MODE,
    ),
];

/// Microseconds between 1601, where Chromium counts time from, and 1970.
const WINDOWS_EPOCH: i64 = 11_644_473_600_000_000;

/// A cookie as `CookieDetails` gives it, and the address it is set for. Without a domain it is the
/// address's host's alone.
fn cookie_of(details: &Value) -> Option<(String, Cookie)> {
    let text = |key: &str| details.get(key).and_then(Value::as_str).unwrap_or_default();
    let (name, url) = (text("name"), text("url"));
    if name.is_empty() || url.is_empty() {
        return None;
    }
    let path = if text("path").is_empty() {
        "/"
    } else {
        text("path")
    };
    let expires = details.get("expirationDate").and_then(Value::as_f64);
    let same_site = SAME_SITE
        .iter()
        .find(|(named, _)| *named == text("sameSite"))
        .map_or(
            sys::cef_cookie_same_site_t::CEF_COOKIE_SAME_SITE_UNSPECIFIED,
            |(_, value)| *value,
        );
    let cookie = Cookie {
        name: CefString::from(name),
        value: CefString::from(text("value")),
        domain: CefString::from(text("domain")),
        path: CefString::from(path),
        secure: (details.get("secure").and_then(Value::as_bool) == Some(true)).into(),
        httponly: (details.get("httpOnly").and_then(Value::as_bool) == Some(true)).into(),
        has_expires: expires.is_some().into(),
        expires: expires
            .map(|seconds| Basetime {
                val: (seconds * 1_000_000.) as i64 + WINDOWS_EPOCH,
            })
            .unwrap_or_default(),
        same_site: same_site.into(),
        ..Default::default()
    };
    Some((url.to_owned(), cookie))
}

/// Whether the cookie `details` describe has expired: one with no expiry, a session cookie, has not.
fn expired(details: &Value) -> bool {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0., |since| since.as_secs_f64());
    details
        .get("expirationDate")
        .and_then(Value::as_f64)
        .is_some_and(|seconds| seconds <= now)
}

/// A cookie as `CookieDetails` names it, with the address it is sent to.
fn details_of(cookie: &Cookie) -> Value {
    let domain = text(&cookie.domain);
    let path = text(&cookie.path);
    let secure = cookie.secure == 1;
    // Chromium names a host's own cookie by its host, and a domain's with a dot first.
    let shared = domain.starts_with('.');
    let host = domain.trim_start_matches('.');
    let same_site = sys::cef_cookie_same_site_t::from(cookie.same_site);
    let mut details = json!({
        "url": format!("{}://{host}{path}", if secure { "https" } else { "http" }),
        "name": text(&cookie.name),
        "value": text(&cookie.value),
        "path": path,
        "secure": secure,
        "httpOnly": cookie.httponly == 1,
        "sameSite": SAME_SITE
            .iter()
            .find(|(_, value)| *value == same_site)
            .map_or("unspecified", |(named, _)| named),
    });
    if shared {
        details["domain"] = domain.into();
    }
    if cookie.has_expires == 1 {
        details["expirationDate"] =
            ((cookie.expires.val - WINDOWS_EPOCH) as f64 / 1_000_000.).into();
    }
    details
}

/// The address a cookie is sent to, by which Chromium deletes it with others of its name sent there.
fn sent_address(cookie: &Cookie) -> String {
    let domain = text(&cookie.domain);
    let scheme = if cookie.secure == 1 { "https" } else { "http" };
    let path = text(&cookie.path);
    let path = if path.is_empty() { "/".into() } else { path };
    format!("{scheme}://{}{path}", domain.trim_start_matches('.'))
}

fn text(value: &CefString) -> String {
    value.to_string()
}

/// The cookies a visit found, answered once: as the last is visited, or when Chromium lets go of the
/// visitor, which it does without visiting a store that has none.
struct Visit {
    pending: Pending,
    found: RefCell<Vec<Value>>,
}

impl Drop for Visit {
    fn drop(&mut self) {
        self.pending.answer(Ok(Value::Array(self.found.take())));
    }
}

wrap_cookie_visitor! {
    struct BarkCookies {
        visit: Rc<Visit>,
    }

    impl CookieVisitor {
        fn visit(
            &self,
            cookie: Option<&Cookie>,
            count: ::std::os::raw::c_int,
            total: ::std::os::raw::c_int,
            _delete_cookie: Option<&mut ::std::os::raw::c_int>,
        ) -> ::std::os::raw::c_int {
            if let Some(cookie) = cookie {
                self.visit.found.borrow_mut().push(details_of(cookie));
            }
            if count + 1 >= total {
                self.visit
                    .pending
                    .answer(Ok(Value::Array(self.visit.found.take())));
            }
            1
        }
    }
}

/// Cookies set together, answered once Chromium has set the last: an error if any was not.
struct Batch {
    pending: Pending,
    left: Cell<usize>,
    all: Cell<bool>,
}

impl Batch {
    fn one(&self, set: bool) {
        if !set {
            self.all.set(false);
        }
        let left = self.left.get().saturating_sub(1);
        self.left.set(left);
        if left == 0 {
            self.pending.answer(if self.all.get() {
                Ok(Value::Null)
            } else {
                Err("A cookie was not set".into())
            });
        }
    }
}

wrap_set_cookie_callback! {
    struct BarkCookieSet {
        batch: Rc<Batch>,
    }

    impl SetCookieCallback {
        fn on_complete(&self, success: ::std::os::raw::c_int) {
            self.batch.one(success == 1);
        }
    }
}

wrap_delete_cookies_callback! {
    struct BarkCookieRemoved {
        batch: Rc<Batch>,
    }

    impl DeleteCookiesCallback {
        fn on_complete(&self, _num_deleted: ::std::os::raw::c_int) {
            // Done, whether or not it found the cookie: either way it is not there.
            self.batch.one(true);
        }
    }
}

/// A `clear` under way: whether its cookies went, and its answer.
struct Clearing {
    pending: Pending,
    cookies: Cell<bool>,
}

/// The cookies sent to `host`, found as they are visited (each as the address it is sent to and its
/// name). Once Chromium lets go of the visitor each is deleted, and `then` runs once Chromium has said
/// each deletion is done: a visitor's own deletion is never confirmed, and a page could still read a
/// cookie Chromium had not yet deleted.
struct Sweep {
    host: String,
    found: RefCell<Vec<(String, String)>>,
    manager: CookieManager,
    clearing: Rc<Clearing>,
    then: RefCell<Option<Box<dyn FnOnce()>>>,
}

impl Drop for Sweep {
    fn drop(&mut self) {
        let Some(then) = self.then.take() else { return };
        let (found, manager, clearing) = (
            self.found.take(),
            self.manager.clone(),
            self.clearing.clone(),
        );
        // Outside CEF's call, which lets go of the visitor.
        later(
            0,
            Box::new(move || {
                let deleting = Rc::new(Deleting {
                    clearing,
                    all: Cell::new(true),
                    then: RefCell::new(Some(then)),
                });
                for (url, name) in found {
                    let mut done = BarkCookieDeleted::new(deleting.clone());
                    let url = CefString::from(url.as_str());
                    let name = CefString::from(name.as_str());
                    if manager.delete_cookies(Some(&url), Some(&name), Some(&mut done)) != 1 {
                        deleting.all.set(false);
                    }
                }
            }),
        );
    }
}

/// Cookies being deleted one by one: once Chromium has let go of the last deletion's callback, each
/// having said it is done, `then` runs, with the clearing told whether every one was.
struct Deleting {
    clearing: Rc<Clearing>,
    all: Cell<bool>,
    then: RefCell<Option<Box<dyn FnOnce()>>>,
}

impl Drop for Deleting {
    fn drop(&mut self) {
        if !self.all.get() {
            self.clearing.cookies.set(false);
        }
        if let Some(then) = self.then.take() {
            later(0, then);
        }
    }
}

wrap_delete_cookies_callback! {
    struct BarkCookieDeleted {
        deleting: Rc<Deleting>,
    }

    impl DeleteCookiesCallback {
        fn on_complete(&self, _num_deleted: ::std::os::raw::c_int) {
            // Done, whether or not it found the cookie: one deleted with another of its name is gone.
        }
    }
}

wrap_cookie_visitor! {
    struct BarkSweep {
        sweep: Rc<Sweep>,
    }

    impl CookieVisitor {
        fn visit(
            &self,
            cookie: Option<&Cookie>,
            _count: ::std::os::raw::c_int,
            _total: ::std::os::raw::c_int,
            _delete_cookie: Option<&mut ::std::os::raw::c_int>,
        ) -> ::std::os::raw::c_int {
            if let Some(cookie) = cookie
                && sent_to(&text(&cookie.domain), &self.sweep.host)
            {
                self.sweep.found.borrow_mut().push((sent_address(cookie), text(&cookie.name)));
            }
            1
        }
    }
}

wrap_delete_cookies_callback! {
    struct BarkCookiesDeleted {
        then: Rc<Then>,
    }

    impl DeleteCookiesCallback {
        fn on_complete(&self, _num_deleted: ::std::os::raw::c_int) {
            self.then.run();
        }
    }
}

wrap_app! {
    struct BarkApp;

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
                || (std::env::var("BARK_TRIAL_SMOKE").as_deref() == Ok("1")
                    && std::env::var("BARK_WINDOW").as_deref() == Ok("hidden"))
            {
                line.append_switch(Some(&CefString::from(
                    "disable-backgrounding-occluded-windows",
                )));
            }
            line.append_switch_with_value(
                Some(&CefString::from("component-updater")),
                Some(&CefString::from(ON_REQUEST)),
            );
            // Chromium keeps the key it encrypts cookies with in the keychain ("Bark Chromium Safe
            // Storage"), which allows it only to the exact build that asked: a bare executable, rebuilt
            // by every run in the workspace, would ask for the login password each time. Only Bark.app,
            // which is signed and stays the same app, uses the keychain.
            #[cfg(target_os = "macos")]
            if helper().is_none() {
                line.append_switch(Some(&CefString::from("use-mock-keychain")));
            }
            line.append_switch_with_value(
                Some(&CefString::from("disable-features")),
                Some(&CefString::from(DISABLED_FEATURES.join(",").as_str())),
            );
            // The Chromium smoke run lists the switches Chromium starts with, as chrome://version does.
            if browser && std::env::var("BARK_TRIAL_SMOKE").as_deref() == Ok("1") {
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
    struct BarkProcess;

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
            for cmd in held {
                apply(&cmd, std::ptr::null_mut());
            }
            // The global context, which Chrome's own windows and a page with no profile of Bark's use.
            if let Some(global) = request_context_get_global_context() {
                set_profile_prefs(&global, "the global context");
            }
            widevine();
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
const WIDEVINE: &str = "oimompecagnajdejgnnjijobebaeigek";

/// Chromium's switches in Bark (docs/rune-chromium.md, "Google's services and security updates"): the
/// calls to Google a browser of Bark's does not make, and Chrome's own prompts it has no place for.
///
/// `disable-background-networking` is not among them: in Chromium 158 it is what stops Safe Browsing's list
/// updates (`chrome_sb_protocol_config_provider.cc`). What else it held back in 158 stays off without it:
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
const SWITCHES: &[&str] = &[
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
const DISABLED_FEATURES: &[&str] = &[
    // Optimization hints and the models they download from Google.
    "OptimizationHints",
    // Casting (Cast, DIAL), which looks for devices on the network.
    "MediaRouter",
    // Autofill's form-type queries to Google.
    "AutofillServerCommunication",
    // `AperitifHelpers` would run Chromium's processes from helper apps of another set of names ("bark-rune
    // Helper (Aperitif …)") than the ones CEF lays out and Bark.app has, which link the framework at launch
    // rather than load it (docs/rune-chromium.md, "Memory").
    "AperitifHelpers",
    // A hidden tab keeps its last frame in GPU memory for an instant switch back: about 21 MB for a
    // 1440×900 window on a Retina display, up to 59 MB for a full-screen 5K one. Chromium keeps five, and
    // ten when memory is plentiful; Bark keeps five (not yet measured in Bark: docs/rune-chromium.md,
    // "Memory").
    "ScalableFrameEviction",
];

/// How the component updater runs (`--component-updater`): its periodic check, which would fetch every
/// component Chromium registers (19 in CEF 158: models, Privacy Sandbox lists and the like), waits a year,
/// so no session reaches it, and it sends Google no pings. Bark asks it only for what it wants, by id:
/// Widevine (`widevine`) and, once Widevine's request is done, the security components
/// (`security_components`), one request at a time. One installed before registers as Chromium starts,
/// without asking.
const ON_REQUEST: &str = "initial-delay=31536000,disable-pings";

/// The components that keep Chromium's certificate checks and Safe Browsing current, as Chrome keeps them,
/// by id and what they are. Out of date, a revoked certificate still passes and a new phishing page's
/// download warnings lag.
const SECURITY_COMPONENTS: &[(&str, &str)] = &[
    // Revoked certificates and keys (CRLSet), pushed by Google within hours of a revocation.
    ("hfnkpimlhhgieaddgfemjhofmfblmnib", "CRLSet"),
    // PKI metadata: Certificate Transparency's log list (Chromium refuses CT-required certificates once
    // its built-in list is ten weeks old), key pins and the Chrome Root Store's updates.
    ("efniojlnjndmcbiieegkicadnoecjjef", "PKI metadata"),
    // Safe Browsing's file type policies: which downloads are dangerous, for its download warnings.
    ("khaoiebndkojlmppeemjhbpbandiljpe", "File type policies"),
];

/// How often the security components are asked for again: Chrome's own check interval.
const SECURITY_COMPONENTS_EVERY_MS: i64 = 5 * 3600 * 1000;

/// How soon they are asked for again after a round in which one was not installed or failed to update.
const SECURITY_COMPONENTS_RETRY_MS: i64 = 30 * 60 * 1000;

/// Whether the security components have been started, which Widevine's request does once it is done.
static SECURITY_STARTED: AtomicBool = AtomicBool::new(false);

/// Whether a request of this round of the security components failed.
static SECURITY_FAILED: AtomicBool = AtomicBool::new(false);

/// Starts the security components once, after Widevine's request: one request at a time to the updater.
fn start_security_components() {
    if !SECURITY_STARTED.swap(true, Ordering::AcqRel) {
        later(0, Box::new(|| security_components(0)));
    }
}

/// Asks the component updater for each security component once Chromium has registered them, then every
/// `SECURITY_COMPONENTS_EVERY_MS`. A launch keeps what an earlier one installed and asks only to update it.
fn security_components(looked: u32) {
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
fn security_component(index: usize) {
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
fn installed_version(component: &Component) -> Option<String> {
    let version = CefString::from(&component.version()).to_string();
    (!version.is_empty() && version != "0.0.0.0").then_some(version)
}

wrap_component_update_callback! {
    struct BarkSecurityComponent {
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
            if std::env::var("BARK_TRIAL_SMOKE").as_deref() == Ok("1") {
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
fn widevine_installed(updater: &ComponentUpdater) -> bool {
    updater
        .component_by_id(Some(&CefString::from(WIDEVINE)))
        .is_some_and(|component| installed_version(&component).is_some())
}

/// Tells the shell where Widevine is (`engine/chromium/engine.ts`): `Ready`, `Pending` while its CDM is
/// fetched, or `Unsupported` when it could not be.
fn widevine_state(state: &str) {
    emit("Widevine", 0, json!({ "state": state }));
}

/// Asks the component updater for Widevine's CDM, the one component it fetches, once Chromium's context is
/// up: the first time to install it, and after that to update it. A page loaded before it is installed
/// finds no key system until it loads again.
fn widevine() {
    widevine_state("Pending");
    widevine_registered(0);
}

/// How often, and how many times, `widevine_registered` looks for Widevine among the components.
const WIDEVINE_LOOK_MS: i64 = 250;
const WIDEVINE_LOOKS: u32 = 120;

/// How long the security components wait for Widevine's request before they start without it.
const WIDEVINE_WAIT_MS: i64 = 2 * 60 * 1000;
// A request that never completes holds the security components back less than a failed round would.
const _: () = assert!(WIDEVINE_WAIT_MS > 0 && WIDEVINE_WAIT_MS < SECURITY_COMPONENTS_RETRY_MS);

/// Asks for Widevine's CDM once Chromium has registered its components, which it does a moment after its
/// context is up: asked before, the updater does not know it.
fn widevine_registered(looked: u32) {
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
    struct BarkWidevine;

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

/// A page's handlers, made once for its client and given each time CEF asks for one.
#[derive(Clone)]
struct Handlers {
    display: DisplayHandler,
    life_span: LifeSpanHandler,
    load: LoadHandler,
    focus: FocusHandler,
    find: FindHandler,
    requests: RequestHandler,
    downloads: DownloadHandler,
    permissions: PermissionHandler,
    #[cfg(target_os = "macos")]
    dialogs: JsdialogHandler,
}

// Developer Tools' client: Chromium's defaults, in a window of its own.
wrap_client! {
    struct DevToolsClient;

    impl Client {}
}

wrap_client! {
    struct BarkClient {
        handlers: Handlers,
    }

    impl Client {
        #[cfg(not(target_os="macos"))]
        fn keyboard_handler(&self) -> Option<KeyboardHandler> {Some(desktop::keyboard())}
        #[cfg(target_os="macos")]
        fn keyboard_handler(&self) -> Option<KeyboardHandler> {Some(macos::PageKeys::new())}

        fn display_handler(&self) -> Option<DisplayHandler> {
            Some(self.handlers.display.clone())
        }
        fn life_span_handler(&self) -> Option<LifeSpanHandler> {
            Some(self.handlers.life_span.clone())
        }
        fn load_handler(&self) -> Option<LoadHandler> {
            Some(self.handlers.load.clone())
        }
        fn focus_handler(&self) -> Option<FocusHandler> {
            Some(self.handlers.focus.clone())
        }
        fn find_handler(&self) -> Option<FindHandler> {
            Some(self.handlers.find.clone())
        }
        fn request_handler(&self) -> Option<RequestHandler> {
            Some(self.handlers.requests.clone())
        }
        fn download_handler(&self) -> Option<DownloadHandler> {
            Some(self.handlers.downloads.clone())
        }
        fn permission_handler(&self) -> Option<PermissionHandler> {
            Some(self.handlers.permissions.clone())
        }
        #[cfg(target_os = "macos")]
        fn jsdialog_handler(&self) -> Option<JsdialogHandler> {
            Some(self.handlers.dialogs.clone())
        }
    }
}

impl BarkClient {
    /// The client of the page `id`.
    fn make(id: i64) -> Client {
        BarkClient::new(Handlers {
            display: BarkDisplay::new(),
            life_span: BarkLifeSpan::new(id),
            load: BarkLoad::new(),
            focus: BarkFocus::new(),
            find: BarkFind::new(),
            requests: BarkRequests::new(),
            downloads: BarkDownloads::new(),
            permissions: BarkPermissions::new(),
            #[cfg(target_os = "macos")]
            dialogs: BarkDialogs::new(),
        })
    }
}

/// Where the page is among its Back and Forward now.
fn trail(browser: &Browser) -> Trail {
    let found = Rc::new(RefCell::new(Trail::default()));
    if let Some(host) = browser.host() {
        let mut visitor = BarkTrail::new(found.clone());
        host.navigation_entries(Some(&mut visitor), 0);
    }
    found.take()
}

wrap_navigation_entry_visitor! {
    struct BarkTrail {
        found: Rc<RefCell<Trail>>,
    }

    impl NavigationEntryVisitor {
        fn visit(
            &self,
            entry: Option<&mut NavigationEntry>,
            current: ::std::os::raw::c_int,
            index: ::std::os::raw::c_int,
            total: ::std::os::raw::c_int,
        ) -> ::std::os::raw::c_int {
            let mut found = self.found.borrow_mut();
            found.total = total;
            if current == 1 {
                found.index = index;
            }
            let url = entry.map(|entry| CefString::from(&entry.url()).to_string()).unwrap_or_default();
            found.urls.push(url);
            1
        }
    }
}

/// How the page came from `before` to `now` (`step` in `transport.ts`); `moved` when Chromium says it
/// went Back or Forward. A step to the next entry is a move along them when that entry was there before,
/// at the same address, and nothing ahead of it went: a new entry drops what was ahead.
fn step(before: &Trail, now: &Trail, moved: bool) -> Value {
    let kept = |at: i32| {
        let at = usize::try_from(at).ok();
        at.and_then(|at| before.urls.get(at)) == at.and_then(|at| now.urls.get(at))
    };
    if before.total == 0 {
        json!({ "entry": "Push" })
    } else if moved {
        json!({ "entry": "Move", "by": now.index - before.index })
    } else if now.index == before.index && now.total <= before.total {
        json!({ "entry": "Replace" })
    } else if now.index == before.index + 1
        && !(now.total == before.total && now.total > now.index && kept(now.index))
    {
        json!({ "entry": "Push" })
    } else {
        json!({ "entry": "Move", "by": now.index - before.index })
    }
}

/// The page's new place among its Back and Forward, with the step that took it there.
fn stepped(id: i64, browser: &Browser, moved: bool) -> Value {
    let now = trail(browser);
    with(|state| {
        let page = state.pages.get_mut(&id)?;
        let before = std::mem::replace(&mut page.trail, now.clone());
        Some(step(&before, &now, moved))
    })
    .flatten()
    .unwrap_or_else(|| json!({}))
}

wrap_load_handler! {
    struct BarkLoad;

    impl LoadHandler {
        fn on_loading_state_change(
            &self,
            browser: Option<&mut Browser>,
            is_loading: ::std::os::raw::c_int,
            _can_go_back: ::std::os::raw::c_int,
            _can_go_forward: ::std::os::raw::c_int,
        ) {
            let Some(id) = shown_page(browser) else { return };
            let loading = is_loading == 1;
            let (was, failed) = with(|state| {
                state.pages.get_mut(&id).map(|page| {
                    let was = std::mem::replace(&mut page.loading, loading);
                    if loading && !was {
                        page.failed = None;
                    }
                    // Where it was going is where it went, or nowhere.
                    if !loading {
                        page.navigating = None;
                    }
                    (was, page.failed.is_some())
                })
            })
            .flatten()
            .unwrap_or((loading, false));
            if loading && !was {
                emit("Start", id, json!({}));
            } else if !loading && was && !failed {
                emit("Finish", id, json!({}));
                #[cfg(target_os = "macos")]
                resolve_icon(id);
            }
        }

        fn on_load_start(
            &self,
            browser: Option<&mut Browser>,
            frame: Option<&mut Frame>,
            transition_type: TransitionType,
        ) {
            let Some(frame) = frame.filter(|frame| frame.is_main() == 1) else { return };
            let Some(browser) = browser.cloned() else { return };
            let Some(id) = shown_page(Some(&mut browser.clone())) else { return };
            let url = CefString::from(&frame.url()).to_string();
            let kind = sys::cef_transition_type_t::from(transition_type) as u32;
            let moved = kind & sys::cef_transition_type_t::TT_FORWARD_BACK_FLAG as u32 != 0;
            let mut event = stepped(id, &browser, moved);
            with(|state| {
                state.pages.get_mut(&id).map(|page| {
                    page.commits += 1;
                    page.url = url.clone();
                    page.navigating = None;
                    // A document at another address than the load that failed: that failure was of a
                    // load this one cut short, and this one ends as it ends. The page Chromium shows
                    // for a failure is at the address that failed, and a stopped load shows none.
                    if page
                        .failed
                        .as_ref()
                        .is_some_and(|failed| failed.aborted || failed.url != url)
                    {
                        page.failed = None;
                    }
                    // A new document has none of the last one's worlds.
                    page.worlds.clear();
                })
            });
            event["url"] = url.into();
            emit("Commit", id, event);
            emit("Favicon", id, json!({ "icon": "" }));
            sound::reset(id);
        }

        fn on_load_error(
            &self,
            browser: Option<&mut Browser>,
            frame: Option<&mut Frame>,
            error_code: Errorcode,
            error_text: Option<&CefString>,
            failed_url: Option<&CefString>,
        ) {
            if frame.is_none_or(|frame| frame.is_main() != 1) {
                return;
            }
            let Some(id) = shown_page(browser) else { return };
            let url = failed_url.map(text).unwrap_or_default();
            let code = sys::cef_errorcode_t::from(error_code) as i32;
            with(|state| {
                state.pages.get_mut(&id).map(|page| {
                    page.navigating = None;
                    page.failed = Some(Failure {
                        url,
                        aborted: code == ERR_ABORTED,
                    });
                })
            });
            let message = error_text.map(text).unwrap_or_default();
            emit("Failed", id, json!({ "message": message, "code": code }));
        }
    }
}

wrap_display_handler! {
    struct BarkDisplay;

    impl DisplayHandler {
        #[cfg(not(target_os="macos"))]
        fn on_favicon_urlchange(&self,browser:Option<&mut Browser>,icon_urls:Option<&mut CefStringList>){
            desktop::favicon(browser,icon_urls);
        }
        fn on_address_change(
            &self,
            browser: Option<&mut Browser>,
            frame: Option<&mut Frame>,
            url: Option<&CefString>,
        ) {
            if frame.is_none_or(|frame| frame.is_main() != 1) {
                return;
            }
            let Some(browser) = browser.cloned() else { return };
            let Some(id) = shown_page(Some(&mut browser.clone())) else { return };
            let url = url.map(text).unwrap_or_default();
            let commits = with(|state| state.pages.get(&id).map(|page| page.commits)).flatten();
            // A new document says its address as it commits (`on_load_start`), in the same turn: an
            // address said with no commit after it is a move within the document.
            later(0, Box::new(move || {
                let same = with(|state| {
                    state
                        .pages
                        .get(&id)
                        .map(|page| Some(page.commits) != commits || page.url == url)
                })
                .flatten()
                .unwrap_or(true);
                if same {
                    return;
                }
                let mut event = stepped(id, &browser, false);
                with(|state| state.pages.get_mut(&id).map(|page| page.url = url.clone()));
                event["url"] = url.into();
                emit("InPage", id, event);
            }));
        }

        fn on_title_change(&self, browser: Option<&mut Browser>, title: Option<&CefString>) {
            let Some(id) = shown_page(browser) else { return };
            emit("Title", id, json!({ "title": title.map(text).unwrap_or_default() }));
        }

        // An element shown full screen (a video's button, `requestFullscreen`): the shell fills the window
        // with the page, and puts it back once the page leaves full screen (`FullScreen` in `view.ts`).
        fn on_fullscreen_mode_change(&self, browser: Option<&mut Browser>, fullscreen: ::std::os::raw::c_int) {
            let Some(id) = shown_page(browser) else { return };
            emit("FullScreen", id, json!({ "value": fullscreen == 1 }));
        }
    }
}

/// What a browser's close is, when Chromium asks (`do_close`).
enum Closing {
    /// The shell closed it, or let it go before it was made: its view goes.
    Ours(Option<Container>),
    /// The page asked to close itself (`window.close()`), which the shell hears and decides.
    Asked(i64),
    Nothing,
}

wrap_life_span_handler! {
    struct BarkLifeSpan {
        id: i64,
    }

    impl LifeSpanHandler {
        fn on_after_created(&self, browser: Option<&mut Browser>) {
            match browser {
                Some(browser) if is_sweeper(self.id) => sweeper_made(self.id, browser.clone()),
                Some(browser) => made(self.id, browser.clone()),
                None => {}
            }
        }

        fn on_before_popup(
            &self,
            browser: Option<&mut Browser>,
            _frame: Option<&mut Frame>,
            popup_id: ::std::os::raw::c_int,
            target_url: Option<&CefString>,
            _target_frame_name: Option<&CefString>,
            target_disposition: WindowOpenDisposition,
            _user_gesture: ::std::os::raw::c_int,
            popup_features: Option<&PopupFeatures>,
            window_info: Option<&mut WindowInfo>,
            client: Option<&mut Option<Client>>,
            _settings: Option<&mut BrowserSettings>,
            _extra_info: Option<&mut Option<DictionaryValue>>,
            _no_javascript_access: Option<&mut ::std::os::raw::c_int>,
        ) -> ::std::os::raw::c_int {
            // A window the page asks a size of is made here, keeping its opener (`popups.rs`); for any
            // other the page stays where it is, and the shell opens the link in a tab, or a window
            // (`Open` in `view.ts`).
            let Some(browser) = browser else { return 1 };
            let source = browser.identifier();
            let Some(id) = shown_page(Some(browser)) else { return 1 };
            popups::before_popup(
                id,
                source,
                popup_id,
                target_url,
                target_disposition,
                popup_features,
                window_info,
                client,
            )
        }

        fn on_before_popup_aborted(&self, browser: Option<&mut Browser>, popup_id: ::std::os::raw::c_int) {
            if let Some(browser) = browser {
                popups::aborted(browser.identifier(), popup_id);
            }
        }

        fn do_close(&self, browser: Option<&mut Browser>) -> ::std::os::raw::c_int {
            // The shell closes its pages, and never their window: Chromium's view leaves its container,
            // which is the close of a browser in a view of the app's own.
            let Some(browser) = browser else { return 1 };
            let key = browser.identifier();
            let closing = with(|state| {
                if let Some((_, container)) = state.closing.get(&key) {
                    return Closing::Ours(*container);
                }
                let Some(page) = state.ids.get(&key).and_then(|id| state.pages.get_mut(id)) else {
                    return Closing::Nothing;
                };
                if std::mem::replace(&mut page.close_asked, true) {
                    return Closing::Nothing;
                }
                state.ids.get(&key).map_or(Closing::Nothing, |id| Closing::Asked(*id))
            })
            .unwrap_or(Closing::Nothing);
            #[cfg(not(target_os="macos"))]
            if matches!(closing, Closing::Ours(_)) { return 0; }
            match closing {
                Closing::Ours(Some(container)) => teardown(container),
                // As a WebKit page's `window.close()` is: the shell closes it, or keeps it.
                Closing::Asked(id) => emit("Close", id, json!({})),
                _ => {}
            }
            1
        }

        fn on_before_close(&self, browser: Option<&mut Browser>) {
            let Some(browser) = browser else { return };
            let key = browser.identifier();
            let gone = with(|state| {
                state.starting.retain(|(at, _)| *at != key);
                state.unloading.remove(&key);
                if let Some((id, container)) = state.closing.remove(&key) {
                    return Some((id, container, false));
                }
                // Kept for its downloads, and gone by itself (its page closed itself as it unloaded).
                if let Some((id, _, container)) = state.parked.remove(&key) {
                    return Some((id, Some(container), false));
                }
                // Gone without the shell letting it go.
                let id = state.ids.remove(&key)?;
                let page = state.pages.remove(&id)?;
                Some((id, Some(page.container), true))
            })
            .flatten();
            for (asked, then) in take_answers(key) {
                then(asked, Err("The page closed".into()));
            }
            let Some((id, container, unasked)) = gone else { return };
            if unasked {
                forget_questions(id);
                #[cfg(target_os = "macos")]
                forget_dialogs(id);
                sound::forget(id);
                popups::close_of(Some(id));
            }
            if let Some(container) = container {
                release(id, container);
            }
        }
    }
}

/// Shows the page `id`'s dialog (`kind`: `alert`, `confirm`, `prompt`, or `leave` before it unloads) as a
/// WebKit page's is (`PageDialogs`), and answers Chromium once the sheet is answered. Chromium may take
/// the dialog away first (`forget_dialogs`): an answer after that settles nothing.
#[cfg(target_os = "macos")]
fn dialog(
    id: i64,
    kind: &str,
    origin: &str,
    message: &str,
    fill: &str,
    callback: JsdialogCallback,
) {
    let Some(token) = with(|state| {
        state.next_dialog += 1;
        state.dialogs.insert(state.next_dialog, (id, callback));
        state.next_dialog
    }) else {
        return;
    };
    let c = |text: &str| CString::new(text.replace('\0', "")).unwrap_or_default();
    let (kind, origin, message, fill) = (c(kind), c(origin), c(message), c(fill));
    // SAFETY: on the main thread, with C strings that live through the call; Swift calls `answered` once
    // with the token, as a plain number.
    unsafe {
        bark_chromium_dialog(
            id,
            kind.as_ptr(),
            origin.as_ptr(),
            message.as_ptr(),
            fill.as_ptr(),
            token as usize as *mut c_void,
            answered,
        )
    };
    extern "C" fn answered(context: *mut c_void, accepted: bool, typed: *const c_char) {
        // SAFETY: Swift passes a NUL-terminated string that lives for this call.
        let typed = unsafe { CStr::from_ptr(typed) }
            .to_string_lossy()
            .into_owned();
        let token = context as usize as u64;
        let waiting = with(|state| state.dialogs.remove(&token)).flatten();
        if let Some((_, callback)) = waiting {
            callback.cont(accepted.into(), Some(&CefString::from(typed.as_str())));
        }
    }
}

/// The page `id`'s dialogs are over (it closed, or Chromium dropped them): each callback goes unanswered,
/// which Chromium takes as dismissed, and Swift takes the sheets away.
#[cfg(target_os = "macos")]
fn forget_dialogs(id: i64) {
    let had = with(|state| {
        let before = state.dialogs.len();
        state.dialogs.retain(|_, (page, _)| *page != id);
        before != state.dialogs.len()
    })
    .unwrap_or(false);
    if had {
        // SAFETY: on the main thread.
        #[cfg(target_os = "macos")]
        unsafe {
            bark_chromium_dismiss(id)
        }
    }
}

#[cfg(target_os = "macos")]
wrap_jsdialog_handler! {
    struct BarkDialogs;

    impl JsdialogHandler {
        fn on_jsdialog(
            &self,
            browser: Option<&mut Browser>,
            origin_url: Option<&CefString>,
            dialog_type: JsdialogType,
            message_text: Option<&CefString>,
            default_prompt_text: Option<&CefString>,
            callback: Option<&mut JsdialogCallback>,
            suppress_message: Option<&mut ::std::os::raw::c_int>,
        ) -> ::std::os::raw::c_int {
            let (Some(id), Some(callback)) = (popups::dialog_owner(browser), callback) else {
                // Not a page of the shell's: nobody is asked, and the page hears it dismissed.
                if let Some(suppress) = suppress_message {
                    *suppress = 1;
                }
                return 0;
            };
            use sys::cef_jsdialog_type_t as J;
            let kind = match sys::cef_jsdialog_type_t::from(dialog_type) {
                J::JSDIALOGTYPE_CONFIRM => "confirm",
                J::JSDIALOGTYPE_PROMPT => "prompt",
                _ => "alert",
            };
            let (origin, message, fill) = (
                origin_url.map(text).unwrap_or_default(),
                message_text.map(text).unwrap_or_default(),
                default_prompt_text.map(text).unwrap_or_default(),
            );
            if !agent_dialog(id, kind, &origin, &message, &fill, callback) {
                dialog(id, kind, &origin, &message, &fill, callback.clone());
            }
            1
        }

        fn on_before_unload_dialog(
            &self,
            browser: Option<&mut Browser>,
            _message_text: Option<&CefString>,
            _is_reload: ::std::os::raw::c_int,
            callback: Option<&mut JsdialogCallback>,
        ) -> ::std::os::raw::c_int {
            let Some(callback) = callback else { return 0 };
            // A page the shell let go runs its `unload` (`dispose`): it leaves without asking.
            let key = browser.as_ref().map(|browser| browser.identifier());
            // So does one kept for its downloads (`parked`), whose page goes for a blank one.
            let let_go = with(|state| {
                key.is_some_and(|key| state.closing.contains_key(&key) || state.parked.contains_key(&key))
            })
            .unwrap_or(false);
            if let_go {
                callback.cont(1, Some(&CefString::from("")));
                return 1;
            }
            let Some(id) = popups::dialog_owner(browser) else { return 0 };
            // The shell closes it as a person would (`tryClose`): the shell asks, and calls its close off on Stay.
            let closing = with(|state| state.pages.get(&id).is_some_and(|page| page.trying_close)).unwrap_or(false);
            if closing {
                ask("Leave", id, Question::Leave(callback.clone()), json!({}));
                return 1;
            }
            // Browsers no longer show a page's own words here.
            if !agent_dialog(id, "leave", "", "", "", callback) {
                dialog(id, "leave", "", "", "", callback.clone());
            }
            1
        }

        fn on_reset_dialog_state(&self, browser: Option<&mut Browser>) {
            if let Some(id) = popups::dialog_owner(browser) {
                #[cfg(target_os = "macos")]
                forget_dialogs(id);
                forget_agent_dialogs(id);
                // Chromium took its "Leave site?" away: the shell's answer settles nothing, and the page
                // is no longer closing as a person closes it.
                with(|state| {
                    let before = state.questions.len();
                    state.questions.retain(|_, (page, question)| {
                        *page != id || !matches!(question, Question::Leave(_))
                    });
                    // Only a close whose question went: one about to ask (Chromium resets the page's
                    // other dialogs as a close begins) still closes as a person closes it.
                    if state.questions.len() < before {
                        if let Some(page) = state.pages.get_mut(&id) {
                            page.trying_close = false;
                        }
                    }
                });
            }
        }
    }
}

wrap_focus_handler! {
    struct BarkFocus;

    impl FocusHandler {
        fn on_got_focus(&self, browser: Option<&mut Browser>) {
            if let Some(id) = page_of(browser) {
                #[cfg(not(target_os="macos"))]
                bark_desktop::page_active(id);
                emit("Focus", id, json!({}));
            }
        }
    }
}

wrap_find_handler! {
    struct BarkFind;

    impl FindHandler {
        fn on_find_result(
            &self,
            browser: Option<&mut Browser>,
            _identifier: ::std::os::raw::c_int,
            count: ::std::os::raw::c_int,
            _selection_rect: Option<&Rect>,
            active_match_ordinal: ::std::os::raw::c_int,
            final_update: ::std::os::raw::c_int,
        ) {
            let Some(id) = page_of(browser) else { return };
            // Chromium counts in steps, and says which match is the active one in an update after the
            // one it calls final: the count is told once final, then again as the active match moves.
            let told = with(|state| {
                let search = &mut state.pages.get_mut(&id)?.find;
                if search.request == 0 {
                    return None;
                }
                let moved = active_match_ordinal > 0 && active_match_ordinal != search.active;
                if moved {
                    search.active = active_match_ordinal;
                }
                if final_update == 1 {
                    search.matches = Some(count);
                } else if !moved {
                    return None;
                }
                let step =
                    count > 0 && search.active == 0 && !std::mem::replace(&mut search.stepped, true);
                let again = step.then(|| (search.text.clone(), search.forward));
                Some((search.request, search.matches?, search.active, again))
            })
            .flatten();
            let Some((request, matches, active, again)) = told else { return };
            if let Some((text, forward)) = again {
                // The active match is told as the step lands, unless the shell asked another search,
                // or none, meanwhile.
                later(
                    0,
                    Box::new(move || {
                        let host = with(|state| {
                            let page = state.pages.get(&id)?;
                            (page.find.request == request && page.find.text == text)
                                .then(|| page.browser.host())
                                .flatten()
                        })
                        .flatten();
                        if let Some(host) = host {
                            host.find(Some(&CefString::from(text.as_str())), forward.into(), 0, 1)
                        }
                    }),
                );
                return;
            }
            emit(
                "Found",
                id,
                json!({
                    "request": request,
                    "found": matches > 0,
                    "matches": matches,
                    "active": active,
                }),
            );
        }
    }
}

/// Whether a request for `url` is of the page's own site, where it is or where it is going, rather than
/// of something it loads (`mainFrame` of `Certificate`).
fn main_frame_site(url: &str, shown: &str, navigating: Option<&str>) -> bool {
    same_site(url, shown) || navigating.is_some_and(|navigating| same_site(url, navigating))
}

/// Where a link opens that is not to open in its page (`Open` in `transport.ts`): a tab behind (⌘-click, a
/// middle click), a tab in front (⇧⌘-click) or a window (⇧-click). None for anything else.
fn elsewhere(disposition: WindowOpenDisposition) -> Option<&'static str> {
    use sys::cef_window_open_disposition_t as D;
    match sys::cef_window_open_disposition_t::from(disposition) {
        D::CEF_WOD_NEW_BACKGROUND_TAB => Some("BackgroundTab"),
        D::CEF_WOD_NEW_FOREGROUND_TAB => Some("ForegroundTab"),
        D::CEF_WOD_NEW_WINDOW => Some("NewWindow"),
        _ => None,
    }
}

/// What blocking asks of a request: whether it is blocked, and for the page it was blocked in, that it was
/// (`Blocked`). The page's address is its main frame's; a request no page makes (a Service Worker's, a
/// shared worker's) is the worker's origin's.
fn blocked(browser: Option<&mut Browser>, url: &str, initiator: &str, profile: &str) -> bool {
    let page = browser
        .as_ref()
        .and_then(|browser| browser.main_frame())
        .map(|frame| CefString::from(&frame.url()).to_string())
        .unwrap_or_else(|| initiator.to_owned());
    if !blocking::blocks(url, &page, profile) {
        return false;
    }
    if let Some(browser) = browser {
        let key = browser.identifier();
        let url = url.to_owned();
        on_main(Box::new(move || {
            if let Some(id) = with(|state| state.ids.get(&key).copied()).flatten() {
                emit("Blocked", id, json!({ "url": url }));
            }
        }));
    }
    true
}

/// Where a redirect to a blocked address goes instead: nowhere, as Chromium refuses to redirect a request
/// to a `data:` address (`ERR_UNSAFE_REDIRECT`), with no lookup of any name.
const BLOCKED_REDIRECT: &str = "data:,";

wrap_resource_request_handler! {
    struct BarkResources {
        profile: String,
        initiator: String,
    }

    impl ResourceRequestHandler {
        // On the network thread, before the request leaves: a request the rules block goes nowhere, and the
        // page's count of what it had blocked goes up (`Blocked`). A page's own document always loads.
        fn on_before_resource_load(
            &self,
            browser: Option<&mut Browser>,
            _frame: Option<&mut Frame>,
            request: Option<&mut Request>,
            _callback: Option<&mut Callback>,
        ) -> ReturnValue {
            let Some(request) = request else {
                return ReturnValue::CONTINUE;
            };
            if request.resource_type() == ResourceType::MAIN_FRAME {
                return ReturnValue::CONTINUE;
            }
            let url = CefString::from(&request.url()).to_string();
            if blocked(browser, &url, &self.initiator, &self.profile) {
                ReturnValue::CANCEL
            } else {
                ReturnValue::CONTINUE
            }
        }

        // A redirect from an address the rules let through to one they block goes nowhere either, as CEF
        // asks nothing else of the request at its next address.
        fn on_resource_redirect(
            &self,
            browser: Option<&mut Browser>,
            _frame: Option<&mut Frame>,
            request: Option<&mut Request>,
            _response: Option<&mut Response>,
            new_url: Option<&mut CefString>,
        ) {
            let (Some(request), Some(new_url)) = (request, new_url) else {
                return;
            };
            let url = new_url.to_string();
            // A main frame's redirect is the page's own navigation (`on_before_browse`, `is_redirect`).
            if request.resource_type() == ResourceType::MAIN_FRAME {
                return;
            }
            if blocked(browser, &url, &self.initiator, &self.profile) {
                *new_url = CefString::from(BLOCKED_REDIRECT);
            }
        }
    }
}

wrap_request_context_handler! {
    struct BarkContext {
        profile: String,
    }

    impl RequestContextHandler {
        fn on_request_context_initialized(&self, request_context: Option<&mut RequestContext>) {
            if let Some(context) = request_context {
                set_profile_prefs(context, "a profile");
            }
        }

        // Every request of the profile's, a page's or a worker's that has no page: nothing is asked of each
        // while blocking is off, nor of a download.
        fn resource_request_handler(
            &self,
            _browser: Option<&mut Browser>,
            _frame: Option<&mut Frame>,
            _request: Option<&mut Request>,
            _is_navigation: ::std::os::raw::c_int,
            is_download: ::std::os::raw::c_int,
            request_initiator: Option<&CefString>,
            _disable_default_handling: Option<&mut ::std::os::raw::c_int>,
        ) -> Option<ResourceRequestHandler> {
            (blocking::active() && is_download == 0).then(|| {
                BarkResources::new(
                    self.profile.clone(),
                    request_initiator.map(|each| each.to_string()).unwrap_or_default(),
                )
            })
        }
    }
}

wrap_request_handler! {
    struct BarkRequests;

    impl RequestHandler {
        fn on_open_urlfrom_tab(
            &self,
            browser: Option<&mut Browser>,
            _frame: Option<&mut Frame>,
            target_url: Option<&CefString>,
            target_disposition: WindowOpenDisposition,
            _user_gesture: ::std::os::raw::c_int,
        ) -> ::std::os::raw::c_int {
            // A plain link pressed with ⌘, ⇧⌘ or the middle button: the page stays where it is, and the
            // shell opens the link where it was asked to, as it does a popup.
            let (Some(id), Some(disposition)) = (shown_page(browser), elsewhere(target_disposition))
            else {
                return 0;
            };
            let url = target_url.map(text).unwrap_or_default();
            emit("Open", id, json!({ "url": url, "disposition": disposition }));
            1
        }

        fn on_render_process_terminated(
            &self,
            browser: Option<&mut Browser>,
            _status: TerminationStatus,
            _error_code: ::std::os::raw::c_int,
            _error_string: Option<&CefString>,
        ) {
            if let Some(id) = page_of(browser) {
                with(|state| state.pages.get_mut(&id).map(|page| page.unresponsive = None));
                emit("Crash", id, json!({}));
            }
        }

        // Chromium's hang monitor: the page has not answered input for a while. The shell asks whether
        // to wait or kill it ("Page Unresponsive"), and Chromium waits for the answer (`hang`). Chromium
        // says nothing while a debugger is attached to the page, which this process's own DevTools
        // session counts as without Bark's build of it (`docs/engines.md`).
        fn on_render_process_unresponsive(
            &self,
            browser: Option<&mut Browser>,
            callback: Option<&mut UnresponsiveProcessCallback>,
        ) -> ::std::os::raw::c_int {
            let (Some(id), Some(callback)) = (shown_page(browser), callback) else { return 0 };
            with(|state| state.pages.get_mut(&id).map(|page| page.unresponsive = Some(callback.clone())));
            emit("Unresponsive", id, json!({}));
            1
        }

        fn on_render_process_responsive(&self, browser: Option<&mut Browser>) {
            let Some(id) = page_of(browser) else { return };
            let waited = with(|state| state.pages.get_mut(&id)?.unresponsive.take()).flatten();
            if waited.is_some() {
                emit("Responsive", id, json!({}));
            }
        }

        fn on_before_browse(
            &self,
            browser: Option<&mut Browser>,
            frame: Option<&mut Frame>,
            request: Option<&mut Request>,
            user_gesture: ::std::os::raw::c_int,
            _is_redirect: ::std::os::raw::c_int,
        ) -> ::std::os::raw::c_int {
            let Some(request) = request else { return 0 };
            let url = CefString::from(&request.url()).to_string();
            let scheme = url.split(':').next().unwrap_or_default().to_lowercase();
            let main_frame = frame.as_ref().is_none_or(|frame| frame.is_main() == 1);
            // A window the page opened asks as the page does (`popups.rs`).
            let popup = browser.as_ref().is_some_and(|browser| popups::is_popup(browser.identifier()));
            let id = popups::asker_of(browser);
            if WEB_SCHEMES.contains(&scheme.as_str()) {
                // What it or a frame in it stores is the profile's to clear.
                if let Some(id) = id {
                    remember(id, &url);
                }
                // Where its main frame goes, which a certificate or a sign-in of that site is the page's.
                if main_frame && !popup && let Some(id) = id {
                    with(|state| {
                        state.pages.get_mut(&id).map(|page| page.navigating = Some(url.clone()))
                    });
                    // Its next document runs the blocking scripts only on a site its profile did not pause,
                    // a redirect's (`is_redirect`) as well as the first address's.
                    if blocking::active() && blocking_changes(id, &url) {
                        let kind = sys::cef_transition_type_t::from(request.transition_type()) as u32;
                        let moved = kind & sys::cef_transition_type_t::TT_FORWARD_BACK_FLAG as u32 != 0;
                        let method = CefString::from(&request.method()).to_string();
                        let first = with(|state| state.pages.get(&id).map(|page| page.commits == 0))
                            .flatten()
                            != Some(false);
                        if first || moved || !method.eq_ignore_ascii_case("GET") {
                            // A page's first document, which DevTools answers only once it has started
                            // (`install_blocking`), a step Back or Forward, or a form sent, is not held or
                            // made again: its scripts change as it goes, before its response comes, as a
                            // rule.
                            pause_blocking([(id, url.clone())]);
                            return 0;
                        }
                        // Otherwise it waits for its scripts to change, and goes there then, so no document of
                        // a paused site runs them, nor one of a site that is not paused runs without.
                        pause_blocking_then(id, url);
                        return 1;
                    }
                }
                return 0;
            }
            // A link another app opens never loads here, whether or not the person lets it open.
            let Some(id) = id else { return 1 };
            let source = frame
                .filter(|frame| frame.is_main() != 1)
                .map(|frame| CefString::from(&frame.url()).to_string())
                .or_else(|| with(|state| state.pages.get(&id).map(|page| page.url.clone())).flatten())
                .unwrap_or_default();
            later(0, Box::new(move || external(id, url, source, main_frame, user_gesture == 1)));
            1
        }

        fn auth_credentials(
            &self,
            browser: Option<&mut Browser>,
            origin_url: Option<&CefString>,
            is_proxy: ::std::os::raw::c_int,
            host: Option<&CefString>,
            port: ::std::os::raw::c_int,
            realm: Option<&CefString>,
            _scheme: Option<&CefString>,
            callback: Option<&mut AuthCallback>,
        ) -> ::std::os::raw::c_int {
            let (Some(browser), Some(callback)) = (browser, callback) else { return 0 };
            let host = host.map(text).unwrap_or_default();
            let proxy = is_proxy == 1;
            let secure = origin_url.map(text).is_none_or(|url| !url.starts_with("http:"));
            let host = if proxy || port != if secure { 443 } else { 80 } {
                format!("{host}:{port}")
            } else {
                host
            };
            let realm = realm.map(text).unwrap_or_default();
            let asked = SignInCrossing(browser.clone(), callback.clone());
            // Chromium asks on its network thread; the pages are the main thread's.
            on_main(Box::new(move || {
                let (mut browser, callback) = asked.into_inner();
                let Some(id) = popups::asker_of(Some(&mut browser)) else { return callback.cancel() };
                ask(
                    "SignIn",
                    id,
                    Question::SignIn(callback),
                    json!({ "host": host, "realm": realm, "proxy": proxy }),
                );
            }));
            1
        }

        fn on_certificate_error(
            &self,
            browser: Option<&mut Browser>,
            cert_error: Errorcode,
            request_url: Option<&CefString>,
            ssl_info: Option<&mut Sslinfo>,
            callback: Option<&mut Callback>,
        ) -> ::std::os::raw::c_int {
            let Some(callback) = callback else { return 0 };
            let Some(id) = popups::asker_of(browser) else {
                callback.cancel();
                return 1;
            };
            let code = sys::cef_errorcode_t::from(cert_error) as i32;
            let url = request_url.map(text).unwrap_or_default();
            // Chromium asks only of what a frame goes to: the page's own site, or a frame's in it,
            // which the shell refuses as it does WebKit's.
            let main_frame = with(|state| {
                state.pages.get(&id).is_some_and(|page| {
                    main_frame_site(&url, &page.url, page.navigating.as_deref())
                })
            })
            .unwrap_or(false);
            ask(
                "Certificate",
                id,
                Question::Trust(callback.clone()),
                json!({
                    "url": url,
                    "error": certificate_error(code),
                    "fingerprint": ssl_info.map(|info| fingerprint(info)).unwrap_or_default(),
                    "mainFrame": main_frame,
                }),
            );
            1
        }
    }
}

wrap_permission_handler! {
    struct BarkPermissions;

    impl PermissionHandler {
        fn on_request_media_access_permission(
            &self,
            browser: Option<&mut Browser>,
            frame: Option<&mut Frame>,
            requesting_origin: Option<&CefString>,
            requested_permissions: u32,
            callback: Option<&mut MediaAccessCallback>,
        ) -> ::std::os::raw::c_int {
            let Some(callback) = callback else { return 0 };
            // Not a page of the shell's: refused here, rather than in Chrome's own prompt.
            let Some(id) = popups::asker_of(browser) else {
                callback.cancel();
                return 1;
            };
            use sys::cef_media_access_permission_types_t as M;
            let audio = M::CEF_MEDIA_PERMISSION_DEVICE_AUDIO_CAPTURE as u32;
            let video = M::CEF_MEDIA_PERMISSION_DEVICE_VIDEO_CAPTURE as u32;
            // The screen, or what it plays, is never given.
            let asked = permissions_of(&[
                (requested_permissions & video != 0, "Camera"),
                (requested_permissions & audio != 0, "Microphone"),
            ]);
            let Some(permissions) = asked.filter(|_| requested_permissions & !(audio | video) == 0)
            else {
                callback.cancel();
                return 1;
            };
            let source = requesting_origin.map(text).and_then(|url| origin_of(&url)).unwrap_or_default();
            ask(
                "Permission",
                id,
                Question::Media(callback.clone(), requested_permissions),
                json!({
                    "permissions": permissions,
                    "source": source,
                    "mainFrame": frame.is_none_or(|frame| frame.is_main() == 1),
                }),
            );
            1
        }

        fn on_show_permission_prompt(
            &self,
            browser: Option<&mut Browser>,
            prompt_id: u64,
            requesting_origin: Option<&CefString>,
            requested_permissions: u32,
            callback: Option<&mut PermissionPromptCallback>,
        ) -> ::std::os::raw::c_int {
            let Some(callback) = callback else { return 0 };
            let Some(id) = popups::asker_of(browser) else {
                callback.cont(PermissionRequestResult::DENY);
                return 1;
            };
            use sys::cef_permission_request_types_t as P;
            let camera = P::CEF_PERMISSION_TYPE_CAMERA_STREAM as u32;
            let microphone = P::CEF_PERMISSION_TYPE_MIC_STREAM as u32;
            let location = P::CEF_PERMISSION_TYPE_GEOLOCATION as u32;
            // Anything else a site asks of Chromium (notifications, the clipboard, MIDI) is refused.
            let asked = permissions_of(&[
                (requested_permissions & camera != 0, "Camera"),
                (requested_permissions & microphone != 0, "Microphone"),
                (requested_permissions & location != 0, "Location"),
            ]);
            let Some(permissions) =
                asked.filter(|_| requested_permissions & !(camera | microphone | location) == 0)
            else {
                callback.cont(PermissionRequestResult::DENY);
                return 1;
            };
            let source = requesting_origin.map(text).and_then(|url| origin_of(&url)).unwrap_or_default();
            ask(
                "Permission",
                id,
                Question::Prompt(callback.clone(), prompt_id),
                json!({
                    "permissions": permissions,
                    "mainFrame": own_origin(id, &source),
                    "source": source,
                }),
            );
            1
        }

        fn on_dismiss_permission_prompt(
            &self,
            _browser: Option<&mut Browser>,
            prompt_id: u64,
            _result: PermissionRequestResult,
        ) {
            // The prompt went without the shell's answer (the page left, or closed): the question goes
            // with it, and an answer that comes after settles nothing.
            let gone = with(|state| {
                let serial = state.questions.iter().find_map(|(serial, (_, question))| {
                    matches!(question, Question::Prompt(_, id) if *id == prompt_id).then_some(*serial)
                })?;
                state.questions.remove(&serial)
            })
            .flatten();
            drop(gone);
        }
    }
}

wrap_download_handler! {
    struct BarkDownloads;

    impl DownloadHandler {
        fn can_download(
            &self,
            _browser: Option<&mut Browser>,
            _url: Option<&CefString>,
            _request_method: Option<&CefString>,
        ) -> ::std::os::raw::c_int {
            1
        }

        fn on_before_download(
            &self,
            browser: Option<&mut Browser>,
            download_item: Option<&mut DownloadItem>,
            suggested_name: Option<&CefString>,
            callback: Option<&mut BeforeDownloadCallback>,
        ) -> ::std::os::raw::c_int {
            // Never `0`, which has Chrome save the download where it would, unasked: one that cannot
            // be placed is cancelled, by letting `callback` go unanswered.
            let (Some(item), Some(callback)) = (download_item, callback) else { return 1 };
            let key = item.id();
            let browser = browser.map(|browser| browser.identifier());
            let url = CefString::from(&item.url()).to_string();
            let original = CefString::from(&item.original_url()).to_string();
            let placed = with(|state| {
                let page = browser.and_then(|browser| state.ids.get(&browser).copied().or_else(|| popups::opener_of(browser)));
                let profile = page.and_then(|page| state.pages.get(&page)).map(|page| page.profile.clone());
                let (Some(page), Some(profile), false) = (page, profile, state.ended.contains(&key))
                else {
                    // No page of the shell's: it ends here, unheard of.
                    let item = state.downloads.remove(&key).and_then(|download| download.flow.item);
                    state.ended.insert(key);
                    return Err(item);
                };
                let started = state.starting.iter().position(|(at, from)| {
                    Some(*at) == browser && (*from == original || *from == url)
                });
                let shell = started.map(|at| state.starting.remove(at)).is_some();
                let download = state.downloads.entry(key).or_default();
                download.announced = true;
                download.profile = profile.clone();
                download.browser = browser;
                let steps = download.flow.before(callback.clone());
                Ok((page, profile, shell, steps))
            })
            .unwrap_or(Err(None));
            let (page, profile, shell, steps) = match placed {
                Ok(placed) => placed,
                Err(item) => {
                    if let Some(item) = item {
                        item.cancel();
                    }
                    // A browser kept for this download alone has nothing left to keep it.
                    if let Some(browser) = browser {
                        unpark(browser, false);
                    }
                    return 1;
                }
            };
            let mut fields = json!({
                "profile": profile,
                "url": url,
                "name": suggested_name.map(text).unwrap_or_default(),
            });
            if !shell {
                fields["page"] = page.into();
            }
            if item.total_bytes() > 0 {
                fields["total"] = item.total_bytes().into();
            }
            emit("Download", i64::from(key), fields);
            run_steps(steps);
            beat();
            1
        }

        fn on_download_updated(
            &self,
            browser: Option<&mut Browser>,
            download_item: Option<&mut DownloadItem>,
            callback: Option<&mut DownloadItemCallback>,
        ) {
            let Some(item) = download_item else { return };
            let key = item.id();
            let from = browser.map(|browser| browser.identifier());
            let callback = callback.map(|callback| callback.clone());
            let ended = if item.is_complete() == 1 {
                Some("Completed")
            } else if item.is_canceled() == 1 {
                Some("Cancelled")
            } else if item.is_interrupted() == 1 {
                Some("Interrupted")
            } else {
                None
            };
            let found = with(|state| {
                if state.ended.contains(&key) {
                    // Over for the shell and still going in Chromium: it is cancelled now.
                    return Err(callback.clone().filter(|_| ended.is_none()));
                }
                // The first word of it may come before `on_before_download`.
                let download = state.downloads.entry(key).or_default();
                download.browser = download.browser.or(from);
                let steps = callback
                    .clone()
                    .map(|callback| download.flow.item(callback))
                    .unwrap_or_default();
                let (announced, cancelled) = (download.announced, download.flow.cancelled);
                let browser = download.browser;
                if ended.is_some() {
                    state.downloads.remove(&key);
                    state.ended.insert(key);
                }
                Ok((steps, announced, cancelled, browser))
            });
            let (steps, announced, cancelled, browser) = match found {
                Some(Ok(found)) => found,
                Some(Err(Some(going))) => return going.cancel(),
                _ => return,
            };
            run_steps(steps);
            beat();
            // The browser it came from, which the shell let go, may close now it has ended.
            if let (Some(browser), Some(_)) = (browser, ended) {
                unpark(browser, false);
            }
            if !announced {
                return;
            }
            let id = i64::from(key);
            if let Some(state) = ended {
                return emit("DownloadDone", id, json!({ "state": state }));
            }
            if !cancelled {
                emit(
                    "DownloadProgress",
                    id,
                    json!({ "received": item.received_bytes(), "total": item.total_bytes().max(0) }),
                );
            }
        }
    }
}

wrap_dev_tools_message_observer! {
    struct BarkDevTools;

    impl DevToolsMessageObserver {
        // A driven page's events go to the shell as they are, with their session, which the parsed
        // event below leaves out; then on as before, as does every other message.
        fn on_dev_tools_message(
            &self,
            browser: Option<&mut Browser>,
            message: Option<&[u8]>,
        ) -> ::std::os::raw::c_int {
            let Some(key) = browser.as_ref().map(|browser| browser.identifier()) else { return 0 };
            let Some(id) = page_of(browser).filter(|id| driven(*id)) else { return 0 };
            match message.and_then(protocol_message) {
                // In order with the answers, which are given outside CEF's call too.
                Some(Said::Event(event)) => later(0, Box::new(move || emit("Protocol", id, event))),
                // CEF hears no answer from a session but the page's own.
                Some(Said::Answer(message, answer)) => settle(key, message, answer),
                None => {}
            }
            0
        }

        fn on_dev_tools_method_result(
            &self,
            browser: Option<&mut Browser>,
            message_id: ::std::os::raw::c_int,
            success: ::std::os::raw::c_int,
            result: Option<&[u8]>,
        ) {
            let Some(key) = browser.map(|browser| browser.identifier()) else { return };
            let value = result
                .and_then(|bytes| serde_json::from_slice::<Value>(bytes).ok())
                .unwrap_or(Value::Null);
            let answer = if success == 1 {
                Ok(value)
            } else {
                Err(failure(&value))
            };
            settle(key, message_id, answer);
        }

        fn on_dev_tools_event(
            &self,
            browser: Option<&mut Browser>,
            method: Option<&CefString>,
            params: Option<&[u8]>,
        ) {
            let Some(method) = method.map(text) else { return };
            if !method.starts_with("Runtime.executionContext") && method != "Runtime.bindingCalled" {
                return;
            }
            let Some(id) = page_of(browser) else { return };
            let Some(params) = params.and_then(|bytes| serde_json::from_slice::<Value>(bytes).ok())
            else {
                return;
            };
            if method != "Runtime.bindingCalled" {
                return isolated_contexts(id, &method, &params);
            }
            let name = params.get("name").and_then(Value::as_str);
            let said = params.get("payload").and_then(Value::as_str).unwrap_or_default().to_owned();
            if name == Some(MEDIA_BINDING) {
                later(0, Box::new(move || media_said(id, &said)));
            } else if name == Some(ISOLATED_BINDING)
                // Only the world the binding was given to: Chromium names contexts by world, not by caller.
                && in_isolated_world(id, params["executionContextId"].as_i64())
            {
                later(0, Box::new(move || isolated_said(id, &said)));
            }
        }

        fn on_dev_tools_agent_detached(&self, browser: Option<&mut Browser>) {
            let Some(key) = browser.map(|browser| browser.identifier()) else { return };
            // Taken now, so an agent that replaces this one keeps the answers it is owed; failed after.
            let owed = take_answers(key);
            if owed.is_empty() {
                return;
            }
            later(0, Box::new(move || {
                for (id, then) in owed {
                    then(id, Err("The page's DevTools agent went".into()));
                }
            }));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{
        DISABLED_FEATURES, Flow, ON_REQUEST, PROFILE_PREFS, SECURITY_COMPONENTS, SWITCHES, Step,
        Trail, certificate_error, host_of, level, main_frame_site, origin_of, same_site, sent_to,
        step,
    };
    use serde_json::json;

    #[test]
    fn safe_browsing_lists_are_not_held_back() {
        // In Chromium 158 `disable-background-networking` is what stops Safe Browsing's list updates.
        assert!(!SWITCHES.contains(&"disable-background-networking"));
        assert!(!DISABLED_FEATURES.iter().any(|f| f.contains("SafeBrowsing")));
    }

    #[test]
    fn googles_other_services_stay_off() {
        for switch in [
            "disable-sync",
            "disable-domain-reliability",
            "metrics-recording-only",
        ] {
            assert!(SWITCHES.contains(&switch), "{switch}");
        }
        for feature in [
            "OptimizationHints",
            "MediaRouter",
            "AutofillServerCommunication",
        ] {
            assert!(DISABLED_FEATURES.contains(&feature), "{feature}");
        }
        // Its periodic check would fetch every component Chromium registers.
        assert!(
            ON_REQUEST.contains("initial-delay=31536000") && ON_REQUEST.contains("disable-pings")
        );
        // Chromium 158 has no `Translate` feature, and ignores a feature it does not know: Translate is
        // off by Chrome's own setting, which the smoke run reads back from Chromium.
        assert!(PROFILE_PREFS.contains(&("translate.enabled", false)));
    }

    #[test]
    fn hidden_tabs_keep_five_frames() {
        assert!(DISABLED_FEATURES.contains(&"ScalableFrameEviction"));
    }

    #[test]
    fn a_feature_chromium_158_has_no_more_is_not_named() {
        // Gone from Chromium: its CT log list comes with PKI metadata, which Bark now keeps current.
        assert!(!DISABLED_FEATURES.contains(&"CertificateTransparencyComponentUpdater"));
        assert!(!DISABLED_FEATURES.contains(&"Translate"));
    }

    #[test]
    fn the_security_components_are_asked_for_by_their_ids() {
        let names: Vec<_> = SECURITY_COMPONENTS.iter().map(|(_, name)| *name).collect();
        assert_eq!(names, ["CRLSet", "PKI metadata", "File type policies"]);
        for (id, name) in SECURITY_COMPONENTS {
            // An extension id: 32 letters a to p.
            assert!(
                id.len() == 32 && id.bytes().all(|b| (b'a'..=b'p').contains(&b)),
                "{name}"
            );
        }
    }

    #[test]
    fn a_zoom_factor_is_chromiums_level() {
        assert_eq!(level(1.), 0.);
        assert!((level(1.2) - 1.).abs() < 1e-9);
        assert!((level(1. / 1.44) + 2.).abs() < 1e-9);
    }

    #[test]
    fn an_origin_leaves_out_the_schemes_own_port() {
        assert_eq!(
            origin_of("https://Example.com:443/a?b").as_deref(),
            Some("https://example.com")
        );
        assert_eq!(
            origin_of("http://me:pw@127.0.0.1:8766/auth").as_deref(),
            Some("http://127.0.0.1:8766")
        );
        assert_eq!(origin_of("about:blank"), None);
    }

    #[test]
    fn an_origin_knows_its_scheme_in_any_case() {
        assert_eq!(
            origin_of("HTTPS://Example.com:443/").as_deref(),
            Some("https://example.com")
        );
        assert_eq!(
            origin_of("HTTP://example.com:8080").as_deref(),
            Some("http://example.com:8080")
        );
        assert_eq!(
            origin_of("https://[::1]:443/").as_deref(),
            Some("https://[::1]")
        );
        assert_eq!(origin_of("https://example.com:x/"), None);
    }

    #[test]
    fn a_certificate_is_the_pages_own_where_it_is_or_goes() {
        // Where the page is.
        assert!(main_frame_site(
            "https://a.test/x",
            "https://a.test:443/",
            None
        ));
        // Where it goes, before it gets there.
        assert!(main_frame_site(
            "https://b.test:8443/",
            "https://a.test/",
            Some("https://b.test:8443/start")
        ));
        // A frame of another site, or another port.
        assert!(!main_frame_site(
            "https://frame.test/",
            "https://a.test/",
            Some("https://a.test/next")
        ));
        assert!(!main_frame_site(
            "https://a.test:8443/",
            "https://a.test/",
            None
        ));
        assert!(!main_frame_site("https://a.test/", "", None));
        assert!(same_site("http://A.test/", "http://a.test:80/x"));
    }

    #[test]
    fn a_cookie_is_cleared_with_the_hosts_it_is_sent_to() {
        let host = host_of("https://www.Example.com:8443").unwrap();
        assert_eq!(host, "www.example.com");
        assert!(sent_to("www.example.com", &host));
        assert!(sent_to(".example.com", &host));
        assert!(sent_to(".www.example.com", &host));
        assert!(sent_to(".EXAMPLE.com", &host));
        assert!(!sent_to("example.com", &host));
        assert!(!sent_to(".ample.com", &host));
        assert!(!sent_to(".other.com", &host));
        assert!(!sent_to("api.www.example.com", &host));
    }

    #[test]
    fn a_certificate_error_has_chromiums_name() {
        assert_eq!(certificate_error(-202), "net::ERR_CERT_AUTHORITY_INVALID");
        assert_eq!(certificate_error(-999), "net::ERR_CERT_INVALID");
    }

    fn at(index: i32, urls: &[&str]) -> Trail {
        Trail {
            index,
            total: urls.len() as i32,
            urls: urls.iter().map(|url| (*url).to_owned()).collect(),
        }
    }

    #[test]
    fn a_step_says_how_the_page_moved_along_its_history() {
        assert_eq!(
            step(&Trail::default(), &at(0, &["a"]), false),
            json!({ "entry": "Push" })
        );
        assert_eq!(
            step(&at(0, &["a"]), &at(1, &["a", "b"]), false),
            json!({ "entry": "Push" })
        );
        // A new page after going Back drops what was ahead.
        assert_eq!(
            step(&at(0, &["a", "b", "c"]), &at(1, &["a", "d"]), false),
            json!({ "entry": "Push" })
        );
        assert_eq!(
            step(&at(1, &["a", "b"]), &at(1, &["a", "c"]), false),
            json!({ "entry": "Replace" })
        );
        assert_eq!(
            step(&at(2, &["a", "b", "c"]), &at(0, &["a", "b", "c"]), true),
            json!({ "entry": "Move", "by": -2 })
        );
        assert_eq!(
            step(&at(0, &["a", "b", "c"]), &at(1, &["a", "b", "c"]), true),
            json!({ "entry": "Move", "by": 1 })
        );
    }

    #[test]
    fn forward_onto_an_entry_in_the_document_is_a_move() {
        // Back from `#b` to `#a` and Forward again: in the document, so Chromium says no Back or
        // Forward of it, but the entry was there.
        assert_eq!(
            step(&at(0, &["/#a", "/#b"]), &at(1, &["/#a", "/#b"]), false),
            json!({ "entry": "Move", "by": 1 })
        );
        // A new entry in its place, at another address, is a new one.
        assert_eq!(
            step(&at(0, &["/#a", "/#b"]), &at(1, &["/#a", "/#c"]), false),
            json!({ "entry": "Push" })
        );
    }

    #[test]
    fn a_download_cancelled_before_it_has_a_place_lets_its_callback_go() {
        let mut flow = Flow::<&str, &str>::default();
        assert_eq!(flow.before("before"), vec![]);
        assert_eq!(flow.cancel(), vec![Step::Let("before")]);
        // Nothing more is done of a cancelled download, and it is cancelled once.
        assert_eq!(flow.to("/tmp/a".into()), vec![]);
        assert_eq!(flow.cancel(), vec![]);
        assert_eq!(flow.item("item"), vec![Step::Cancel("item")]);
        assert_eq!(flow.pause(true), vec![]);
    }

    #[test]
    fn a_download_heard_of_first_by_its_progress_is_placed_when_asked() {
        let mut flow = Flow::<&str, &str>::default();
        assert_eq!(flow.item("item"), vec![]);
        assert_eq!(flow.item("item"), vec![]);
        assert_eq!(flow.before("before"), vec![]);
        assert_eq!(
            flow.to("/tmp/a".into()),
            vec![Step::Place("before", "/tmp/a".into())]
        );
        assert_eq!(flow.to("/tmp/b".into()), vec![]);
        assert_eq!(flow.cancel(), vec![Step::Cancel("item")]);
    }

    #[test]
    fn a_pause_asked_before_chromium_can_pause_is_kept_for_it() {
        let mut flow = Flow::<&str, &str>::default();
        assert_eq!(flow.before("before"), vec![]);
        assert_eq!(
            flow.to("/tmp/a".into()),
            vec![Step::Place("before", "/tmp/a".into())]
        );
        assert_eq!(flow.pause(true), vec![]);
        assert_eq!(flow.item("item"), vec![Step::Pause("item")]);
        assert_eq!(flow.pause(false), vec![Step::Resume("item")]);
    }

    #[test]
    fn a_download_cancelled_once_placed_is_cancelled_when_chromium_gives_its_item() {
        let mut flow = Flow::<&str, &str>::default();
        assert_eq!(flow.before("before"), vec![]);
        assert_eq!(
            flow.to("/tmp/a".into()),
            vec![Step::Place("before", "/tmp/a".into())]
        );
        assert!(flow.placed);
        // Nothing cancels it yet: it is kept, flagged, for the first word Chromium says of it.
        assert_eq!(flow.cancel(), vec![]);
        assert!(flow.cancelled && flow.item.is_none());
        assert_eq!(flow.item("item"), vec![Step::Cancel("item")]);
    }

    #[test]
    fn a_download_cancelled_with_its_item_is_cancelled_through_it() {
        let mut flow = Flow::<&str, &str>::default();
        assert_eq!(flow.item("item"), vec![]);
        assert_eq!(flow.before("before"), vec![]);
        assert_eq!(
            flow.cancel(),
            vec![Step::Let("before"), Step::Cancel("item")]
        );
        assert_eq!(flow.before("late"), vec![Step::Let("late")]);
    }
}

#[cfg(test)]
mod agent_tests {
    use super::{Said, protocol_message};
    use serde_json::{Value, json};

    fn said(message: Value) -> Option<Said> {
        protocol_message(message.to_string().as_bytes())
    }

    #[test]
    fn a_driven_pages_event_keeps_its_session() {
        let attached = json!({
            "method": "Target.attachedToTarget",
            "params": { "sessionId": "S", "targetInfo": { "targetId": "F", "type": "iframe" } },
        });
        assert_eq!(
            said(attached.clone()),
            Some(Said::Event(json!({
                "method": "Target.attachedToTarget",
                "params": attached["params"],
            })))
        );
        let opening = json!({
            "method": "Page.javascriptDialogOpening",
            "params": { "type": "alert" },
            "sessionId": "S",
        });
        assert_eq!(said(opening.clone()), Some(Said::Event(opening)));
        assert_eq!(
            said(json!({ "method": "Page.javascriptDialogClosed" })),
            Some(Said::Event(
                json!({ "method": "Page.javascriptDialogClosed", "params": {} })
            ))
        );
    }

    #[test]
    fn an_answer_in_a_session_is_taken_whole() {
        assert_eq!(
            said(json!({ "id": 3, "sessionId": "S", "result": { "executionContextId": 4 } })),
            Some(Said::Answer(3, Ok(json!({ "executionContextId": 4 }))))
        );
        let failed = json!({ "id": 4, "sessionId": "S", "error": { "message": "No frame" } });
        assert_eq!(said(failed), Some(Said::Answer(4, Err("No frame".into()))));
        // The page's own answers are CEF's to parse.
        assert_eq!(said(json!({ "id": 3, "result": {} })), None);
    }

    #[test]
    fn chatter_is_no_event() {
        assert_eq!(
            said(json!({ "method": "Runtime.consoleAPICalled", "params": {} })),
            None
        );
        assert_eq!(protocol_message(b"not json"), None);
    }
}

#[cfg(test)]
mod blocking_wiring {
    use super::*;

    // A profile's request context asks its handler of every request, a worker's with no page among them:
    // the handler gives each the blocking one while blocking is on, and none for a download or while off.
    // (`context` gives every profile's request context this handler; the smoke run's Service Worker check
    // shows it on a real one.)
    #[test]
    fn a_profile_context_asks_blocking_of_every_request() {
        let _rules = blocking::TEST_RULES.lock().unwrap_or_else(|held| held.into_inner());
        // No initiator: making a CEF string needs CEF's library, which a test has none of.
        let handler = BarkContext::new("default".into());
        let ask = |download: i32| {
            handler
                .resource_request_handler(None, None, None, 0, download, None, None)
                .is_some()
        };
        blocking::set(&serde_json::json!({ "blocked": ["tracker.test"] }));
        assert!(ask(0));
        assert!(!ask(1));
        blocking::set(&serde_json::json!({ "blocked": [] }));
        assert!(!ask(0));
    }
}
