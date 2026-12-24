mod a11y;
mod backdrop;
#[cfg(any(target_os = "windows", test))]
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
mod captions;
mod cards;
#[cfg(any(target_os = "windows", test))]
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
mod carry;
mod contract;
#[cfg(not(target_os = "macos"))]
mod desktop;
#[cfg(not(target_os = "macos"))]
mod desktop_images;
#[cfg(any(target_os = "linux", target_os = "windows", test))]
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
mod desktop_overlay;
mod drag;
mod dress;
mod fields;
mod foot;
mod images;
mod input;
mod intro;
mod layout;
#[cfg(target_os = "macos")]
mod material;
mod metal;
mod motion;
#[cfg(target_os = "macos")]
mod orb;
mod paint;
// Windows' alone so far; its tests run everywhere.
#[cfg(any(target_os = "windows", test))]
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
mod place;
mod pseudo;
mod rate;
#[cfg(target_os = "macos")]
mod reader;
mod reveal;
mod rows;
mod select;
#[cfg(feature = "settings-player")]
mod settings_player;
mod shader;
mod shell;
#[cfg(target_os = "macos")]
mod surface;
mod texture;
mod theme_pictures;
mod tree;
mod widget;
mod wire;

use backdrop::{Gradients, TILE};
#[cfg(target_os = "macos")]
use input::open_url;
use input::{sideways, unhandled_key, utf16_end, utf16_start};
use layout::{DrawEnv, FAMILIES, Glyph, SMOOTHING, view};
#[cfg(target_os = "macos")]
use raw_window_handle::RawWindowHandle;
use rune::ImageCache;
use rune::Live;
use rune::{App, AppSpec, Chrome, WindowOptions};
use rustc_hash::FxHashMap as HashMap;
use std::cell::RefCell;
#[cfg(target_os = "macos")]
use std::ffi::CString;
#[cfg(target_os = "macos")]
use std::ffi::{c_char, c_void};
use std::io::{self, BufRead};
use tree::Tree;
use wire::{Item, Line, Patch, parse_words, read};

type Rect = Live<[f32; 4]>;
type Id = u64;

/// The host's clock for the times it stamps on input.
static EPOCH: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();

#[cfg(target_os = "macos")]
static MAIN_HANDLE: std::sync::OnceLock<rune::AppHandle<Tree>> = std::sync::OnceLock::new();

#[cfg(target_os = "macos")]
extern "C" fn capture_main_ui(context: *mut c_void, done: metal::CaptureCallback) {
    metal::request_capture(context, done);
    if let Some(handle) = MAIN_HANDLE.get() {
        handle.update(|_, _| {});
    } else {
        metal::fail_captures();
    }
}

include!(concat!(env!("OUT_DIR"), "/glyphs.rs"));

#[cfg(target_os = "macos")]
unsafe extern "C" {
    fn bark_click(surface: i32, x: f32, y: f32);
    fn bark_attach(
        view: *mut c_void,
        driver: surface::Driver,
        wheel: surface::WheelFn,
        text_state: surface::TextStateFn,
        reader: reader::Read,
        capture: metal::CaptureFn,
    );
    fn bark_command(json: *const c_char);
    fn bark_ask_now(json: *const c_char) -> i32;
    fn bark_handoff_drawn();
    fn bark_start_behind();
    fn bark_window_drew();
    fn bark_hold(dir: *const c_char) -> i32;
    fn bark_listen_links();
    fn bark_open_url(url: *const c_char);
    fn bark_headless();
    fn bark_own_app();
    fn bark_launch() -> !;
    #[cfg(not(test))]
    fn bark_stdout_write_line(bytes: *const u8, len: usize);
}

/// Writes one line atomically to stdout using the lock shared with Swift and Chromium on macOS.
pub(crate) fn write_line(line: &str) {
    #[cfg(all(target_os = "macos", not(test)))]
    {
        // SAFETY: `line` is a valid byte slice for the duration of the synchronous write.
        unsafe { bark_stdout_write_line(line.as_ptr(), line.len()) };
    }
    #[cfg(not(all(target_os = "macos", not(test))))]
    {
        use std::io::Write;
        let mut out = io::stdout().lock();
        let _ = out.write_all(line.as_bytes());
        let _ = out.write_all(b"\n");
        let _ = out.flush();
    }
}

/// Whether this run is headless (`BARK_HEADLESS=1`, `Headless.swift`): a smoke run, a test or an agent's,
/// beside a person's own work. It shows nothing and never becomes the active app. The offscreen tools
/// (`--fixture`, `--stream`: the gesture replays and the benchmark) always are.
fn headless() -> bool {
    std::env::var_os("BARK_HEADLESS").is_some_and(|v| v == "1")
        || matches!(
            std::env::args().nth(1).as_deref(),
            Some("--fixture" | "--stream")
        )
}

fn main() {
    // Chromium runs its helper processes from this executable (`bark_chromium::child`).
    #[cfg(feature = "chromium")]
    if let Some(code) = bark_chromium::child() {
        std::process::exit(code);
    }
    // `--update-preflight`: a downloaded update's first run, from the shell's own (`macos/main.ts`).
    if std::env::args().nth(1).as_deref() == Some("--update-preflight") {
        #[cfg(all(feature = "chromium", target_os = "macos"))]
        std::process::exit(bark_chromium::preflight());
        #[cfg(not(all(feature = "chromium", target_os = "macos")))]
        std::process::exit(0);
    }
    // The window's process, started again in place as its own app when asked (`OwnApp.swift`).
    #[cfg(target_os = "macos")]
    // SAFETY: first in `main`, before this process starts any thread.
    unsafe {
        bark_own_app()
    };
    // The offscreen tools (`--fixture`, `--stream`, `BARK_RUNE_REPLAY`): Rune's layout, gestures and
    // frames replayed with no window, for the tests, the smoke run's input and the benchmark. Only a
    // build with the `offscreen` feature has them (`scripts/rune.ts`); the app Bark ships does not,
    // and says so rather than opening a window.
    #[cfg(not(feature = "offscreen"))]
    if matches!(
        std::env::args().nth(1).as_deref(),
        Some("--fixture" | "--stream")
    ) {
        eprintln!(
            "This bark-rune has no offscreen tools: build it with them (`bun run dev:rune --build-only`)"
        );
        std::process::exit(2);
    }
    // Before AppKit starts, so nothing of it shows or activates (`Headless.swift`, which reads the
    // variable).
    #[cfg(target_os = "macos")]
    if headless() {
        // SAFETY: first in `main`, before this process starts any thread that reads the environment.
        unsafe { std::env::set_var("BARK_HEADLESS", "1") };
        // SAFETY: on the main thread, before any other AppKit call.
        unsafe { bark_headless() };
    }
    // `--hold <dir>`: the stand-in that keeps the window's last frame on screen while an update installs
    // and the new Bark starts (`Handoff.swift`), run from the old app's executable by its installer.
    #[cfg(target_os = "macos")]
    if std::env::args().nth(1).as_deref() == Some("--hold") {
        let dir = CString::new(std::env::args().nth(2).unwrap_or_default()).unwrap_or_default();
        // SAFETY: Swift reads the string synchronously, on this, the main thread, and runs the app.
        std::process::exit(unsafe { bark_hold(dir.as_ptr()) });
    }
    // `--ask <message>`: an alert that blocks its asker until it is answered (`askNow` in
    // `rune/Desktop.ts`), shown by a process of its own. It prints the button pressed.
    #[cfg(target_os = "macos")]
    if std::env::args().nth(1).as_deref() == Some("--ask") {
        let message = CString::new(std::env::args().nth(2).unwrap_or_default()).unwrap_or_default();
        // SAFETY: Swift reads the string synchronously, on this, the main thread, and runs the app.
        println!("{}", unsafe { bark_ask_now(message.as_ptr()) });
        return;
    }
    // Installed Bark.app's single bundle executable (`Contents/MacOS/Bark`): when opened by macOS
    // directly (without `BARK_RUNE_NATIVE=1` from `bark-shell`), run the launcher (`Launcher.swift`)
    // so AMFI associates `Contents/embedded.provisionprofile` with the Rune/Chromium process itself.
    #[cfg(target_os = "macos")]
    if std::env::var_os("BARK_RUNE_NATIVE").is_none()
        && std::env::current_exe()
            .ok()
            .and_then(|exe| {
                exe.parent()
                    .map(|dir| dir.join("../Resources/app/bark-shell").exists())
            })
            .unwrap_or(false)
    {
        // SAFETY: on the main thread before AppKit starts; never returns.
        unsafe { bark_launch() };
    }
    // An update's new Bark starts beside the old one, and stays behind it until it takes over.
    // SAFETY: on the main thread, before AppKit starts.
    #[cfg(target_os = "macos")]
    unsafe {
        bark_start_behind()
    };
    // Rune ends the process without unwinding (`fast_exit`): Chromium closes its pages and shuts down
    // last, when it was started.
    #[cfg(feature = "chromium")]
    rune::fast_exit(bark_chromium::shutdown);
    if std::env::args()
        .nth(1)
        .is_some_and(|s| !s.starts_with("--"))
    {
        // Generate the shared noise and both immutable colour wheels while
        // Metal starts up, never during a live switch between theme modes.
        std::thread::spawn(|| {
            backdrop::grain();
            backdrop::color_pad(false);
            backdrop::color_pad(true);
        });
        #[cfg(target_os = "macos")]
        rune::embed::prewarm();
        // Before the app runs, so the web page on disk that launched Bark reaches the browser.
        // Links are Rune's to hear (`open_url`).
        // SAFETY: it only registers an observer, on the main thread, before AppKit starts.
        #[cfg(target_os = "macos")]
        unsafe {
            bark_listen_links()
        };
    }
    // Before any text is laid out: the parts whose rule sets `text-wrap: pretty` break as
    // Chromium breaks them, and the rest opt out (`fields::breaks`).
    rune::text::set_pretty_wrap(true);
    let mut spec = AppSpec::new("Bark", (1440., 900.), Tree::default, view);
    spec.families = FAMILIES;
    spec.on_key = Some(unhandled_key);
    spec.setup = Some(|tree, wake| {
        tree.images = Some(ImageCache::new(wake));
        tree.grain = Some(backdrop::grain());
        #[cfg(feature = "offscreen")]
        if std::env::args().nth(1).as_deref() == Some("--fixture") {
            let mut gradients = Gradients::default();
            let mut at = None;
            for line in io::stdin().lock().lines().map_while(Result::ok) {
                // `at <seconds>` schedules the patches after it on the virtual clock.
                if let Some(seconds) = line.strip_prefix("at ") {
                    at = seconds.trim().parse::<f64>().ok();
                    continue;
                }
                // `floating <x>` poses the floating sidebar's slide, as the shell's clock does.
                if let Some(left) = line.strip_prefix("floating ") {
                    tree.floating_left = left.trim().parse::<f32>().ok();
                    continue;
                }
                // `carry <x> <y> <grab x> <grab y>` poses a drag's pointer, which the card it
                // carries follows (`drag.rs`), and where in its part it was taken up; `carry let-go`
                // lets it go.
                if line == "carry let-go" {
                    match at {
                        Some(at) => tree.carries.push_back((at, None)),
                        None => tree.carry.let_go(),
                    }
                    continue;
                }
                if let Some(rest) = line.strip_prefix("carry ") {
                    let n: Vec<f32> = rest.split(' ').filter_map(|v| v.parse().ok()).collect();
                    if let [x, y, gx, gy] = n[..] {
                        match at {
                            Some(at) => tree.carries.push_back((at, Some([x, y, gx, gy]))),
                            None => {
                                tree.carry.to([x, y]);
                                tree.carry.take_up([gx, gy]);
                            }
                        }
                    }
                    continue;
                }
                let patch = gradients.decode(&line).expect("fixture patch");
                match at {
                    Some(at) => tree.replay.push_back((at, patch)),
                    None => tree.apply(patch),
                }
            }
            if let Some(scene) = &mut tree.intro {
                // `--intro-at` is the time since the build began. A phase that began later,
                // after a skip, says how far in it is with `--intro-phase-at`.
                let seconds = |name: &str| {
                    std::env::args()
                        .skip_while(|a| a != name)
                        .nth(1)
                        .and_then(|v| v.parse::<f32>().ok())
                };
                let build = seconds("--intro-at").unwrap_or(4.);
                scene.sample_at(build, seconds("--intro-phase-at").unwrap_or(build));
                scene.reduced = std::env::args().any(|a| a == "--reduced-motion");
            }
        }
    });
    spec.poll = Some(motion::poll);
    let args = std::env::args().skip(1);
    let stream =
        cfg!(feature = "offscreen") && std::env::args().nth(1).as_deref() == Some("--stream");
    let args = if stream || std::env::args().nth(1).as_deref() == Some("--fixture") {
        args.skip(1).collect()
    } else {
        Vec::new()
    };
    let app = App::new(spec)
        .args(args)
        // A clear window, so a theme drawn under full strength (`windowOpacity`) lets the
        // desktop through, blurred by the vibrancy `Window.swift` puts behind Rune's layer.
        .window_options(WindowOptions {
            transparent: cfg!(target_os = "macos"),
            ..WindowOptions::default()
        });
    // Where it was last time, in place of the size above.
    #[cfg(target_os = "windows")]
    let app = desktop::reopen(app);
    let app = app
        .font_smoothing(SMOOTHING)
        .compositor({
            #[cfg(target_os = "macos")]
            {
                metal::Metal::main_window()
            }
            #[cfg(not(target_os = "macos"))]
            {
                metal::Metal::default()
            }
        })
        .chrome(Chrome {
            full_size_content: cfg!(target_os = "macos"),
            traffic_lights: Some((18., 18.)),
            drag_regions: true,
        });
    // No title bar of the system's: Bark draws to the window's top, and Rune the caption buttons over it as
    // Windows' own, with its Snap Layouts, resize edges and window menu. `view` says how tall they are.
    #[cfg(target_os = "windows")]
    let app = app.titlebar(rune::Titlebar::new(42.));
    // No Dock icon, no menu bar and no activation at launch (`Headless.swift` keeps it so after).
    let app = if headless() { app.accessory() } else { app };
    // A link another app opens while Bark is the default browser, the one that launched it among
    // them, comes as a get-URL Apple event, which Rune listens for itself: an app with no hook for
    // it has its handler taken away once its windows have started, whoever installed it.
    #[cfg(target_os = "macos")]
    let app = app.on_open_url(open_url);
    #[cfg(not(target_os = "macos"))]
    let app = app
        .keep_running()
        .on_focus(|_, active, _| {
            if active {
                desktop::activate_main()
            } else {
                // As the person goes elsewhere, for a Bark that ends without being asked to.
                #[cfg(target_os = "windows")]
                desktop::keep_place()
            }
        })
        .on_close(|_, _| {
            // The browser drains writes and checks outstanding downloads before sending terminate.
            println!("quit");
        });
    let handle = app.handle();
    #[cfg(target_os = "macos")]
    let _ = MAIN_HANDLE.set(handle.clone());
    let bench = std::env::args().nth(1).as_deref() == Some("--bench");
    let mut drawn = 0;
    let timings = std::rc::Rc::new(std::cell::Cell::new((0., 0., 0.)));
    let replay = cfg!(feature = "offscreen") && std::env::var_os("BARK_RUNE_REPLAY").is_some();
    // A real-time headless run has no NSWindow or on_frame_drawn hook. Stamp each
    // submission with the last input applied on Rune's own thread.
    let revision = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
    #[cfg(feature = "offscreen")]
    let app = if stream {
        let handle = handle.clone();
        let latest = revision.clone();
        app.on_ready(move |_| {
            let handle = handle.clone();
            let latest = latest.clone();
            std::thread::spawn(move || {
                let mut gradients = Gradients::default();
                let intro_at = std::env::args()
                    .skip_while(|a| a != "--intro-at")
                    .nth(1)
                    .and_then(|v| v.parse::<f32>().ok());
                for line in io::stdin().lock().lines().map_while(Result::ok) {
                    // A headless document has no AppKit view to carry its requests.
                    if let Some((op, key)) = line
                        .strip_prefix("control ")
                        .and_then(|request| request.split_once(' '))
                    {
                        let (op, key) = (op.to_owned(), key.to_owned());
                        handle.update(move |tree, tx| tree.control(tx, &op, &key));
                        continue;
                    }
                    // A line that is not a patch is left out, as the window's own loop does.
                    let Ok(patch) = gradients.decode(&line) else {
                        eprintln!("Invalid Rune stream patch");
                        continue;
                    };
                    let latest = latest.clone();
                    handle.update(move |tree, tx| {
                        tree.receive(patch);
                        // No display link advances the intro here: `--intro-at` shows each
                        // patch that long into the build, so a script meets its steps settled.
                        if let (Some(scene), Some(at)) = (&mut tree.intro, intro_at) {
                            scene.sample_at(at, at);
                        }
                        tree.follow_focus(tx);
                        latest.store(tree.revision, std::sync::atomic::Ordering::Relaxed);
                    });
                }
            });
        })
    } else {
        app
    };
    let mut previous = None;
    let app = if bench || replay || stream {
        let timings = timings.clone();
        app.on_frame_encoded(move |frame| {
            if let (Some(update), Some(encode)) = (frame.update_ms(), frame.encode_ms()) {
                timings.set((update, encode, frame.refresh_hz().unwrap_or_default()));
                if replay || stream {
                    let now = frame.at();
                    let gap = previous
                        .replace(now)
                        .map_or(0., |last| now.duration_since(last).as_secs_f64() * 1000.);
                    write_line(&format!(
                        "frame {update} {encode} {gap} {}",
                        revision.load(std::sync::atomic::Ordering::Relaxed)
                    ));
                }
            }
        })
    } else {
        app
    };
    #[cfg(target_os = "macos")]
    let mut handing_off = std::env::var_os("BARK_HANDOFF").is_some();
    app.on_frame_drawn(move |rt| {
        #[cfg(target_os = "macos")]
        if handing_off && rt.state.revision > 0 {
            handing_off = false;
            // SAFETY: this hook runs on the main thread with the window still alive.
            unsafe { bark_handoff_drawn() };
            // A frame or two later, so that this one is on screen before Chromium keeps the thread.
            #[cfg(feature = "chromium")]
            bark_chromium::release_after(30);
        }
        rate::window();
        #[cfg(target_os = "macos")]
        // SAFETY: this hook runs on the main thread with the window still alive.
        unsafe {
            bark_window_drew()
        };
        #[cfg(target_os = "macos")]
        surface::present_glass(rt);
        #[cfg(target_os = "macos")]
        orb::present(rt);
        #[cfg(not(target_os = "macos"))]
        desktop::frame(rt);
        let focused = rt
            .state
            .edits
            .iter()
            .find_map(|(&id, edit)| edit.focused.then_some(id));
        let previous = rt.state.focused.replace(focused);
        if let Some(previous) = previous
            && Some(previous) != focused
            && rt.state.edits.contains_key(&previous)
        {
            rt.state.event(previous, "blur")
        }
        // A field that has just taken the keyboard, by a click or by Tab.
        if let Some(now) = focused
            && previous != Some(now)
        {
            rt.state.event(now, "focus")
        }
        if bench && drawn != rt.state.revision {
            drawn = rt.state.revision;
            let (update, encode, hz) = timings.get();
            write_line(&format!(
                "drawn {drawn} {update} {encode} {hz} {}",
                rt.state.patch_ms.take()
            ));
        }
        #[cfg(target_os = "macos")]
        if let Some(id) = rt.state.click.get()
            && let Some((x, y)) = rt.find(&id.to_string())
        {
            rt.state.click.set(None);
            // SAFETY: this hook runs on the main thread, with the window still alive.
            unsafe { bark_click(0, x, y) }
        }
    })
    .on_window(move |window| {
        #[cfg(target_os = "macos")]
        window
            .with_raw_handle(|raw| {
                let RawWindowHandle::AppKit(mac) = raw.as_raw() else {
                    unreachable!()
                };
                // SAFETY: Rune lends its live AppKit content view on the main thread.
                unsafe {
                    bark_attach(
                        mac.ns_view.as_ptr(),
                        surface::drive,
                        surface::wheel_input,
                        surface::text_state,
                        reader::read,
                        capture_main_ui,
                    )
                };
            })
            .unwrap();
        #[cfg(all(feature = "chromium", target_os = "macos"))]
        {
            bark_chromium::install();
            if std::env::var_os("BARK_HANDOFF").is_some() {
                bark_chromium::hold_back();
            }
        }
        #[cfg(not(target_os = "macos"))]
        desktop::attach(window, handle.clone());
        let handle = handle.clone();
        std::thread::spawn(move || {
            let mut gradients = Gradients::default();
            for line in io::stdin().lock().lines().map_while(Result::ok) {
                let start = bench.then(std::time::Instant::now);
                match read(line, &mut gradients) {
                    Line::Patch(patch, snapshot) => {
                        let decode = start.map(|t| t.elapsed());
                        handle.update(move |tree, tx| {
                            let start = bench.then(std::time::Instant::now);
                            if snapshot {
                                tree.snapshot(patch)
                            } else {
                                tree.receive(patch)
                            }
                            tree.follow_focus(tx);
                            if let (Some(decode), Some(start)) = (decode, start) {
                                tree.patch_ms.set(
                                    tree.patch_ms.get()
                                        + (decode + start.elapsed()).as_secs_f64() * 1000.,
                                );
                            }
                        });
                    }
                    Line::Surface(id, patch, snapshot) => handle.update_if(move |_, _| {
                        #[cfg(target_os = "macos")]
                        surface::patch(id, patch, snapshot);
                        #[cfg(not(target_os = "macos"))]
                        desktop::patch(id, patch, snapshot);
                        false
                    }),
                    Line::Lost(report) => write_line(&report),
                    Line::Sidebar(left) => handle.update(move |tree, tx| {
                        tx.instant();
                        tree.sidebar_left = left;
                    }),
                    Line::Floating(left) => handle.update(move |tree, tx| {
                        tx.instant();
                        tree.floating_left = Some(left);
                    }),
                    Line::Click(id) => handle.update(move |tree, _| tree.click.set(Some(id))),
                    #[cfg(all(feature = "chromium", target_os = "macos"))]
                    Line::Chromium(cmd) => handle.update_if(move |_, _| {
                        bark_chromium::run_direct(cmd);
                        false
                    }),
                    Line::Texture(cmd) => theme_pictures::handle(cmd),
                    Line::Command(cmd) => handle.update_if(move |_, _tx| {
                        // SAFETY: AppHandle runs on the main thread. Swift reads this string synchronously.
                        #[cfg(target_os = "macos")]
                        unsafe {
                            bark_command(cmd.as_ptr())
                        };
                        #[cfg(not(target_os = "macos"))]
                        desktop::command(&cmd, _tx);
                        false
                    }),
                    Line::Skip => {}
                }
            }
            handle.quit();
        });
    })
    .run();
}

#[cfg(test)]
mod tests {
    use super::{Gradients, Line, Patch, Tree, read, sideways};
    use serde_json::json;

    #[cfg(target_os = "macos")]
    unsafe extern "C" {
        fn bark_pointer_check() -> i32;
        fn bark_floating_check() -> i32;
        fn bark_handoff_check() -> i32;
        fn bark_fullscreen_check() -> i32;
    }

    // The native checks take turns. Core Animation's state is the process's: a check's layers in no window
    // lost their animations when another check's views committed on a thread beside it, and the handoff
    // check failed (16 or 15) in most parallel runs.
    #[cfg(target_os = "macos")]
    static APPKIT: std::sync::Mutex<()> = std::sync::Mutex::new(());

    #[cfg(target_os = "macos")]
    fn appkit_turn() -> std::sync::MutexGuard<'static, ()> {
        APPKIT.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    #[test]
    #[cfg(target_os = "macos")]
    fn handoff_composites_window_frame_without_screen_recording_permission() {
        // SAFETY: builds an offscreen window and temporary folder without touching shared state.
        let _turn = appkit_turn();
        assert_eq!(unsafe { bark_handoff_check() }, 0);
    }

    #[test]
    #[cfg(target_os = "macos")]
    fn fullscreenable_windows_declare_full_screen_primary_and_little_arcs_opt_out() {
        // SAFETY: constructs unshown NSWindow instances without touching shared state.
        let _turn = appkit_turn();
        assert_eq!(unsafe { bark_fullscreen_check() }, 0);
    }

    // The hidden sidebar out over the pages (`FloatingCover` in `Window.swift`): a press where it covers
    // them goes past the pages cut for it to Rune's view, which draws it, or to a popup or a surface over
    // it, and elsewhere to the page.
    #[test]
    #[cfg(target_os = "macos")]
    fn a_press_over_the_floating_sidebar_goes_past_the_pages_to_it() {
        // SAFETY: the check builds its own views and puts back the shared cover and page test it changes.
        let _turn = appkit_turn();
        assert_eq!(unsafe { bark_floating_check() }, 0);
    }

    #[test]
    fn a_shifted_wheel_or_a_sideways_turn_pages_the_profiles_and_a_plain_one_scrolls() {
        // A notched wheel's lines with Shift held go sideways, the way a turn down pages forward.
        assert_eq!(sideways(0., 3., false, true), Some((-3., 0.)));
        // Without Shift, or on a trackpad, vertical travel scrolls the list.
        assert_eq!(sideways(0., 3., false, false), None);
        assert_eq!(sideways(0., 3., true, true), None);
        // Sideways travel pages, mostly sideways or not at all.
        assert_eq!(sideways(-4., 1., true, false), Some((4., -1.)));
        assert_eq!(sideways(1., 4., true, false), None);
    }

    // AppKit gives a mouse-moved event to the key window's first responder only: a page or a surface
    // once clicked, or nobody while a popup, a panel or another app is key. Rune's view then saw no
    // move, and nothing it drew followed the pointer.
    #[test]
    #[cfg(target_os = "macos")]
    fn rune_hears_the_pointer_while_a_page_or_a_surface_has_the_keyboard() {
        // SAFETY: the check builds its own views and touches no window or shared state.
        let _turn = appkit_turn();
        assert_eq!(unsafe { bark_pointer_check() }, 0);
    }

    fn put(nodes: serde_json::Value) -> Patch {
        Patch {
            put: serde_json::from_value(nodes).unwrap(),
            drop: vec![],
        }
    }

    #[test]
    fn a_patch_that_does_not_decode_is_skipped_and_reported() {
        let mut gradients = Gradients::default();
        let lost = |line: &str, gradients: &mut Gradients| match read(line.into(), gradients) {
            Line::Lost(report) => report,
            _ => String::new(),
        };
        assert_eq!(lost("patch {\"put\":[", &mut gradients), "patch-lost");
        assert_eq!(lost("snapshot nonsense", &mut gradients), "patch-lost");
        assert_eq!(
            lost("surface 7 {\"put\":1}", &mut gradients),
            "surface-lost 7"
        );
        assert!(matches!(
            read("surface x {}".into(), &mut gradients),
            Line::Skip
        ));
        // What follows a lost patch is still read.
        assert!(matches!(
            read(r#"patch {"put":[],"drop":[3]}"#.into(), &mut gradients),
            Line::Patch(patch, false) if patch.drop == [3]
        ));
        assert!(matches!(
            read(
                r#"surface-snapshot 4 {"put":[],"drop":[]}"#.into(),
                &mut gradients
            ),
            Line::Surface(4, _, true)
        ));
        assert!(matches!(
            read("sidebar 12".into(), &mut gradients),
            Line::Sidebar(Some(12.))
        ));
        assert!(matches!(
            read("click 9".into(), &mut gradients),
            Line::Click(9)
        ));
        assert!(matches!(
            read(r#"{"op":"show"}"#.into(), &mut gradients),
            Line::Command(_)
        ));
    }

    // The lines `apps/ui/src/rune/Wire.ts` writes, each beside what it says (`bun run contract:rune`):
    // the shell's schema and this host's types read them alike.
    #[test]
    fn reads_the_lines_the_shell_writes() {
        fn ids(list: impl IntoIterator<Item = super::Id>) -> String {
            list.into_iter().map(|id| id.to_string()).collect::<Vec<_>>().join(",")
        }
        fn summary(patch: &Patch, snapshot: bool) -> String {
            let mut out = vec![
                format!("snapshot={snapshot}"),
                format!("put={}", ids(patch.put.iter().map(|item| item.id))),
                format!("drop={}", ids(patch.drop.iter().copied())),
            ];
            for item in &patch.put {
                let mut attrs: Vec<_> = item.attrs.iter().collect();
                attrs.sort();
                let attrs: Vec<_> = attrs.iter().map(|(k, v)| format!("{k}={v}")).collect();
                out.push(format!(
                    "{}:{}:{}:{}:{}",
                    item.id,
                    item.tag,
                    item.text.as_deref().unwrap_or(""),
                    attrs.join(";"),
                    ids(item.children.iter().copied())
                ));
            }
            out.join(" ")
        }
        let mut gradients = Gradients::default();
        let fixtures = include_str!("wire_fixtures.txt");
        assert!(fixtures.lines().count() > 0);
        for fixture in fixtures.lines() {
            let (expected, line) = fixture.split_once('\t').unwrap();
            // A row of numbers (`numberRow`), read by its format as `contract::rows` carries it.
            if let Some(row) = line.strip_prefix("row ") {
                let (name, value) = row.split_once(' ').unwrap();
                let &(_, count, free, words) =
                    crate::contract::rows::ALL.iter().find(|(each, ..)| *each == name).unwrap();
                let read = match crate::rows::numbers::<f64>(count, free, words, value) {
                    Ok((numbers, words)) => {
                        let numbers: Vec<String> = numbers
                            .iter()
                            .map(|n| n.map_or("-".into(), |n| n.to_string()))
                            .collect();
                        format!("row {name} {}|{}", numbers.join(","), words.join(","))
                    }
                    Err(_) => "refused".into(),
                };
                assert_eq!(read, expected, "{line}");
                continue;
            }
            let read = match read(line.into(), &mut gradients) {
                Line::Patch(patch, snapshot) => format!("patch {}", summary(&patch, snapshot)),
                Line::Surface(id, patch, snapshot) => {
                    format!("surface {id} {}", summary(&patch, snapshot))
                }
                Line::Sidebar(left) => {
                    format!("sidebar {}", left.map_or("none".into(), |x| x.to_string()))
                }
                Line::Floating(left) => format!("floating {left}"),
                Line::Click(id) => format!("click {id}"),
                Line::Lost(report) => format!("lost {report}"),
                #[cfg(all(feature = "chromium", target_os = "macos"))]
                Line::Chromium(_) => "chromium".into(),
                Line::Texture(_) => "texture".into(),
                Line::Command(_) => "command".into(),
                Line::Skip => "skip".into(),
            };
            assert_eq!(read, expected, "{line}");
        }
    }

    #[test]
    fn the_window_washes_its_theme_over_the_desktop_below_full_opacity() {
        let mut gradients = Gradients::default();
        let window = |class: &str, opacity: &str, gradients: &mut Gradients| {
            let patch = gradients
                .decode(
                    &json!({"put": [{"id": 1, "tag": "div", "children": [], "attrs": {
                        "class": class, "scheme": "light", "fill": "#f4e6d8", "end": "#ead2bf",
                        "windowOpacity": opacity,
                    }}], "drop": []})
                    .to_string(),
                )
                .unwrap();
            patch.put.into_iter().next().unwrap()
        };
        let clear = window("app", "0.4", &mut gradients);
        assert_eq!(clear.strength(), Some(0.4));
        assert!(clear.wash(1.).is_some());
        // Solid, it draws its picture as its own fill.
        assert!(window("app", "1", &mut gradients).wash(1.).is_none());
        // The opacity is the main window's: a Little Arc window takes the same table and stays solid.
        let little = window("little-arc", "0.4", &mut gradients);
        assert_eq!(little.strength(), None);
        assert!(little.wash(1.).is_none());
    }

    #[test]
    fn a_snapshot_drops_what_it_leaves_out() {
        let mut tree = Tree::default();
        tree.apply(put(json!([
            {"id":0,"tag":"root","attrs":{},"children":[1, 2]},
            {"id":1,"tag":"div","attrs":{},"children":[]},
            {"id":2,"tag":"div","attrs":{},"children":[]},
        ])));
        // The patch that dropped 2 and added 3 was lost: the snapshot says what is there.
        tree.snapshot(put(json!([
            {"id":0,"tag":"root","attrs":{},"children":[1, 3]},
            {"id":1,"tag":"div","attrs":{"class":"kept"},"children":[]},
            {"id":3,"tag":"div","attrs":{},"children":[]},
        ])));
        let mut ids: Vec<_> = tree.nodes.keys().copied().collect();
        ids.sort();
        assert_eq!(ids, [0, 1, 3]);
        assert!(tree.nodes[&1].class(crate::contract::cls::KEPT));
    }
}
