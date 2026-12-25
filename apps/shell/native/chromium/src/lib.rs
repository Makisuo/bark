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
pub use macos::{DirectCommand, hold_back, install, parse_direct, preflight, release_after, run_direct};
#[cfg(target_os = "macos")]
use macos::*;
#[cfg(not(target_os = "macos"))]
pub mod desktop;
#[cfg(not(target_os = "macos"))]
use desktop::*;

mod blocking;
mod command;
mod extensions;
mod popups;
mod sound;
mod tabs;

use cef::*;
use command::{Command, Envelope};
use serde_json::{Value, json};
use std::ffi::{CStr, CString, c_char};
use std::{
    cell::{Cell, RefCell},
    collections::{BTreeSet, HashMap, HashSet, VecDeque},
    ffi::c_void,
    path::PathBuf,
    rc::Rc,
    sync::atomic::{AtomicBool, AtomicU64, Ordering},
    time::{Duration, Instant},
};

/// Whether this is the smoke run (`BARK_TRIAL_SMOKE=1`, which only its launcher sets): the one switch for
/// what the smoke run's checks need of the host, as `smokeRun` is in `Headless.swift`.
fn smoke_run() -> bool {
    static SMOKE: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *SMOKE.get_or_init(|| std::env::var("BARK_TRIAL_SMOKE").as_deref() == Ok("1"))
}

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

/// Which of the pumps CEF asked for are still to run. An ask for later replaces the one before, as
/// `cefclient`'s timer does, but never an ask for now: CEF asks for that once and not again until its work
/// is done, so dropped, all of its main thread's work waited out the later one.
struct Asks {
    /// Whether an ask for now is on its way.
    now: AtomicBool,
    /// The latest ask for later, by its ticket.
    later: AtomicU64,
}

/// An ask for now, where a ticket is expected: tickets start at 1.
const NOW: u64 = 0;

impl Asks {
    const fn new() -> Self {
        Self {
            now: AtomicBool::new(false),
            later: AtomicU64::new(NOW),
        }
    }

    /// What to dispatch for an ask after `delay_ms`, or none when one for now is on its way already.
    fn ask(&self, delay_ms: i64) -> Option<u64> {
        let ticket = self.later.fetch_add(1, Ordering::AcqRel).wrapping_add(1);
        if delay_ms > 0 {
            return Some(ticket);
        }
        (!self.now.swap(true, Ordering::AcqRel)).then_some(NOW)
    }

    /// Whether what was dispatched is still wanted, as it comes due. Asks from here on are new ones.
    fn due(&self, ticket: u64) -> bool {
        if ticket == NOW {
            return self.now.swap(false, Ordering::AcqRel);
        }
        ticket == self.later.load(Ordering::Acquire)
    }
}

static ASKS: Asks = Asks::new();

/// Whether CEF asked for its work since the last beat (`heartbeat`).
static ASKED: AtomicBool = AtomicBool::new(false);

/// Does CEF's work after `delay_ms`, from any thread (`Asks`).
fn schedule_pump(delay_ms: i64) {
    extern "C" fn due(context: *mut c_void) {
        if ASKS.due(context as u64) {
            pump();
            quicken();
        }
    }
    // CEF asks for the mark `pump` is putting in its queue, and gets its turn right after.
    if MARKING.with(Cell::get) {
        return;
    }
    let delay = delay_ms.clamp(0, PUMP_MS);
    ASKED.store(true, Ordering::Release);
    if let Some(ticket) = ASKS.ask(delay) {
        dispatch(delay, ticket as usize as *mut c_void, due);
    }
    WORK.ask(delay);
}

#[cfg(test)]
mod ask_tests {
    use super::*;

    #[test]
    fn an_ask_for_later_leaves_the_one_for_now() {
        let asks = Asks::new();
        let now = asks.ask(0).unwrap();
        let later = asks.ask(PUMP_MS).unwrap();
        assert!(asks.due(now), "the work asked for now waits for the later one");
        assert!(asks.due(later));
    }

    #[test]
    fn the_latest_ask_for_later_is_the_one_that_runs() {
        let asks = Asks::new();
        let first = asks.ask(PUMP_MS).unwrap();
        let second = asks.ask(5).unwrap();
        assert!(!asks.due(first));
        assert!(asks.due(second));
        // One for now takes the place of one for later.
        let later = asks.ask(PUMP_MS).unwrap();
        let now = asks.ask(0).unwrap();
        assert!(!asks.due(later));
        assert!(asks.due(now));
    }

    #[test]
    fn asks_for_now_run_once_until_the_work_is_begun() {
        let asks = Asks::new();
        let now = asks.ask(0).unwrap();
        assert_eq!(asks.ask(0), None);
        assert!(asks.due(now));
        // Asked while the work is done: it is done again.
        assert!(asks.ask(0).is_some());
    }

    // CEF's threads each post work and ask for it, while turns come due on the main thread.
    #[test]
    fn asks_from_several_threads_lose_no_work_and_bring_no_turn_twice() {
        const THREADS: usize = 4;
        const EACH: usize = 20_000;
        let asks = Asks::new();
        let posted = AtomicU64::new(0);
        let (dispatch, main_queue) = std::sync::mpsc::channel();
        let mut done = 0;
        std::thread::scope(|scope| {
            for _ in 0..THREADS {
                let (asks, posted, dispatch) = (&asks, &posted, dispatch.clone());
                scope.spawn(move || {
                    for turn in 0..EACH {
                        posted.fetch_add(1, Ordering::AcqRel);
                        // Some ask for later as well, which takes no turn from the rest.
                        if turn % 7 == 0 {
                            asks.ask(PUMP_MS);
                        }
                        if let Some(ticket) = asks.ask(0) {
                            dispatch.send(ticket).unwrap();
                        }
                    }
                });
            }
            drop(dispatch);
            for ticket in main_queue {
                assert!(asks.due(ticket), "a turn was asked for twice");
                done += posted.swap(0, Ordering::AcqRel);
            }
        });
        assert_eq!(done as usize, THREADS * EACH, "work was left with no turn to come");
        assert!(!asks.due(NOW));
    }
}

/// When CEF last asked for its work to be done, for a wait on the main thread that does it itself
/// (`shutdown`), where the main queue `schedule_pump` dispatches to does not turn: CEF asks from whichever
/// of its threads finished something (a browser closed, cookies written), and the wait wakes for it.
struct WorkAsked {
    due: std::sync::Mutex<Option<Instant>>,
    asked: std::sync::Condvar,
}

static WORK: WorkAsked = WorkAsked {
    due: std::sync::Mutex::new(None),
    asked: std::sync::Condvar::new(),
};

impl WorkAsked {
    fn ask(&self, delay_ms: i64) {
        let due = Instant::now() + Duration::from_millis(delay_ms.max(0).unsigned_abs());
        if let Ok(mut held) = self.due.lock() {
            *held = Some(held.map_or(due, |earlier| earlier.min(due)));
            self.asked.notify_all();
        }
    }

    /// Waits until CEF's work is due, or `idle` passes with none asked for, or `until`: whichever is first.
    fn wait(&self, idle: Duration, until: Instant) {
        let Ok(mut held) = self.due.lock() else {
            return;
        };
        let give_up = (Instant::now() + idle).min(until);
        loop {
            let now = Instant::now();
            if held.is_some_and(|due| due <= now) {
                *held = None;
                return;
            }
            let wake = held.map_or(give_up, |due| due.min(give_up));
            if now >= wake {
                return;
            }
            match self.asked.wait_timeout(held, wake - now) {
                Ok((next, _)) => held = next,
                Err(_) => return,
            }
        }
    }
}

#[cfg(test)]
mod work_tests {
    use super::*;

    fn asked() -> WorkAsked {
        WorkAsked {
            due: std::sync::Mutex::new(None),
            asked: std::sync::Condvar::new(),
        }
    }

    #[test]
    fn wakes_as_soon_as_cef_asks_from_another_thread() {
        let work = std::sync::Arc::new(asked());
        let asking = work.clone();
        let start = Instant::now();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(20));
            asking.ask(0);
        });
        work.wait(Duration::from_secs(5), start + Duration::from_secs(5));
        let waited = start.elapsed();
        assert!(waited >= Duration::from_millis(20) && waited < Duration::from_secs(2), "{waited:?}");
    }

    #[test]
    fn waits_for_work_asked_later_and_no_longer_than_it_may() {
        let work = asked();
        let start = Instant::now();
        work.ask(30);
        work.wait(Duration::from_secs(5), start + Duration::from_secs(5));
        assert!(start.elapsed() >= Duration::from_millis(30));
        // Nothing asked: the idle fallback, or the deadline, whichever is first.
        let start = Instant::now();
        work.wait(Duration::from_millis(15), start + Duration::from_secs(5));
        let idle = start.elapsed();
        assert!(idle >= Duration::from_millis(15) && idle < Duration::from_secs(2), "{idle:?}");
        let start = Instant::now();
        work.wait(Duration::from_secs(5), start + Duration::from_millis(10));
        assert!(start.elapsed() < Duration::from_secs(2));
    }
}

/// Does CEF's work on the main thread, while nothing else does it (`shutdown`), whenever CEF asks for it,
/// until `done` or `until`. CEF says when it wants its work done (`on_schedule_message_pump_work`), but
/// not that what the wait is for happened: that is looked at after each turn of its work. `idle` is the
/// longest a turn waits without being asked, as the pump's own beat does work CEF never asked for.
fn work_until(until: Instant, idle: Duration, done: impl Fn() -> bool) {
    while !done() && Instant::now() < until {
        shutdown_work();
        if done() {
            return;
        }
        WORK.wait(idle, until);
    }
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
    let marked = NEXT_AT_ONCE && CUT_SHORT.with(Cell::get);
    if marked && MARK.with(|mark| mark.borrow_mut().put()) {
        put_mark();
    }
    let cut_short = turn(do_message_loop_work);
    CUT_SHORT.with(|cut| cut.set(cut_short));
    if cut_short {
        if NEXT_AT_ONCE && !(marked && MARK.with(|mark| mark.borrow().came_back)) {
            schedule_pump(0);
        } else {
            ASKED.store(true, Ordering::Release);
        }
    }
    #[cfg(target_os = "linux")]
    desktop::drain_events();
    PUMPING.with(|pumping| pumping.set(false));
    if AGAIN.with(|again| again.replace(false)) {
        schedule_pump(0);
    }
}

/// Does one turn of CEF's `work`, and says whether it ran out of time: CEF then stopped with work left, asks
/// for none of it, and says nothing of what is posted to it until it is done.
fn turn(work: impl FnOnce()) -> bool {
    let start = Instant::now();
    work();
    start.elapsed() >= SLICE
}

/// A task of our own in CEF's queue, which tells whether the queue ran empty in a turn. CEF works its whole
/// `SLICE` through while a timer is due within it, only waiting, and does not say so: with a timer every few
/// milliseconds, turns asked for at once would hold the main thread for good, for nothing. The mark goes to
/// the back of the queue each time it runs, so once it runs twice with nothing in between, no work was left.
/// Work another thread posts from then on, CEF asks for itself.
#[derive(Default)]
struct Mark {
    queued: bool,
    ran: Option<Instant>,
    came_back: bool,
}

/// How soon after itself the mark runs in an empty queue.
const AT_ONCE: Duration = Duration::from_micros(50);

impl Mark {
    /// Begins a turn. Whether the mark is to be put in the queue: one the last turn never got to is there.
    fn put(&mut self) -> bool {
        self.came_back = false;
        self.ran = None;
        !std::mem::replace(&mut self.queued, true)
    }

    /// The mark's turn came. Whether it goes to the back of the queue again.
    fn run(&mut self, now: Instant) -> bool {
        self.came_back = self.ran.is_some_and(|ran| now.duration_since(ran) < AT_ONCE);
        self.queued = !self.came_back;
        self.ran = Some(now);
        self.queued
    }
}

thread_local! {
    static MARK: RefCell<Mark> = const { RefCell::new(Mark { queued: false, ran: None, came_back: false }) };
    /// A mark is being put in CEF's queue (`put_mark`).
    static MARKING: Cell<bool> = const { Cell::new(false) };
    /// Whether the last turn ran out of time.
    static CUT_SHORT: Cell<bool> = const { Cell::new(false) };
}

wrap_task! {
    struct MarkTask;

    impl Task {
        fn execute(&self) {
            if MARK.with(|mark| mark.borrow_mut().run(Instant::now())) {
                put_mark();
            }
        }
    }
}

/// Puts the mark at the back of CEF's queue, in a turn of its work or right before one.
fn put_mark() {
    MARKING.with(|marking| marking.set(true));
    post_task(ThreadId::UI, Some(&mut MarkTask::new()));
    MARKING.with(|marking| marking.set(false));
}

#[cfg(test)]
mod mark_tests {
    use super::*;

    #[test]
    fn a_mark_that_comes_straight_back_says_the_queue_is_empty() {
        let mut mark = Mark::default();
        let start = Instant::now();
        assert!(mark.put());
        assert!(mark.run(start), "it goes round once to see what is behind it");
        assert!(!mark.came_back);
        assert!(!mark.run(start + AT_ONCE / 2));
        assert!(mark.came_back);
        // The next turn puts it in again, and knows nothing yet.
        assert!(mark.put());
        assert!(!mark.came_back);
    }

    #[test]
    fn a_mark_behind_other_work_stays_in_the_queue() {
        let mut mark = Mark::default();
        let start = Instant::now();
        assert!(mark.put());
        assert!(mark.run(start));
        assert!(mark.run(start + SLICE / 2), "work ran in between");
        assert!(!mark.came_back);
        assert!(!mark.put(), "it is still there from the last turn");
    }
}

/// Whether the turn after one that ran out of time is asked for at once. Left to the next beat, a busy main
/// thread worked `SLICE` and then waited up to `PUMP_MS`. On the Mac the window's events and the main queue's
/// other work come between two turns. Elsewhere Rune's loop can take the next turn before the window's events
/// (X11 empties its queue of such work first, and Windows hands out a posted message before input), so turns
/// asked for at once could keep a person's input waiting: they stay at the beat's pace.
const NEXT_AT_ONCE: bool = cfg!(target_os = "macos");

#[cfg(test)]
mod turn_tests {
    use super::*;

    #[test]
    fn a_turn_says_whether_it_ran_out_of_time() {
        assert!(turn(|| std::thread::sleep(SLICE)));
        assert!(!turn(|| ()));
        #[cfg(target_os = "macos")]
        const {
            assert!(NEXT_AT_ONCE, "work left over waits for a beat")
        };
    }

    // CEF asked for its work inside the turn too (`AGAIN`), which `pump` asks for after the turn.
    #[test]
    fn a_turn_out_of_time_that_was_asked_for_again_brings_one_turn() {
        let asks = Asks::new();
        let out_of_time = turn(|| std::thread::sleep(SLICE));
        let turns: Vec<u64> = [out_of_time, true]
            .into_iter()
            .filter(|asked| *asked)
            .filter_map(|_| asks.ask(0))
            .collect();
        assert_eq!(turns, [NOW]);
        assert!(asks.due(NOW));
        assert!(!asks.due(NOW));
    }
}

/// The longest CEF waits for its work while it has any, as `cefclient`'s pump does.
const PUMP_MS: i64 = 1000 / 30;

/// The longest between two beats once CEF asks for nothing. Its pump says when work is posted to it, but
/// not of a timer it comes to in its own turn (`MessagePumpExternal::Run` in `browser_message_loop.cc`), so
/// the beat slows and never stops: such a timer is at most this late. Elsewhere than on the Mac the beat
/// also brings the window's own events, and keeps its pace.
const REST_MS: i64 = if cfg!(target_os = "macos") { 250 } else { PUMP_MS };

/// How long CEF works in one turn before it stops with work left (`MessagePumpExternal`'s time slice).
const SLICE: Duration = Duration::from_millis(10);

/// How long to the beat after next: the shortest while CEF has work, and twice the last while it has none.
fn next_beat(last: i64, worked: bool) -> i64 {
    if worked { PUMP_MS } else { (last * 2).clamp(PUMP_MS, REST_MS) }
}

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

/// Keeps the pump going while Chromium is busy, beside the work CEF schedules: every `PUMP_MS` while CEF
/// asks for work, and ever slower, to `REST_MS`, while it does not. Beating at full pace for as long as a
/// page was open woke the Mac 30 times a second for pages that did nothing.
fn heartbeat(ticket: u64) {
    if BEAT.with(Cell::get).is_none_or(|(current, _)| current != ticket) {
        return;
    }
    if SHUT.load(Ordering::Acquire) || !busy() {
        BEAT.with(|beat| beat.set(None));
        return;
    }
    pump();
    // The work itself may have started another beat (`quicken`).
    if let Some((current, last)) = BEAT.with(Cell::get)
        && current == ticket
    {
        beat_after(next_beat(last, ASKED.swap(false, Ordering::AcqRel)));
    }
}
thread_local! {
    /// The beat to come, by its ticket, and how long it waits; none while the heart is still.
    static BEAT: Cell<Option<(u64, i64)>> = const { Cell::new(None) };
    static BEATS: Cell<u64> = const { Cell::new(0) };
}

/// Beats after `wait`, in place of the beat to come.
fn beat_after(wait: i64) {
    let ticket = BEATS.with(|beats| {
        beats.set(beats.get() + 1);
        beats.get()
    });
    BEAT.with(|beat| beat.set(Some((ticket, wait))));
    later(wait, Box::new(move || heartbeat(ticket)));
}

/// Starts the heartbeat, when it is not going, or has slowed.
fn beat() {
    match BEAT.with(Cell::get) {
        None => beat_after(0),
        Some(_) => quicken(),
    }
}

/// Brings a heartbeat that has slowed back to its full pace: CEF has work again.
fn quicken() {
    if BEAT.with(Cell::get).is_some_and(|(_, wait)| wait > PUMP_MS) {
        beat_after(PUMP_MS);
    }
}

#[cfg(test)]
mod beat_tests {
    use super::*;

    #[test]
    fn slows_while_cef_asks_for_nothing_and_never_stops() {
        let mut wait = PUMP_MS;
        let mut waits = Vec::new();
        for _ in 0..6 {
            wait = next_beat(wait, false);
            waits.push(wait);
        }
        assert!(waits.is_sorted() && waits.iter().all(|wait| (PUMP_MS..=REST_MS).contains(wait)));
        assert_eq!(waits.last(), Some(&REST_MS));
        assert_eq!(next_beat(REST_MS, true), PUMP_MS);
        assert_eq!(next_beat(0, false), PUMP_MS);
    }
}

#[cfg(all(target_os = "macos", not(test)))]
unsafe extern "C" {
    fn bark_stdout_write_line(bytes: *const u8, len: usize);
}

fn emit(tag: &str, id: i64, mut fields: Value) {
    if let Value::Object(map) = &mut fields {
        map.insert("_tag".into(), tag.into());
        map.insert("id".into(), id.into());
        map.insert("engine".into(), "chromium".into());
    }
    say(&fields.to_string());
}

/// Writes a line to the shell, whole.
fn say(line: &str) {
    #[cfg(all(target_os = "macos", not(test)))]
    {
        // SAFETY: `line` lives for the duration of the synchronous write under Swift's stdout lock.
        unsafe { bark_stdout_write_line(line.as_ptr(), line.len()) };
    }
    #[cfg(not(all(target_os = "macos", not(test))))]
    {
        use std::io::Write;
        let mut out = std::io::stdout().lock();
        let _ = writeln!(out, "{line}");
        let _ = out.flush();
    }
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

/// The container the native host lent a page (Swift's `passRetained`, a reference of its own), which Rust
/// holds until Chromium is done with it and then gives back, exactly once: only `into_raw` lets go of it,
/// which `release` and a popup's `give_back` call, and it is neither `Clone` nor `Copy`, so nothing can give
/// it back twice (Swift's `takeRetainedValue` would then free a view still in use). What only reaches into
/// it (placing a browser there, taking Chromium's view out) takes its `View`. One dropped without being
/// given back stays retained, as it did before Chromium shut down.
pub(crate) struct Container(*mut c_void);

impl Container {
    /// Takes the container the host lent.
    ///
    /// # Safety
    /// `view` is a container the host lent with a reference of its own (`passRetained`), which no other
    /// `Container` holds: this one is the only one to give it back.
    pub(crate) unsafe fn lent(view: *mut c_void) -> Self {
        Container(view)
    }

    /// The container as a handle, which gives nothing back.
    pub(crate) fn view(&self) -> View {
        View(self.0)
    }

    /// Lets go of the container, for the host to take its reference back: the one place it is given back.
    pub(crate) fn into_raw(self) -> *mut c_void {
        self.0
    }
}

/// A page's container as a handle, while a `Container` holds it.
#[derive(Clone, Copy)]
pub(crate) struct View(*mut c_void);

impl View {
    pub(crate) fn child(self) -> WindowInfo {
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

    pub(crate) fn handle(self) -> sys::cef_window_handle_t {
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

    pub(crate) fn as_ptr(self) -> *mut c_void {
        self.0
    }
}

/// Closes the browser `key`, which is closing: Chromium is told, and its view goes unless the close
/// already took it (CEF may close the browser, and Swift get its container back, before `close_browser`
/// returns).
fn close(browser: &Browser, key: i32, view: Option<View>) {
    if let Some(host) = browser.host() {
        host.close_browser(1);
    }
    let open = with(|state| state.closing.contains_key(&key)).unwrap_or(false);
    if let Some(view) = view.filter(|_| open) {
        teardown(view);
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
    /// Where the active match is in the page's viewport, as (top, bottom) in pixels as Chromium last said,
    /// for a Chromium that leaves the page where it is, so the shell scrolls to the match
    /// (`tabs::brings_match_into_view`).
    rect: Option<(i32, i32)>,
}

struct Page {
    browser: Browser,
    /// Its container, until the page goes (`dispose`) and the container waits with its closing browser.
    container: Option<Container>,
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
    /// A one-shot, isolated session storage handoff, removed on the first commit.
    session_script: Option<String>,
    /// CEF needs a document before its DevTools agent can install a preload.
    preparing_session: Option<(String, Pending)>,
    /// Monotonic generation bumped when preparing or cancelling a one-shot session script so an
    /// in-flight installation callback that finishes after cancellation removes its script instead.
    session_script_gen: u64,
    /// Whether a `Page.enable` / `Page.addScriptToEvaluateOnNewDocument` call is in flight.
    session_script_installing: bool,
    /// Whether a `Page.removeScriptToEvaluateOnNewDocument` cancellation call is in flight.
    session_script_removing: bool,
    /// Cancellation requests waiting for an in-flight installation or removal to settle.
    session_script_cancels: Vec<Pending>,
    /// The sites its profile paused blocking on, as its blocking scripts were made to skip them.
    blocking_paused: Vec<String>,
    /// Whether it is changing that script now, and whether the script changed again meanwhile: one change
    /// at a time, so none is added twice or left behind.
    blocking_busy: bool,
    blocking_again: bool,
    /// A reload asked for while it changed the script (`fromOrigin` or not), made once the new one is in:
    /// pausing blocking on a site reloads the page, which must run without the script.
    blocking_reload: Option<bool>,
    /// Whether the shell has it drawn dark (`AutoDark`), which its frames in other processes are told too.
    dark: bool,
    /// What `dark-page.ts` (or `State::dark_origins` for a new document) says about whether the current
    /// document already draws a dark surface: `Some(true)` leaves `Emulation.setAutoDarkModeOverride` off,
    /// `Some(false)` turns it on while `dark` is on, and `None` waits for detection so unknown dark pages
    /// never flash double-darkened.
    native_dark: Option<bool>,
    /// Whether `Emulation.setEmulatedMedia` is currently emulating `prefers-color-scheme: dark` on this
    /// page's DevTools agent, so redundant style-invalidating calls are skipped.
    emulated_dark: bool,
    /// Whether `Emulation.setAutoDarkModeOverride` is currently enabled on this page's DevTools agent.
    dark_override: bool,
    /// Whether Bark turned on attaching its frames in other processes (`frames_auto_attach`), whose
    /// sessions it hears come and go from then on. Chromium announces a frame once while it stays on.
    attaching: bool,
    /// The DevTools sessions of its frames in other processes (`Target.attachedToTarget`) while attached.
    frames: HashSet<String>,

    #[cfg(target_os = "macos")]
    icons: macos::IconState,

    _observer: Option<Registration>,
}

/// A page the shell asked for that Chromium has not made yet: waiting for Chromium's context, or made
/// and not yet given (`on_after_created`).
struct Making {
    container: Container,
    profile: String,
    /// The store, scripts and kind the shell made it with (`Command::Create`).
    store: Option<String>,
    media_script: Option<String>,
    isolated_script: Option<String>,
    popup: bool,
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
    /// A prompt, with CEF's id for it, which it names when the prompt is gone without an answer, and the
    /// page's request context, where Chromium keeps the answer (`forget_chromium_answers`).
    Prompt(PermissionPromptCallback, u64, Option<RequestContext>),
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
    cookie_feeds: HashMap<String, Rc<RefCell<CookieFeed>>>,
    /// Where persistent profiles keep their data, under the folder CEF was started with.
    root: PathBuf,
    next_message: i32,
    /// What each DevTools message sent waits to do with its answer, by the message's id, with the browser
    /// it went to (CEF's identifier) and the shell's page that browser is (0 for a sweeper's).
    answers: HashMap<i32, (i32, i64, Answer)>,
    /// Whether Chromium's context is up: a browser made before is not made (`on_context_initialized`).
    ready: bool,
    /// What the shell asked of a session before then, done as it is.
    held: Vec<Envelope>,
    /// The questions pages wait on, by serial, with the page that asked.
    questions: HashMap<i64, (i64, Question)>,
    last_question: i64,
    downloads: HashMap<u32, Download>,
    /// Downloads that ended: what Chromium says of one after is not heard.
    ended: HashSet<u32>,
    /// Downloads the shell started (`download`), by the browser and address they started in: those are
    /// no page's.
    starting: Vec<(i32, String)>,
    /// What Chrome's installer asked the Web Store for from a browser's page, by CEF's identifier and the
    /// address, until the download it is comes (`take_installer`) or the page shows another document.
    installing: Vec<(i32, String)>,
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
    parked: HashMap<i32, (i64, Browser, Option<Container>)>,
    /// Browsers running their `unload` as they close (`dispose` with `unload`), by CEF's identifier, until
    /// they are gone or have had `UNLOAD_GIVE_UP_MS`: closed at once if Chromium shuts down first.
    unloading: HashMap<i32, Browser>,
    /// Last settled `native_dark` result per `(profile, origin)`, bounded to `DARK_ORIGIN_LIMIT`.
    /// Prevents double-dark flashes on known dark origins and white flashes on known light origins,
    /// and is cleared for a profile when it retires.
    dark_origins: HashMap<(String, String), bool>,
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

mod lifecycle;
use lifecycle::*;
mod pages;
use pages::*;
mod scripts;
use scripts::*;
mod devtools;
use devtools::*;
mod agent;
use agent::*;
mod sessions;
use sessions::*;
mod questions;
use questions::*;
mod downloads;
use downloads::*;
mod cookies;
use cookies::*;
mod app;
use app::*;
mod handlers;
use handlers::*;
pub use lifecycle::shutdown;

#[cfg(test)]
mod tests {
    use super::{
        DISABLED_FEATURES, Flow, Freezing, ON_REQUEST, PROFILE_PREFS, SECURITY_COMPONENTS, SWITCHES, Step,
        Trail, certificate_error, host_of, level, main_frame_site, once_all, origin_of, same_site,
        sent_to, step,
    };
    use serde_json::json;
    use std::cell::RefCell;
    use std::rc::Rc;

    #[test]
    fn safe_browsing_lists_are_not_held_back() {
        // In Chromium 160 `disable-background-networking` is what stops Safe Browsing's list updates.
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
        // Chromium 160 has no `Translate` feature, and ignores a feature it does not know: Translate is
        // off by Chrome's own setting, which the smoke run reads back from Chromium.
        assert!(PROFILE_PREFS.contains(&("translate.enabled", false)));
    }

    #[test]
    fn hidden_tabs_keep_five_frames() {
        assert!(DISABLED_FEATURES.contains(&"ScalableFrameEviction"));
    }

    #[test]
    fn tabs_freeze_only_when_asked_in_a_cef_that_can_keep_them_awake() {
        for asked in [None, Some(""), Some("0"), Some("true")] {
            assert_eq!(Freezing::asked(asked, true), Freezing::Off, "{asked:?}");
        }
        for asked in ["1", "quick"] {
            assert_eq!(Freezing::asked(Some(asked), false), Freezing::Off);
        }
        assert_eq!(Freezing::asked(Some("1"), true), Freezing::On);
        assert_eq!(Freezing::asked(Some("quick"), true), Freezing::Quick);

        assert_eq!(Freezing::Off.enabled_features(), None);
        assert_eq!(
            Freezing::Off.disabled_features(),
            DISABLED_FEATURES.join(",")
        );
        for on in [Freezing::On, Freezing::Quick] {
            // Never Chromium's own policy without Bark's part of it.
            let enabled = on.enabled_features().unwrap_or_default();
            assert!(enabled.contains("InfiniteTabsFreezing") && enabled.contains("BarkTabFreezing"));
            assert!(!enabled.contains(char::is_whitespace), "{enabled}");
            let disabled = on.disabled_features();
            assert!(disabled.contains("DiscardFrozenBrowsingInstancesWithGrowingPMF"));
            // With it Blink no longer says that a page has a request on its way, and the page would freeze.
            assert!(disabled.contains("LoadingTasksUnfreezable"));
        }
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
    fn work_sent_together_is_done_once_at_the_last_answer() {
        let ran = Rc::new(RefCell::new(Vec::new()));
        let seen = ran.clone();
        let answered = once_all(3, Box::new(move |id| seen.borrow_mut().push(id)));
        answered(7);
        answered(7);
        assert!(ran.borrow().is_empty());
        answered(7);
        assert_eq!(*ran.borrow(), [7]);
        answered(7);
        assert_eq!(*ran.borrow(), [7]);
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

    #[test]
    fn only_unused_runtime_events_bypass_cef_dispatch() {
        use super::unused_runtime_event;
        for method in ["consoleAPICalled", "exceptionThrown", "exceptionRevoked"] {
            let event = format!(r#"{{"method":"Runtime.{method}","params":{{}}}}"#);
            assert!(unused_runtime_event(event.as_bytes()));
        }
        for message in [
            r#"{"method":"Runtime.bindingCalled","params":{}}"#,
            r#"{"method":"Runtime.executionContextCreated","params":{}}"#,
            r#"{"method":"Page.frameNavigated","params":{}}"#,
            r#"{"id":7,"result":{"method":"Runtime.consoleAPICalled","params":{}}}"#,
            r#"{"sessionId":"S","method":"Runtime.consoleAPICalled","params":{}}"#,
        ] {
            assert!(!unused_runtime_event(message.as_bytes()));
        }
    }

    #[test]
    fn frame_target_filter_skips_non_target_protocol_chatter() {
        use super::is_frame_target_message;
        assert!(is_frame_target_message(
            br#"{"sessionId":"S","method":"Target.attachedToTarget","params":{}}"#
        ));
        assert!(!is_frame_target_message(
            br#"{"method":"Runtime.bindingCalled","params":{"payload":"Target.attachedToTarget"}}"#
        ));
        assert!(is_frame_target_message(
            br#"{"method":"Target.attachedToTarget","params":{"sessionId":"S"}}"#
        ));
        assert!(is_frame_target_message(
            br#"{"method":"Target.detachedFromTarget","params":{"sessionId":"S"}}"#
        ));
        assert!(!is_frame_target_message(
            br#"{"method":"Runtime.consoleAPICalled","params":{}}"#
        ));
        assert!(!is_frame_target_message(
            br#"{"method":"Runtime.bindingCalled","params":{"name":"__barkIsolated"}}"#
        ));
        assert!(!is_frame_target_message(
            br#"{"method":"Page.frameNavigated","params":{}}"#
        ));
    }

    #[test]
    fn dark_override_waits_for_light_confirmation_and_caches_per_profile_origin() {
        use super::{State, cached_native_dark, remember_native_dark, should_dark_override};
        // Only known light pages (`Some(false)`) activate Blink's force-dark override.
        assert!(!should_dark_override(false, None));
        assert!(!should_dark_override(false, Some(false)));
        assert!(!should_dark_override(true, None));
        assert!(!should_dark_override(true, Some(true)));
        assert!(should_dark_override(true, Some(false)));

        let mut state = State::default();
        assert_eq!(cached_native_dark(&state, "default", "https://fonts.google.com/specimen/Inter"), None);
        remember_native_dark(&mut state, "default", "https://fonts.google.com/specimen/Inter", true);
        assert_eq!(
            cached_native_dark(&state, "default", "https://fonts.google.com/icons"),
            Some(true)
        );
        // Separate profiles do not share cached origin dark state.
        assert_eq!(
            cached_native_dark(&state, "private-1", "https://fonts.google.com/icons"),
            None
        );
        remember_native_dark(&mut state, "private-1", "https://news.ycombinator.com/news", false);
        assert_eq!(
            cached_native_dark(&state, "private-1", "https://news.ycombinator.com/item?id=1"),
            Some(false)
        );
        // Profile retirement drops only that profile's cached origins.
        state.dark_origins.retain(|(owner, _), _| owner != "private-1");
        assert_eq!(
            cached_native_dark(&state, "private-1", "https://news.ycombinator.com/news"),
            None
        );
        assert_eq!(
            cached_native_dark(&state, "default", "https://fonts.google.com/icons"),
            Some(true)
        );
    }
}

#[cfg(test)]
mod blocking_wiring {
    use super::*;

    // A page's blocking scripts are made to skip its profile's paused sites, and are as they were for a
    // profile that paused none. (The smoke run checks that a paused site's page runs them not.)
    #[test]
    fn blocking_scripts_skip_paused_sites() {
        assert_eq!(unless_paused("run()", &[]), "run()");
        let guarded = unless_paused("run()", &["paused.example".to_owned()]);
        assert!(guarded.contains(r#"const paused = ["paused.example"];"#));
        assert!(guarded.contains("run()\n})()"));
    }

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
