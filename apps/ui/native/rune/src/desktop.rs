//! The native desktop side of ChromeTransport. Page commands are routed by
//! engine tag before looking at window or document IDs.
use super::*;
use rune::{AppHandle, WindowHandle, WindowSpec};
use serde_json::{Value, json};
#[cfg(target_os = "windows")]
use super::{
    captions::{Button, Captions, REACH},
    carry::Card,
    place::{Place, Room},
};
use std::cell::Cell;

struct Secondary {
    app: AppHandle<Tree>,
    window: WindowHandle,
}
thread_local! {
    static OTHERS:RefCell<HashMap<i32,Secondary>>=RefCell::default();
    static PRIMARY:RefCell<Option<WindowHandle>>=const{RefCell::new(None)};
    static MOTION:Cell<Option<bool>>=const{Cell::new(None)};
}

fn secondary(id: i32, cmd: &Value) -> Secondary {
    let number = |key: &str| cmd[key].as_f64().unwrap_or_default() as f32;
    let size = (number("width"), number("height"));
    let minimum = (number("minWidth"), number("minHeight"));
    let mut spec = AppSpec::new("Bark", size, Tree::default, view);
    spec.families = FAMILIES;
    spec.on_key = Some(unhandled_key);
    let mut last = None;
    let app = App::new(spec)
        .args(Vec::new())
        .init(move || Tree {
            surface: id,
            ..Default::default()
        })
        .on_close(|tree, _| {
            bark_desktop::detach(tree.surface.into());
            println!("{}", json!({"_tag":"Close","id":tree.surface}));
        })
        .on_focus(|tree, active, _| {
            if active {
                bark_desktop::activate(tree.surface.into())
            }
        })
        .on_frame_drawn(move |rt| {
            let (width, height) = rt.viewport;
            let frame = (width, height, rt.env.scale);
            if last.replace(frame) != Some(frame) {
                bark_desktop::scale(id.into(), rt.env.scale);
                println!(
                    "{}",
                    json!({"_tag":"Size","id":id,"width":width,"height":height})
                );
            }
        });
    let app_handle = app.handle();
    let spec = WindowSpec::from_app(format!("window-{id}"), app)
        .options(WindowOptions {
            visible: false,
            min_size: Some(minimum),
            ..Default::default()
        })
        .on_created(move |window| {
            window
                .with_raw_handle(|h| bark_desktop::window(id.into(), Some(h.as_raw())))
                .expect("native desktop window");
        });
    Secondary {
        app: app_handle,
        window: rune::open_window(spec),
    }
}
fn window_action(id: i32, cmd: &Value, app: &AppHandle<Tree>, window: &WindowHandle) {
    match cmd["op"].as_str() {
        Some("show") => {
            window.show();
            window.focus()
        }
        Some("showInactive") => window.show(),
        Some("hide") => window.hide(),
        Some("focusWindow" | "focusShell") => window.focus(),
        Some("frame") => {
            let rect = &cmd["rect"];
            let scale = window.placement().map_or(1., |p| p.scale);
            let n = |key: &str| rect[key].as_f64().unwrap_or_default();
            window.set_position((
                (n("x") * scale).round() as i32,
                (n("y") * scale).round() as i32,
            ));
            window.resize_instant((n("width") as f32, n("height") as f32));
        }
        Some("minimize") => app.minimize(),
        Some("maximize") => app.update(|_, tx| tx.toggle_maximized()),
        Some("fullscreen") => {
            let value = cmd["value"] == true;
            if window.placement().is_none_or(|p| p.full_screen != value) {
                app.update(|_, tx| tx.toggle_full_screen());
            }
            println!("{}", json!({"_tag":"FullScreen","id":id,"value":value}));
        }
        _ => (),
    }
}

struct Document {
    app: AppHandle<Tree>,
    window: WindowHandle,
    parent: usize,
    /// Where it is in its window (left, top, width and height), and the caption buttons it was last given.
    #[cfg(target_os = "windows")]
    rect: [f32; 4],
    #[cfg(target_os = "windows")]
    captions: Option<Captions>,
    /// It is the overlay, cut to what it shows of a dragged tab (`desktop_overlay::cut`).
    #[cfg(target_os = "windows")]
    cuts: bool,
}

thread_local! {
    static DOCUMENTS: RefCell<HashMap<i32,Document>> = RefCell::default();
    static MAIN: Cell<Option<i32>> = const { Cell::new(None) };
    static FRAME: Cell<Option<(f32,f32,f32,bool)>> = const { Cell::new(None) };
    static SHELL: std::cell::OnceCell<AppHandle<Tree>> = const {std::cell::OnceCell::new()};
}

/// The main window's place (`place.rs`): its file, where it was when last looked at, and what the file says.
#[cfg(target_os = "windows")]
#[derive(Default)]
struct Kept {
    file: Option<std::path::PathBuf>,
    now: Option<Place>,
    written: Option<Place>,
}
#[cfg(target_os = "windows")]
thread_local! { static KEPT: RefCell<Kept> = RefCell::default(); }

/// Opens the main window where it was last time, on a display that is still there.
#[cfg(target_os = "windows")]
pub(super) fn reopen(app: App<Tree>) -> App<Tree> {
    let Some(file) = std::env::var_os("BARK_WINDOW_FILE").map(std::path::PathBuf::from) else {
        return app;
    };
    let saved = Place::read(&file);
    KEPT.set(Kept {
        file: Some(file),
        now: saved,
        written: saved,
    });
    let Some(saved) = saved else { return app };
    let Some(([x, y, width, height], reached)) =
        bark_desktop::room(saved.x, saved.y, saved.width as i32)
    else {
        return app;
    };
    let place = saved.within(Room {
        x,
        y,
        width: width as u32,
        height: height as u32,
        reached,
    });
    app.window_options(WindowOptions {
        position: Some((place.x, place.y)),
        physical_size: Some((place.width, place.height)),
        ..WindowOptions::default()
    })
    .maximized(place.maximized)
}

/// Looks at where the main window is. Minimized or full screen it is nowhere to reopen, and keeps the last.
#[cfg(target_os = "windows")]
fn look_at_place() {
    let place = PRIMARY.with_borrow(|window| {
        window
            .as_ref()
            .and_then(WindowHandle::placement)
            .and_then(|at| Place::of(&at))
    });
    if place.is_some() {
        KEPT.with_borrow_mut(|kept| kept.now = place)
    }
}

/// Writes where the main window is for the next launch, when that is not what the file says already.
#[cfg(target_os = "windows")]
pub(super) fn keep_place() {
    look_at_place();
    KEPT.with_borrow_mut(|kept| {
        let (Some(file), Some(now)) = (&kept.file, kept.now) else {
            return;
        };
        if kept.written == Some(now) {
            return;
        }
        match now.write(file) {
            Ok(()) => kept.written = Some(now),
            Err(error) => eprintln!("Could not keep the window's place: {error}"),
        }
    })
}

#[cfg(target_os = "windows")]
thread_local! {
    /// The main window's caption buttons, while it has them.
    static CAPTIONS: Cell<Option<Captions>> = const { Cell::new(None) };
}
/// Gives each overlay over the main window's caption buttons what it draws of them, when that changed.
#[cfg(target_os = "windows")]
fn show_captions() {
    let Some((width, ..)) = FRAME.get() else { return };
    let captions = CAPTIONS.get();
    DOCUMENTS.with_borrow_mut(|docs| {
        for doc in docs.values_mut() {
            let now = captions.filter(|each| each.under(doc.rect, width));
            if doc.captions != now {
                doc.captions = now;
                doc.app.update(move |tree, tx| {
                    tx.instant();
                    tree.captions = now
                });
            }
        }
    })
}
/// The top of an overlay's empty space, where the title bar it covers would be: a drag there moves the window.
/// A click is still the overlay's (`press`), but as the button comes up, where the rest of a backdrop may
/// close the overlay as it goes down: until then it may yet be a drag. None on what does not cover the bar.
#[cfg(target_os = "windows")]
pub(super) fn title_strip(tree: &Tree, press: impl Fn(&mut Tree) + 'static) -> Option<rune::El> {
    let height = tree.captions?.height.min(REACH);
    Some(
        rune::col()
            .key("title-strip")
            .pin(Some(0.), Some(0.), Some(0.), None)
            .h(height)
            .on_press_tx(move |tree: &mut Tree, tx| {
                if !std::mem::take(&mut tree.window_moved) {
                    press(tree)
                }
                tx.live_only()
            })
            .on_drag(|tree: &mut Tree, drag, tx| {
                tx.live_only();
                let Some(captions) = tree.captions else { return };
                match drag.phase {
                    rune::Phase::Down => tree.window_moved = false,
                    rune::Phase::Move
                        if !tree.window_moved
                            && captions.moves(drag.start_y, (drag.dx, drag.dy)) =>
                    {
                        // Once: from here the pointer is Windows'.
                        tree.window_moved = true;
                        bark_desktop::move_window(tree.surface.into())
                    }
                    // As the button comes up: Windows maximizes nothing while the press has the mouse.
                    rune::Phase::Up
                        if drag.clicks == 2 && !tree.window_moved && !drag.cancelled() =>
                    {
                        bark_desktop::double_click_title()
                    }
                    _ => (),
                }
            }),
    )
}
/// The pointer came on to one of them, or left.
#[cfg(target_os = "windows")]
fn point_at_caption(pointed: Option<(bark_desktop::CaptionButton, bool)>) {
    let Some(captions) = CAPTIONS.get() else { return };
    let pointed = pointed.map(|(button, pressed)| {
        let button = match button {
            bark_desktop::CaptionButton::Minimize => Button::Minimize,
            bark_desktop::CaptionButton::Maximize => Button::Maximize,
            bark_desktop::CaptionButton::Close => Button::Close,
        };
        (button, pressed)
    });
    CAPTIONS.set(Some(Captions { pointed, ..captions }));
    show_captions()
}

pub(super) fn attach(window: &WindowHandle, app: AppHandle<Tree>) {
    window
        .with_raw_handle(|h| bark_desktop::attach(h.as_raw()))
        .expect("Rune window");
    PRIMARY.replace(Some(window.clone()));
    #[cfg(target_os = "windows")]
    bark_desktop::on_caption(point_at_caption);
    SHELL.with(|s| {
        s.get_or_init(|| app.clone());
    });
    #[cfg(feature = "chromium")]
    bark_chromium::desktop::install(move |work| {
        app.update_if(move |_, _| {
            work();
            false
        })
    });
}

fn size(id: i32, width: f32, height: f32) {
    println!(
        "{}",
        json!({"_tag":"Size","id":id,"width":width,"height":height})
    );
}
pub(super) fn frame(rt: &rune::Runtime<Tree>) {
    let (w, h) = rt.viewport;
    #[cfg(target_os = "windows")]
    let captions = {
        let height = rt
            .state
            .palette
            .get("caption-height")
            .and_then(|height| height.parse::<f32>().ok());
        let scale = rt.env.scale;
        let pixels = |points: f32| (points * scale).round() as i32;
        bark_desktop::caption(height.map(|height| {
            (
                3 * pixels(rune::Titlebar::CAPTION_BUTTON_WIDTH),
                pixels(height.min(REACH)),
            )
        }));
        height.map(|height| Captions {
            height,
            maximized: PRIMARY.with_borrow(|window| {
                window
                    .as_ref()
                    .and_then(WindowHandle::placement)
                    .is_some_and(|at| at.maximized)
            }),
            pointed: CAPTIONS.get().and_then(|each| each.pointed),
        })
    };
    if MOTION.replace(Some(rt.system_reduced_motion())) != Some(rt.system_reduced_motion()) {
        println!(
            "motion {}",
            if rt.system_reduced_motion() {
                "reduce"
            } else {
                "full"
            }
        );
    }
    let now = (w, h, rt.env.scale, rt.env.system_dark);
    let known = FRAME.replace(Some(now)) == Some(now);
    #[cfg(target_os = "windows")]
    if CAPTIONS.replace(captions) != captions || !known {
        show_captions()
    }
    if known {
        return;
    }
    // Each size it takes, so one minimized or full screen as Bark quits reopens as it was before.
    #[cfg(target_os = "windows")]
    look_at_place();

    println!(
        "appearance {}",
        if rt.env.system_dark { "Dark" } else { "Light" }
    );
    if let Some(id) = MAIN.get() {
        bark_desktop::scale(id.into(), rt.env.scale);
        size(id, w, h)
    }
}

fn shaped(role: Option<&str>) -> bool {
    cfg!(target_os = "linux") && matches!(role, Some("overlay" | "littleMenu" | "littlePrompt"))
}

fn document_spec(overlay: bool) -> AppSpec<Tree> {
    let mut spec = AppSpec::new("Bark", (1., 1.), Tree::default, view);
    #[cfg(target_os = "linux")]
    if overlay {
        spec.view = desktop_overlay::view;
    }
    if !overlay {
        // Child surfaces are opaque even without a compositing window manager.
        spec.view = |tree, cx| {
            // What a dragged tab shows over the page is cut out of its window (`desktop_overlay::cut`).
            #[cfg(target_os = "windows")]
            if desktop_overlay::carries(tree) {
                return desktop_overlay::view(tree, cx);
            }
            let root = view(tree, cx);
            let root = match (tree.tint("sheet"), tree.tint("sheet-end")) {
                (Some(start), Some(end)) => root.gradient(start, end),
                _ => root,
            };
            #[cfg(target_os = "windows")]
            if let Some(captions) = &tree.captions {
                let ink = tree
                    .intro
                    .as_ref()
                    .and_then(crate::intro::Scene::caption_ink)
                    .or_else(|| tree.palette_color("ink-text"))
                    .unwrap_or(rune::Color::WHITE);
                return root.child(captions.view(ink, cx.env().scale));
            }
            root
        };
    }
    spec.families = FAMILIES;
    spec.on_key = Some(unhandled_key);
    spec.poll = Some(|tree, now, tx| {
        let mut tick = false;
        if let Some(scene) = &mut tree.intro
            && scene.ticking
        {
            scene.advance(false, 0.);
            if scene.ticking {
                tx.wake_after(std::time::Duration::from_millis(16));
            }
            tick = true;
        }
        motion::poll(tree, now, tx) || tick
    });
    spec.setup = Some(|tree, wake| {
        tree.images = Some(ImageCache::new(wake));
        tree.grain = Some(backdrop::grain());
    });
    spec
}

/// Draws a document once more.
#[cfg(target_os = "windows")]
fn redraw(id: i32) {
    DOCUMENTS.with(|docs| {
        if let Ok(docs) = docs.try_borrow()
            && let Some(doc) = docs.get(&id)
        {
            doc.app.update(|_, _| ())
        }
    })
}

fn document(id: i32, role: Option<&str>) -> Document {
    let parent = bark_desktop::container();
    bark_desktop::register(id.into(), parent);
    let overlay = shaped(role);
    #[cfg(target_os = "windows")]
    let (cuts, carries) = (role == Some("overlay"), id == CARRY);
    #[cfg(target_os = "windows")]
    let (mut cut, mut trimmed) = (None, false);
    #[cfg_attr(not(target_os = "windows"), allow(unused_mut))]
    let mut spec = document_spec(overlay);
    #[cfg(target_os = "windows")]
    if carries {
        spec.view = desktop_overlay::view;
    }
    let mut cover = false;
    #[cfg(target_os = "linux")]
    let mut shape = Vec::new();
    let app = App::new(spec)
        .args(Vec::new())
        .init(move || Tree {
            surface: id,
            ..Default::default()
        })
        .font_smoothing(SMOOTHING)
        .compositor(metal::Metal::default())
        .on_focus(|tree, active, _| {
            if active {
                bark_desktop::page_active(tree.surface.into())
            }
        })
        .on_frame_drawn(move |rt| {
            #[cfg(target_os = "linux")]
            if overlay {
                let boxes = desktop_overlay::shape(rt);
                if shape != boxes {
                    bark_desktop::shape_overlay(parent, &boxes);
                    shape = boxes;
                }
            }
            #[cfg(target_os = "windows")]
            if cuts {
                let boxes = desktop_overlay::cut(rt, CARRIED.get().card.is_some());
                if cut != boxes {
                    // Windows cuts at once, and may still show the last frame: until the next, only what
                    // both frames draw is left in, or the sheet would show along the card's edges.
                    let docking = CARRIED.get().docking;
                    let last = cut
                        .as_deref()
                        .filter(|_| desktop_overlay::carries(&rt.state) && !docking);
                    bark_desktop::shape_overlay(parent, boxes.as_deref(), last);
                    trimmed = last.is_some();
                    if trimmed {
                        redraw(id)
                    }
                    cut = boxes;
                } else if trimmed {
                    bark_desktop::shape_overlay(parent, boxes.as_deref(), None);
                    trimmed = false;
                }
                // Drawn in the pane now, where the pointer had it a moment ago.
                let carried = CARRIED.get();
                if carried.docking {
                    CARRIED.set(Carried {
                        docking: false,
                        ..carried
                    });
                    float_card();
                }
            }
            // Drawn once for each page carried, whatever the pointer does with it.
            #[cfg(target_os = "windows")]
            if carries && rt.state.revision > 0 {
                bark_desktop::shape_overlay(parent, Some(&desktop_overlay::shape(rt)), None);
            }
            let shown = rt
                .state
                .intro
                .as_ref()
                .is_some_and(|s| s.phase == "Covering");
            if shown && !cover {
                println!("cover-drawn {id}")
            }
            cover = shown;
        });
    let handle = app.handle();
    #[cfg(target_os = "linux")]
    if overlay {
        let app = handle.clone();
        bark_desktop::overlay(parent, move |x, y, secondary| {
            app.update_if(move |tree, _| {
                desktop_overlay::outside_press(tree, x, y, secondary);
                false
            });
        });
    }
    let spec = WindowSpec::from_app(format!("surface-{id}"), app)
        .options(WindowOptions {
            borderless: true,
            transparent: false,
            min_size: Some((0., 0.)),
            visible: false,
            ..Default::default()
        })
        .on_created(move |w| {
            let child = w
                .with_raw_handle(|h| bark_desktop::adopt(parent, h.as_raw()))
                .expect("Rune document");
            bark_desktop::created(id.into(), child);
            w.show();
        });
    Document {
        app: handle,
        window: rune::open_window(spec),
        parent,
        #[cfg(target_os = "windows")]
        rect: [0.; 4],
        #[cfg(target_os = "windows")]
        captions: None,
        #[cfg(target_os = "windows")]
        cuts,
    }
}

/// The document of the page a dragged tab is carried as (`carry.rs`), which the shell knows nothing of: its
/// own ids count up from 1.
#[cfg(target_os = "windows")]
const CARRY: i32 = -1;
/// The page a dragged tab is carried as, on the pointer.
#[cfg(target_os = "windows")]
#[derive(Clone, Copy, Default)]
struct Carried {
    /// Where the pointer is in the main window, while it drags a tab.
    pointer: Option<[f32; 2]>,
    card: Option<Card>,
    /// What its window was last given to draw, and which picture.
    looks: Option<(u64, usize)>,
    /// It was let into a pane, where the overlay is yet to draw it.
    docking: bool,
}
#[cfg(target_os = "windows")]
thread_local! {
    static CARRIED: Cell<Carried> = Cell::default();
    /// The carried page's own picture, and how many there have been.
    static CARRIED_PICTURE: RefCell<(usize, Option<images::Source>)> = const { RefCell::new((0, None)) };
}
/// Keeps the picture of the carried page that came with the patch, if one did, before the overlay's tree
/// takes it. A card with none, or with another's to come, has none here either.
#[cfg(target_os = "windows")]
fn keep_picture(tree: &Tree, patch: &Patch) {
    let Some(item) = patch
        .put
        .iter()
        .find(|item| item.class(contract::cls::SPLIT_DROP_IMAGE))
    else {
        return;
    };
    let image = images::waits(item);
    let was = tree.nodes.get(&item.id);
    if image.is_some() || was.is_none_or(|was| was.attrs.get("src") != item.attrs.get("src")) {
        CARRIED_PICTURE.with_borrow_mut(|(count, kept)| {
            *count += 1;
            *kept = image;
        })
    }
}
/// The pointer dragging a tab moved, or let go: the page it is carried as follows here, without a word to
/// the shell and back.
#[cfg(target_os = "windows")]
pub(super) fn carry(pointer: Option<[f32; 2]>) {
    let mut carried = Carried {
        pointer,
        ..CARRIED.get()
    };
    if pointer.is_none() {
        (carried.card, carried.docking) = (None, false);
    }
    CARRIED.set(carried);
    float_card();
    let Some([x, y]) = pointer else { return };
    DOCUMENTS.with_borrow(|docs| {
        for doc in docs.values().filter(|doc| doc.cuts) {
            let [left, top, ..] = doc.rect;
            doc.app
                .update_if(move |tree, _| tree.follow_pointer([x - left, y - top]));
        }
    })
}
/// Puts the carried page's window under the pointer while that is over the page, and takes it away otherwise.
#[cfg(target_os = "windows")]
fn float_card() {
    let carried = CARRIED.get();
    if carried.docking {
        return;
    }
    let place = carried.card.zip(carried.pointer).and_then(|(card, [x, y])| {
        let [left, top, width, height] = DOCUMENTS
            .with_borrow(|docs| docs.values().find(|doc| doc.cuts).map(|doc| doc.rect))?;
        let point = [x - left, y - top];
        // The page's edges reach the window's (`drop_event`).
        let reach = 8.;
        let over = |at: f32, length: f32| (-reach..=length + reach).contains(&at);
        (over(point[0], width) && over(point[1], height)).then(|| {
            let [x, y, w, h] = card.window(point);
            [left + x, top + y, w, h].map(f64::from)
        })
    });
    bark_desktop::float(CARRY.into(), place);
}
/// The overlay was patched: what it carries now goes in its window, or stays there until the overlay has
/// drawn it in a pane.
#[cfg(target_os = "windows")]
fn hold_card(tree: &Tree) {
    let mut carried = CARRIED.get();
    let card = carried.pointer.and_then(|_| Card::of(tree));
    if carried.pointer.is_some() && card.is_some() != carried.card.is_some() {
        // The card changes windows, and what the overlay says with it: until it has drawn that, it shows
        // nothing, or the sheet would stand where the last frame's words and pane were.
        DOCUMENTS.with_borrow(|docs| {
            if let Some(doc) = docs.values().find(|doc| doc.cuts) {
                bark_desktop::shape_overlay(doc.parent, Some(&[]), None)
            }
        })
    }
    carried.docking = card.is_none() && carried.pointer.is_some() && (carried.card.is_some() || carried.docking);
    carried.card = card;
    let (count, picture) = CARRIED_PICTURE.with_borrow(Clone::clone);
    if let Some(card) = card
        && carried.looks != Some((card.looks, count))
        && let Some(picture) = crate::carry::picture(tree, picture.as_ref())
    {
        carried.looks = Some((card.looks, count));
        DOCUMENTS.with_borrow(|docs| {
            if let Some(doc) = docs.get(&CARRY) {
                // Nothing of the last page carried shows in place of this one.
                bark_desktop::shape_overlay(doc.parent, Some(&[]), None);
                doc.app.update(move |tree, tx| {
                    tx.instant();
                    tree.snapshot(picture)
                });
            }
        });
    }
    CARRIED.set(carried);
    float_card();
}

pub(super) fn patch(id: i32, patch: Patch, snapshot: bool) {
    DOCUMENTS.with_borrow(|docs| {
        if let Some(doc) = docs.get(&id) {
            #[cfg(target_os = "windows")]
            let (origin, cuts) = (doc.rect, doc.cuts);
            doc.app.update(move |tree, tx| {
                #[cfg(target_os = "windows")]
                if cuts {
                    keep_picture(tree, &patch)
                }
                if snapshot {
                    tree.snapshot(patch)
                } else {
                    tree.receive(patch)
                }
                // The shell placed the carried page where the pointer was when it last heard.
                #[cfg(target_os = "windows")]
                if cuts {
                    if let Some([x, y]) = CARRIED.get().pointer {
                        tree.follow_pointer([x - origin[0], y - origin[1]]);
                    }
                    hold_card(tree);
                }
                tree.follow_focus(tx);
            });
        }
    })
}

pub(super) fn command(line: &std::ffi::CStr, tx: &mut rune::Tx) {
    let Ok(cmd) = serde_json::from_slice::<Value>(line.to_bytes()) else {
        return;
    };
    if cmd.get("engine").is_some() {
        #[cfg(feature = "chromium")]
        bark_chromium::desktop::command(&cmd);
        return;
    }
    let id = cmd["id"].as_i64().unwrap_or_default() as i32;
    match cmd["op"].as_str().unwrap_or_default() {
        "shortcuts" => bark_desktop::shortcuts(id.into(), &cmd),
        "offerShortcut" => bark_desktop::offer(
            id.into(),
            cmd["key"].as_str().unwrap_or_default().to_string(),
            cmd["ms"].as_u64().unwrap_or_default(),
        ),
        "recordKeys" => bark_desktop::record(id.into(), cmd["value"] == true),
        "window" => {
            bark_desktop::shortcuts(id.into(), &cmd);
            if cmd["role"] != "main" {
                OTHERS.with_borrow_mut(|others| {
                    others.entry(id).or_insert_with(|| secondary(id, &cmd));
                });
                return;
            }
            MAIN.set(Some(id));
            bark_desktop::window(id.into(), None);
            if let Some((w, h, scale, _)) = FRAME.get() {
                bark_desktop::scale(id.into(), scale);
                size(id, w, h)
            }
            bark_desktop::activate(id.into());
        }
        "stack" => {
            if let Some(ids) = cmd["pages"].as_array() {
                bark_desktop::stack(id.into(), ids.iter().filter_map(Value::as_i64).collect());
            }
        }
        "surface" => DOCUMENTS.with_borrow_mut(|docs| {
            docs.entry(id)
                .or_insert_with(|| document(id, cmd["role"].as_str()));
            // Ready before the first drag, which would wait for its window otherwise.
            #[cfg(target_os = "windows")]
            if cmd["role"] == "overlay" {
                docs.entry(CARRY).or_insert_with(|| document(CARRY, None));
            }
        }),
        "dispose" => DOCUMENTS.with_borrow_mut(|docs| {
            if let Some(doc) = docs.remove(&id) {
                doc.window.close();
                bark_desktop::remove(id.into(), doc.parent);
            }
        }),
        "bounds" | "visible" => {
            #[cfg(target_os = "windows")]
            if cmd["op"] == "bounds" {
                DOCUMENTS.with_borrow_mut(|docs| {
                    if let Some(doc) = docs.get_mut(&id) {
                        doc.rect = ["x", "y", "width", "height"]
                            .map(|key| cmd["rect"][key].as_f64().unwrap_or_default() as f32);
                    }
                });
                show_captions()
            }
            bark_desktop::change(id.into(), &cmd)
        }
        "control" if cmd["action"] == "hitTest" => bark_desktop::change(id.into(), &cmd),
        "control" => DOCUMENTS.with_borrow(|docs| {
            if let Some(doc) = docs.get(&id) {
                let (Some(action), Some(data)) = (cmd["action"].as_str(), cmd["data"].as_str())
                else {
                    return;
                };
                if matches!(action, "focus" | "select") {
                    bark_desktop::focus(id.into())
                }
                let (action, data) = (action.to_owned(), data.to_owned());
                doc.app
                    .update(move |tree, tx| tree.control(tx, &action, &data));
            }
        }),
        "focus" => bark_desktop::focus(id.into()),
        "focusWindow" | "focusShell" | "show" | "showInactive" | "hide" | "frame" | "minimize"
        | "maximize" | "fullscreen" => {
            if MAIN.get() == Some(id) {
                PRIMARY.with_borrow(|w| {
                    SHELL.with(|s| {
                        if let (Some(w), Some(app)) = (w, s.get()) {
                            window_action(id, &cmd, app, w)
                        }
                    })
                })
            } else {
                OTHERS.with_borrow(|others| {
                    if let Some(other) = others.get(&id) {
                        window_action(id, &cmd, &other.app, &other.window)
                    }
                })
            }
        }
        "close" if MAIN.get() != Some(id) => {
            if let Some(other) = OTHERS.with_borrow_mut(|others| others.remove(&id)) {
                bark_desktop::detach(id.into());
                other.window.close()
            }
        }
        "picture" | "thumbnail" | "pixels" | "clipboardPng" => desktop_images::handle(cmd, tx),
        "dockProgress" => PRIMARY.with_borrow(|main| {
            if let Some(window) = main {
                let progress = if cmd["shown"] == true {
                    rune::TaskbarProgress::Busy
                } else {
                    rune::TaskbarProgress::None
                };
                window.set_taskbar(rune::Taskbar::new().progress(progress))
            }
        }),
        "clipboard" => {
            if let Some(text) = cmd["value"].as_str() {
                tx.copy(text)
            }
        }
        "terminate" if cmd["value"] == true => quit(tx),
        "close" if MAIN.get() == Some(id) => quit(tx),
        _ => {
            if let Some(serial) = cmd["serial"].as_i64() {
                println!(
                    "{}",
                    json!({"_tag":"Result","id":serial,"value":null,"error":"Unavailable desktop operation"})
                );
            }
        }
    }
}

fn quit(tx: &mut rune::Tx) {
    #[cfg(target_os = "windows")]
    keep_place();
    tx.quit()
}

pub(super) fn activate_main() {
    if let Some(id) = MAIN.get() {
        bark_desktop::activate(id.into())
    }
}
