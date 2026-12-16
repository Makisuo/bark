use raw_window_handle::RawWindowHandle;
use std::cell::OnceCell;
use x11rb::{
    COPY_FROM_PARENT, connection::Connection, protocol::xproto::*, rust_connection::RustConnection,
};

thread_local! {static DISPLAY: OnceCell<(RustConnection,u32)> = const { OnceCell::new() };}
pub fn handle(raw: RawWindowHandle) -> usize {
    match raw {
        RawWindowHandle::Xlib(h) => h.window as usize,
        RawWindowHandle::Xcb(h) => h.window.get() as usize,
        _ => panic!("Chromium needs an X11 or XWayland window"),
    }
}
pub fn root() -> usize {
    display(|_, id| id as usize)
}
pub fn reparent(child: usize, parent: usize) {
    display(|c, _| {
        if let Ok(cookie) = c.reparent_window(child as u32, parent as u32, 0, 0) {
            let _ = cookie.check();
        }
    })
}
pub fn attach(raw: RawWindowHandle) {
    let id = handle(raw) as u32;
    DISPLAY.with(|d| {
        d.get_or_init(|| (x11rb::connect(None).expect("X11 display").0, id));
    });
}
fn display<T>(f: impl FnOnce(&RustConnection, u32) -> T) -> T {
    DISPLAY.with(|d| {
        let (c, parent) = d.get().expect("Rune window");
        let out = f(c, *parent);
        let _ = c.flush();
        out
    })
}
pub fn container() -> usize {
    display(|c, parent| {
        let id = c.generate_id().expect("XID");
        c.create_window(
            0,
            id,
            parent,
            0,
            0,
            1,
            1,
            0,
            WindowClass::INPUT_OUTPUT,
            COPY_FROM_PARENT,
            &CreateWindowAux::default(),
        )
        .expect("create page")
        .check()
        .expect("X11 page parent");
        id as usize
    })
}
pub fn hide(id: usize) {
    display(|c, _| {
        let _ = c.unmap_window(id as u32);
    })
}
pub fn destroy(id: usize) {
    display(|c, _| {
        let _ = c.destroy_window(id as u32);
    })
}
pub fn place(parent: usize, child: usize, [x, y, w, h]: [i32; 4], offset: i32, width: i32) {
    display(|c, _| {
        let size = ConfigureWindowAux::new().width(w as u32).height(h as u32);
        let _ = c.configure_window(child as u32, &size.clone().x(-offset).width(width as u32));
        let _ = c.configure_window(parent as u32, &size.x(x).y(y).stack_mode(StackMode::ABOVE));
        let _ = c.map_window(parent as u32);
    })
}
pub fn adopt(parent: usize, handle: RawWindowHandle) -> usize {
    let id = match handle {
        RawWindowHandle::Xlib(h) => h.window as u32,
        RawWindowHandle::Xcb(h) => h.window.get(),
        _ => panic!("expected X11"),
    };
    display(|c, _| {
        c.reparent_window(id, parent as u32, 0, 0)
            .expect("reparent")
            .check()
            .expect("Rune child");
        let _ = c.map_window(id);
    });
    id as usize
}

pub fn focus(id: usize) {
    display(|c, _| {
        let _ = c.set_input_focus(InputFocus::PARENT, id as u32, x11rb::CURRENT_TIME);
    })
}

pub fn open_link(url: &str) {
    let url = url.to_owned();
    std::thread::spawn(move || {
        let _ = std::process::Command::new("/usr/bin/gio")
            .args(["open", "--", &url])
            .status();
    });
}
