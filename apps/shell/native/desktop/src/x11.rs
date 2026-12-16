use raw_window_handle::RawWindowHandle;
use std::cell::OnceCell;
use x11rb::{
    COPY_FROM_PARENT,
    connection::Connection,
    protocol::{Event, xinput, xproto::*},
    rust_connection::RustConnection,
};

thread_local! {static DISPLAY: OnceCell<(RustConnection,u32)> = const { OnceCell::new() };}
thread_local! {static PRESS: std::cell::RefCell<Option<crate::Press>> = const { std::cell::RefCell::new(None) };}
/// Asks the X server for every press of a mouse button as it happens (XInput 2's raw events on the root,
/// which come whoever has the pointer grabbed): Chromium's windows take the presses on its pages
/// themselves, on a connection of their own. False on a server without XInput 2.1.
pub fn on_press(heard: crate::Press) -> bool {
    PRESS.set(Some(heard));
    display(|c, _| {
        let root = c.setup().roots[0].root;
        let ready = xinput::xi_query_version(c, 2, 2)
            .ok()
            .and_then(|cookie| cookie.reply().ok())
            .is_some_and(|version| (version.major_version, version.minor_version) >= (2, 1));
        if !ready {
            return false;
        }
        let mask = xinput::EventMask {
            deviceid: xinput::Device::ALL_MASTER.into(),
            mask: vec![xinput::XIEventMask::RAW_BUTTON_PRESS],
        };
        xinput::xi_select_events(c, root, &[mask]).is_ok()
    })
}
/// Says each press of the left or middle button since it last looked: on the window under the pointer
/// and each that holds it, innermost first, with the keys held.
pub fn poll_presses() {
    let Some(presses) = DISPLAY.with(|d| {
        let (c, _) = d.get()?;
        let mut presses = Vec::new();
        while let Ok(Some(event)) = c.poll_for_event() {
            let Event::XinputRawButtonPress(press) = event else {
                continue;
            };
            if !matches!(press.detail, 1 | 2) {
                continue;
            }
            let mut chain = Vec::new();
            let mut at = c.setup().roots[0].root;
            let mut mask = KeyButMask::default();
            while let Some(reply) = c
                .query_pointer(at)
                .ok()
                .and_then(|cookie| cookie.reply().ok())
            {
                mask = reply.mask;
                if reply.child == x11rb::NONE || chain.len() >= 64 {
                    break;
                }
                chain.push(reply.child as usize);
                at = reply.child;
            }
            chain.reverse();
            let keys = crate::PressKeys {
                shift: mask.contains(KeyButMask::SHIFT),
                alt: mask.contains(KeyButMask::MOD1),
                meta: mask.contains(KeyButMask::MOD4),
                ctrl: mask.contains(KeyButMask::CONTROL),
            };
            presses.push((chain, keys));
        }
        Some(presses)
    }) else {
        return;
    };
    PRESS.with_borrow(|heard| {
        if let Some(heard) = heard {
            for (chain, keys) in &presses {
                heard(chain, *keys)
            }
        }
    })
}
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
pub fn place(parent: usize, child: usize, x: i32, y: i32, w: i32, h: i32) {
    display(|c, _| {
        let size = ConfigureWindowAux::new().width(w as u32).height(h as u32);
        let _ = c.configure_window(child as u32, &size);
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
