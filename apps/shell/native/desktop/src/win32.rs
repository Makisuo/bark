use raw_window_handle::RawWindowHandle;
use std::{
    cell::{Cell, RefCell},
    collections::HashMap,
    rc::Rc,
    sync::OnceLock,
};
use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM};
use windows_sys::Win32::Graphics::Gdi::{
    COLOR_WINDOW, GetMonitorInfoW, MONITOR_DEFAULTTONEAREST, MONITORINFO, MonitorFromWindow,
};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    GetKeyState, VK_CONTROL, VK_LWIN, VK_MENU, VK_RWIN, VK_SHIFT,
};
use windows_sys::Win32::UI::WindowsAndMessaging::*;
thread_local! {static PRESS: RefCell<Option<crate::Press>> = const { RefCell::new(None) };}
/// Hooks the mouse messages of the main window's thread, which is Rune's and CEF's: Chromium's windows
/// for its pages are made on it, inside each page's container.
pub fn on_press(heard: crate::Press) -> bool {
    PRESS.set(Some(heard));
    // SAFETY: a thread hook of this module's own thread, which stays for the app's life.
    unsafe {
        let thread = GetWindowThreadProcessId(PARENT.get() as _, std::ptr::null_mut());
        !SetWindowsHookExW(WH_MOUSE, Some(pressed), std::ptr::null_mut(), thread).is_null()
    }
}
unsafe extern "system" fn pressed(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code == HC_ACTION as i32 && matches!(wparam as u32, WM_LBUTTONDOWN | WM_MBUTTONDOWN) {
        // SAFETY: for HC_ACTION, a WH_MOUSE hook's lparam is the message's MOUSEHOOKSTRUCT.
        let window = unsafe { (*(lparam as *const MOUSEHOOKSTRUCT)).hwnd };
        // SAFETY: reads the key state of this thread's message, which the hook runs on.
        let held = |key: u16| unsafe { GetKeyState(key as i32) } < 0;
        let keys = crate::PressKeys {
            shift: held(VK_SHIFT),
            alt: held(VK_MENU),
            meta: held(VK_LWIN) || held(VK_RWIN),
            ctrl: held(VK_CONTROL),
        };
        let mut chain = Vec::new();
        let mut at = window;
        while !at.is_null() && chain.len() < 64 && !chain.contains(&(at as usize)) {
            chain.push(at as usize);
            // SAFETY: any window handle may be asked for its parent; a gone one gives null.
            at = unsafe { GetAncestor(at, GA_PARENT) };
        }
        PRESS.with_borrow(|heard| {
            if let Some(heard) = heard {
                heard(&chain, keys)
            }
        });
    }
    // SAFETY: passes the message on to the thread's other hooks, as every hook must.
    unsafe { CallNextHookEx(std::ptr::null_mut(), code, wparam, lparam) }
}
thread_local! {static PARENT:Cell<isize>=const {Cell::new(0)};}
pub fn attach(handle: RawWindowHandle) {
    let RawWindowHandle::Win32(win) = handle else {
        panic!("expected HWND")
    };
    PARENT.set(win.hwnd.get());
}
pub fn container() -> usize {
    // SAFETY: the parent belongs to the current Rune thread. STATIC is a system class.
    unsafe {
        CreateWindowExW(
            0,
            windows_sys::w!("STATIC"),
            std::ptr::null(),
            WS_CHILD | WS_CLIPCHILDREN | WS_CLIPSIBLINGS,
            0,
            0,
            1,
            1,
            PARENT.get() as _,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null(),
        ) as usize
    }
}
pub fn hide(id: usize) {
    // SAFETY: the desktop owns this child until destroy.
    unsafe {
        ShowWindow(id as _, SW_HIDE);
    }
}
pub fn destroy(id: usize) {
    // SAFETY: called once on the thread that created this HWND.
    unsafe {
        DestroyWindow(id as _);
    }
}
pub fn place(parent: usize, child: usize, x: i32, y: i32, w: i32, h: i32) {
    // SAFETY: the CEF child and its container live on the Rune thread.
    unsafe {
        SetWindowPos(child as _, HWND_TOP, 0, 0, w, h, SWP_NOACTIVATE);
        SetWindowPos(
            parent as _,
            HWND_TOP,
            x,
            y,
            w,
            h,
            SWP_NOACTIVATE | SWP_SHOWWINDOW,
        );
    }
}
pub fn adopt(parent: usize, handle: RawWindowHandle) -> usize {
    let RawWindowHandle::Win32(win) = handle else {
        panic!("expected HWND")
    };
    let child = win.hwnd.get() as _;
    // SAFETY: both windows were created on this UI thread. SetParent does not change window styles.
    unsafe {
        let style = GetWindowLongW(child, GWL_STYLE) as u32;
        SetWindowLongW(child, GWL_STYLE, ((style & !WS_POPUP) | WS_CHILD) as i32);
        SetParent(child, parent as _);
        ShowWindow(child, SW_SHOWNOACTIVATE);
    }
    child as usize
}

pub fn focus(id: usize) {
    unsafe {
        windows_sys::Win32::UI::Input::KeyboardAndMouse::SetFocus(id as _);
    }
}

pub fn root() -> usize {
    PARENT.get() as usize
}
pub fn handle(raw: RawWindowHandle) -> usize {
    let RawWindowHandle::Win32(win) = raw else {
        panic!("expected HWND")
    };
    win.hwnd.get() as usize
}
pub fn reparent(child: usize, parent: usize) {
    // SAFETY: both HWNDs belong to Rune's UI thread. The container is already WS_CHILD.
    unsafe {
        SetParent(child as _, parent as _);
    }
}

pub fn open_link(url: &str) {
    let wide: Vec<_> = url.encode_utf16().chain([0]).collect();
    // SAFETY: the approved scheme is a NUL-terminated UTF-16 string for the duration of this call.
    unsafe {
        windows_sys::Win32::UI::Shell::ShellExecuteW(
            PARENT.get() as _,
            windows_sys::w!("open"),
            wide.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            SW_SHOWNORMAL,
        );
    }
}

/// A page's own window (`popups.rs` in bark-chromium): top level, owned by the main window, and filled by
/// its one child, CEF's browser. Its close button is the page's to answer (`closed`): the window goes when
/// the page gives it back (`popup_close`).
struct Popup {
    closed: Rc<dyn Fn()>,
    /// The style and place it had before it filled the screen.
    restore: Option<(i32, RECT)>,
}
thread_local! { static POPUPS: RefCell<HashMap<usize, Popup>> = RefCell::default(); }
/// Asks a popup to fill itself once a child it was just given is whole.
const FILL: u32 = WM_APP + 1;
const NO_RECT: RECT = RECT {
    left: 0,
    top: 0,
    right: 0,
    bottom: 0,
};

fn fill(window: HWND) {
    let mut rect = NO_RECT;
    // SAFETY: a popup window of this thread's, and its child, which CEF made in it.
    unsafe {
        GetClientRect(window, &mut rect);
        let child = GetWindow(window, GW_CHILD);
        if !child.is_null() {
            SetWindowPos(
                child,
                std::ptr::null_mut(),
                0,
                0,
                rect.right,
                rect.bottom,
                SWP_NOZORDER | SWP_NOACTIVATE,
            );
        }
    }
}

unsafe extern "system" fn popup_proc(
    window: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    match message {
        WM_SIZE | FILL => {
            fill(window);
            0
        }
        WM_PARENTNOTIFY if (wparam & 0xffff) as u32 == WM_CREATE => {
            // SAFETY: a window of this thread's. The child is whole once this message is handled.
            unsafe { PostMessageW(window, FILL, 0, 0) };
            0
        }
        WM_CLOSE => {
            // Not borrowed while it runs: the page may give the window back at once.
            let closed = POPUPS.with_borrow(|popups| {
                popups
                    .get(&(window as usize))
                    .map(|popup| popup.closed.clone())
            });
            match closed {
                Some(closed) => closed(),
                // SAFETY: a window of this thread's that no page holds any more.
                None => unsafe {
                    DestroyWindow(window);
                },
            }
            0
        }
        WM_DESTROY => {
            POPUPS.with_borrow_mut(|popups| popups.remove(&(window as usize)));
            0
        }
        // SAFETY: the default handling, for a window of this thread's.
        _ => unsafe { DefWindowProcW(window, message, wparam, lparam) },
    }
}

/// Makes a page's own window of `width` by `height` points beside the main one, and gives it, or 0 when
/// Windows will not. `closed` is called when its close button is pressed.
pub fn popup(width: f64, height: f64, closed: impl Fn() + 'static) -> usize {
    static CLASS: OnceLock<u16> = OnceLock::new();
    let class = windows_sys::w!("BarkPopup");
    // SAFETY: a class of this module's own, registered once, with a procedure that lives for the program;
    // the window is made and kept on the Rune thread, whose loop dispatches its messages.
    unsafe {
        let instance =
            windows_sys::Win32::System::LibraryLoader::GetModuleHandleW(std::ptr::null());
        let atom = *CLASS.get_or_init(|| {
            RegisterClassExW(&WNDCLASSEXW {
                cbSize: size_of::<WNDCLASSEXW>() as u32,
                style: CS_HREDRAW | CS_VREDRAW,
                lpfnWndProc: Some(popup_proc),
                cbClsExtra: 0,
                cbWndExtra: 0,
                hInstance: instance,
                hIcon: std::ptr::null_mut(),
                hCursor: LoadCursorW(std::ptr::null_mut(), IDC_ARROW),
                hbrBackground: (COLOR_WINDOW + 1) as usize as _,
                lpszMenuName: std::ptr::null(),
                lpszClassName: class,
                hIconSm: std::ptr::null_mut(),
            })
        });
        if atom == 0 {
            return 0;
        }
        let dpi = windows_sys::Win32::UI::HiDpi::GetDpiForWindow(PARENT.get() as _);
        let scale = if dpi == 0 { 1. } else { f64::from(dpi) / 96. };
        let mut rect = RECT {
            left: 0,
            top: 0,
            right: (width * scale) as i32,
            bottom: (height * scale) as i32,
        };
        AdjustWindowRectEx(&mut rect, WS_OVERLAPPEDWINDOW, 0, 0);
        let window = CreateWindowExW(
            0,
            class,
            windows_sys::w!("Bark"),
            WS_OVERLAPPEDWINDOW | WS_CLIPCHILDREN,
            CW_USEDEFAULT,
            CW_USEDEFAULT,
            rect.right - rect.left,
            rect.bottom - rect.top,
            PARENT.get() as _,
            std::ptr::null_mut(),
            instance,
            std::ptr::null(),
        );
        if window.is_null() {
            return 0;
        }
        POPUPS.with_borrow_mut(|popups| {
            popups.insert(
                window as usize,
                Popup {
                    closed: Rc::new(closed),
                    restore: None,
                },
            )
        });
        ShowWindow(window, SW_SHOWNORMAL);
        window as usize
    }
}

/// Names a page's own window.
pub fn popup_title(window: usize, title: &str) {
    let wide: Vec<u16> = title.encode_utf16().chain([0]).collect();
    // SAFETY: a popup window of this thread's, and a NUL-terminated string that lives through the call.
    unsafe {
        SetWindowTextW(window as _, wide.as_ptr());
    }
}

/// A page's own window fills its screen, for an element the page shows full screen, or goes back.
pub fn popup_fullscreen(window: usize, value: bool) {
    let handle = window as HWND;
    POPUPS.with_borrow_mut(|popups| {
        let Some(popup) = popups.get_mut(&window) else {
            return;
        };
        // SAFETY: a popup window of this thread's. Its procedure borrows nothing of `POPUPS` on these calls.
        unsafe {
            if value && popup.restore.is_none() {
                let mut placed = NO_RECT;
                GetWindowRect(handle, &mut placed);
                let style = GetWindowLongW(handle, GWL_STYLE);
                popup.restore = Some((style, placed));
                let mut monitor = MONITORINFO {
                    cbSize: size_of::<MONITORINFO>() as u32,
                    rcMonitor: placed,
                    rcWork: placed,
                    dwFlags: 0,
                };
                GetMonitorInfoW(
                    MonitorFromWindow(handle, MONITOR_DEFAULTTONEAREST),
                    &mut monitor,
                );
                let area = monitor.rcMonitor;
                let style = (style as u32 & !WS_OVERLAPPEDWINDOW) | WS_POPUP;
                SetWindowLongW(handle, GWL_STYLE, style as i32);
                SetWindowPos(
                    handle,
                    HWND_TOP,
                    area.left,
                    area.top,
                    area.right - area.left,
                    area.bottom - area.top,
                    SWP_FRAMECHANGED,
                );
            } else if !value && let Some((style, placed)) = popup.restore.take() {
                SetWindowLongW(handle, GWL_STYLE, style);
                SetWindowPos(
                    handle,
                    std::ptr::null_mut(),
                    placed.left,
                    placed.top,
                    placed.right - placed.left,
                    placed.bottom - placed.top,
                    SWP_NOZORDER | SWP_FRAMECHANGED,
                );
            }
        }
    });
}

/// Closes a page's own window, which its page gave back.
pub fn popup_close(window: usize) {
    // SAFETY: a window of this thread's, destroyed once: its entry goes with it (`WM_DESTROY`).
    unsafe {
        if IsWindow(window as _) != 0 {
            DestroyWindow(window as _);
        }
    }
}
