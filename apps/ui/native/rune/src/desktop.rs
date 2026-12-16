//! The native desktop side of ChromeTransport. Page commands are routed by
//! engine tag before looking at window or document IDs.
use super::*;
use rune::{AppHandle, WindowHandle, WindowSpec};
use serde_json::Value;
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
}

thread_local! {
    static DOCUMENTS: RefCell<HashMap<i32,Document>> = RefCell::default();
    static MAIN: Cell<Option<i32>> = const { Cell::new(None) };
    static FRAME: Cell<Option<(f32,f32,f32,bool)>> = const { Cell::new(None) };
    static SHELL: std::cell::OnceCell<AppHandle<Tree>> = const {std::cell::OnceCell::new()};
}

pub(super) fn attach(window: &WindowHandle, app: AppHandle<Tree>) {
    window
        .with_raw_handle(|h| bark_desktop::attach(h.as_raw()))
        .expect("Rune window");
    PRIMARY.replace(Some(window.clone()));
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
    if MOTION.replace(Some(rt.system_reduced_motion())) != Some(rt.system_reduced_motion()) {
        println!(
            "motion {}",
            if rt.system_reduced_motion() {
                "reduce"
            } else {
                "normal"
            }
        );
    }
    let now = (w, h, rt.env.scale, rt.env.system_dark);
    if FRAME.replace(Some(now)) == Some(now) {
        return;
    }

    println!(
        "appearance {}",
        if rt.env.system_dark { "Dark" } else { "Light" }
    );
    if let Some(id) = MAIN.get() {
        bark_desktop::scale(id.into(), rt.env.scale);
        size(id, w, h)
    }
}

fn document(id: i32) -> Document {
    let parent = bark_desktop::container();
    bark_desktop::register(id.into(), parent);
    let mut spec = AppSpec::new("Bark", (1., 1.), Tree::default, |tree, cx| {
        // Child surfaces are opaque even without a compositing window manager.
        let root = view(tree, cx);
        match (tree.tint("sheet"), tree.tint("sheet-end")) {
            (Some(start), Some(end)) => root.gradient(start, end),
            _ => root,
        }
    });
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
    let mut cover = false;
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
    }
}

pub(super) fn patch(id: i32, patch: Patch, snapshot: bool) {
    DOCUMENTS.with_borrow(|docs| {
        if let Some(doc) = docs.get(&id) {
            doc.app.update(move |tree, tx| {
                if snapshot {
                    tree.snapshot(patch)
                } else {
                    tree.receive(patch)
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
            docs.entry(id).or_insert_with(|| document(id));
        }),
        "dispose" => DOCUMENTS.with_borrow_mut(|docs| {
            if let Some(doc) = docs.remove(&id) {
                doc.window.close();
                bark_desktop::remove(id.into(), doc.parent);
            }
        }),
        "bounds" | "visible" => bark_desktop::change(id.into(), &cmd),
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
        "focusWindow" | "focusShell" | "show" | "showInactive" | "frame" | "minimize"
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
        "terminate" if cmd["value"] == true => tx.quit(),
        "close" if MAIN.get() == Some(id) => tx.quit(),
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

pub(super) fn activate_main() {
    if let Some(id) = MAIN.get() {
        bark_desktop::activate(id.into())
    }
}
