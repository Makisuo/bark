use raw_window_handle::RawWindowHandle;
use std::{
    cell::{Cell, RefCell},
    collections::HashMap,
    rc::Rc,
    sync::OnceLock,
};
use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM};
use windows_sys::Win32::Graphics::Gdi::{
    COLOR_WINDOW, GetMonitorInfoW, MONITOR_DEFAULTTONEAREST, MONITOR_DEFAULTTONULL,
    MONITOR_DEFAULTTOPRIMARY, MONITORINFO, MonitorFromRect, MonitorFromWindow,
};
use windows_sys::Win32::UI::HiDpi::{
    DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2, SetThreadDpiAwarenessContext,
};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    GetKeyState, ReleaseCapture, VK_CONTROL, VK_LWIN, VK_MENU, VK_RWIN, VK_SHIFT,
};
use windows_sys::Win32::UI::WindowsAndMessaging::*;
use windows_sys::Win32::Foundation::POINT;
use windows_sys::Win32::Graphics::Gdi::{
    ClientToScreen, CombineRgn, CreateRectRgn, DeleteObject, HRGN, RGN_AND, RGN_OR, ScreenToClient, SetWindowRgn,
};
use windows_sys::Win32::UI::Controls::WM_MOUSELEAVE;
use windows_sys::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass};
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
/// The region the boxes (left, top, width and height, in pixels) cover together. The caller owns it.
fn region(boxes: &[[i32; 4]]) -> HRGN {
    // SAFETY: regions made here; each box's is freed once it is in the whole.
    unsafe {
        let whole = CreateRectRgn(0, 0, 0, 0);
        for &[x, y, w, h] in boxes {
            let part = CreateRectRgn(x, y, x + w, y + h);
            CombineRgn(whole, whole, part, RGN_OR);
            DeleteObject(part);
        }
        whole
    }
}
/// Cuts the overlay in the container `parent` to the boxes, in its own pixels: its window is opaque, and
/// the pages show live everywhere else. `None` is the whole of it. With `last`, only what is in those boxes
/// too.
pub fn shape_overlay(parent: usize, boxes: Option<&[[i32; 4]]>, last: Option<&[[i32; 4]]>) {
    let shape = boxes.map_or(std::ptr::null_mut(), region);
    if let Some(last) = last.filter(|_| !shape.is_null()) {
        let last = region(last);
        // SAFETY: two regions made here, of which one is done with.
        unsafe {
            CombineRgn(shape, shape, last, RGN_AND);
            DeleteObject(last);
        }
    }
    // SAFETY: a container of this thread's. The system owns the region once it has taken it.
    unsafe {
        if SetWindowRgn(parent as _, shape, 1) == 0 && !shape.is_null() {
            DeleteObject(shape);
        }
    }
}
/// The caption buttons' room at the main window's top right, and who hears of the pointer on them.
type Heard = Rc<dyn Fn(Option<(crate::CaptionButton, bool)>)>;
thread_local! {
    static CAPTION: Cell<Option<(i32, i32)>> = const { Cell::new(None) };
    static ON_CAPTION: RefCell<Option<Heard>> = const { RefCell::new(None) };
}
pub fn caption(room: Option<(i32, i32)>) {
    CAPTION.set(room)
}
pub fn on_caption(heard: Box<dyn Fn(Option<(crate::CaptionButton, bool)>)>) {
    ON_CAPTION.set(Some(Rc::from(heard)));
    // SAFETY: the main window is this thread's, and the procedure takes itself off as it goes.
    unsafe {
        SetWindowSubclass(PARENT.get() as _, Some(captioned), CAPTIONED, 0);
    }
}
/// Two halves of a mouse message's point.
fn lparam_of(point: POINT) -> LPARAM {
    ((point.y as u16 as u32) << 16 | point.x as u16 as u32) as LPARAM
}
pub fn toggle_maximized() {
    let main = PARENT.get() as HWND;
    // SAFETY: a live window of this thread's.
    unsafe {
        let command = if IsZoomed(main) != 0 { SC_RESTORE } else { SC_MAXIMIZE };
        PostMessageW(main, WM_SYSCOMMAND, command as WPARAM, 0);
    }
}
pub fn move_window(pressed: Option<usize>) {
    // SAFETY: windows of this thread's, on it.
    unsafe {
        let mut at = POINT { x: 0, y: 0 };
        GetCursorPos(&mut at);
        // The press is the overlay's. Windows' move takes its release, so it is given one first.
        ReleaseCapture();
        if let Some(child) = pressed {
            let mut in_child = at;
            ScreenToClient(child as _, &mut in_child);
            PostMessageW(child as _, WM_LBUTTONUP, 0, lparam_of(in_child));
        }
        // Posted, as the move keeps the thread until the button is up: it runs from the message loop, not
        // from the overlay's own handling of the drag.
        let main = PARENT.get() as HWND;
        PostMessageW(main, WM_NCLBUTTONDOWN, HTCAPTION as WPARAM, lparam_of(at));
    }
}
const CAPTIONED: usize = 0x424B_4331;
const OVER_CAPTION: usize = 0x424B_4332;
/// Whether the point is in the `room` left of and under `corner`, the window's top right.
fn in_room(point: (i32, i32), corner: (i32, i32), room: (i32, i32)) -> bool {
    (corner.0 - room.0..corner.0).contains(&point.0)
        && (corner.1..corner.1 + room.1).contains(&point.1)
}
/// The screen point a mouse message carries, each half signed: a display may be left of the main one.
fn point_of(lparam: LPARAM) -> (i32, i32) {
    (
        i32::from(lparam as u16 as i16),
        i32::from((lparam >> 16) as u16 as i16),
    )
}
/// An overlay's window: over the main window's caption buttons it is not there for the pointer, which goes on
/// to the window under it, the main one, as Windows passes it on within a thread.
unsafe extern "system" fn over_caption(
    window: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    _: usize,
    _: usize,
) -> LRESULT {
    // SAFETY: queries on live windows of this thread's, and every other message passed on.
    unsafe {
        if message == WM_NCHITTEST
            && let Some(room) = CAPTION.get()
        {
            let main = PARENT.get() as HWND;
            let mut client = NO_RECT;
            GetClientRect(main, &mut client);
            let mut corner = POINT {
                x: client.right,
                y: 0,
            };
            ClientToScreen(main, &mut corner);
            if GetAncestor(window, GA_ROOT) == main
                && in_room(point_of(lparam), (corner.x, corner.y), room)
            {
                return HTTRANSPARENT as LRESULT;
            }
        }
        if message == WM_NCDESTROY {
            RemoveWindowSubclass(window, Some(over_caption), OVER_CAPTION);
        }
        DefSubclassProc(window, message, wparam, lparam)
    }
}
/// The main window: says which caption button the pointer is on as Windows tells it, and changes nothing.
unsafe extern "system" fn captioned(
    window: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    _: usize,
    _: usize,
) -> LRESULT {
    let button = match wparam as u32 {
        HTMINBUTTON => Some(crate::CaptionButton::Minimize),
        HTMAXBUTTON => Some(crate::CaptionButton::Maximize),
        HTCLOSE => Some(crate::CaptionButton::Close),
        _ => None,
    };
    let now = match message {
        WM_NCMOUSEMOVE => Some(button.map(|button| (button, false))),
        WM_NCLBUTTONDOWN => Some(button.map(|button| (button, true))),
        WM_NCMOUSELEAVE | WM_MOUSELEAVE | WM_CAPTURECHANGED => Some(None),
        _ => None,
    };
    if let Some(now) = now {
        // Not borrowed while it runs.
        let heard = ON_CAPTION.with_borrow(Option::clone);
        if let Some(heard) = heard {
            heard(now)
        }
    }
    // SAFETY: passes every message on.
    unsafe {
        if message == WM_NCDESTROY {
            RemoveWindowSubclass(window, Some(captioned), CAPTIONED);
        }
        DefSubclassProc(window, message, wparam, lparam)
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
        SetWindowSubclass(child, Some(over_caption), OVER_CAPTION, 0);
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

/// Makes a container a hidden top-level window: the root of what it holds, which a `WM_CLOSE` then ends.
pub fn orphan(id: usize) {
    // SAFETY: a container of this thread's. It is hidden first, so it is never seen on the desktop.
    unsafe {
        ShowWindow(id as _, SW_HIDE);
        SetParent(id as _, std::ptr::null_mut());
        let style = GetWindowLongW(id as _, GWL_STYLE) as u32;
        SetWindowLongW(id as _, GWL_STYLE, ((style & !WS_CHILD) | WS_POPUP) as i32);
    }
}

/// How far in from a title bar's ends, and how far down it, it must be in sight to be dragged by.
const GRIP: (i32, i32) = (64, 16);
/// The work area (left, top, width and height, in pixels) of the display the title bar of a window at
/// `x`, `y` is in reach on, and whether it is on one: otherwise the area is the main display's. Asked
/// before there is a window, so it says for itself that it counts in each display's own pixels.
pub fn room(x: i32, y: i32, width: i32) -> Option<([i32; 4], bool)> {
    let grip = RECT {
        left: x + GRIP.0,
        top: y,
        right: (x + width - GRIP.0).max(x + GRIP.0 + 1),
        bottom: y + GRIP.1,
    };
    let mut info = MONITORINFO {
        cbSize: size_of::<MONITORINFO>() as u32,
        rcMonitor: NO_RECT,
        rcWork: NO_RECT,
        dwFlags: 0,
    };
    // SAFETY: plain queries on this thread, whose DPI awareness is put back as it was.
    unsafe {
        let before = SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        let on = MonitorFromRect(&grip, MONITOR_DEFAULTTONULL);
        let display = if on.is_null() {
            MonitorFromRect(&grip, MONITOR_DEFAULTTOPRIMARY)
        } else {
            on
        };
        let known = GetMonitorInfoW(display, &mut info) != 0;
        SetThreadDpiAwarenessContext(before);
        let area = info.rcWork;
        known.then(|| {
            (
                [area.left, area.top, area.right - area.left, area.bottom - area.top],
                !on.is_null(),
            )
        })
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

#[cfg(test)]
mod tests {
    use super::{DeleteObject, POINT, in_room, lparam_of, point_of, region};
    use windows_sys::Win32::Graphics::Gdi::PtInRegion;

    #[test]
    fn an_overlay_is_cut_to_its_boxes_whatever_their_order() {
        let shape = region(&[[50, 60, 10, 10], [0, 0, 20, 1], [10, 0, 45, 65]]);
        let none = region(&[]);
        // SAFETY: regions of this test's own, freed once.
        unsafe {
            let covers = |x, y| PtInRegion(shape, x, y) != 0;
            assert!(covers(59, 69) && covers(0, 0) && covers(54, 64));
            assert!(!covers(0, 1) && !covers(60, 60) && !covers(5, 40));
            assert_eq!(PtInRegion(none, 0, 0), 0);
            DeleteObject(shape);
            DeleteObject(none);
        }
    }

    #[test]
    fn the_caption_room_is_the_window_s_top_right_and_no_more() {
        let room = |x, y| in_room((x, y), (1440, 100), (138, 42));
        assert!(room(1439, 100) && room(1302, 141));
        assert!(!room(1440, 100) && !room(1301, 120));
        assert!(!room(1400, 99) && !room(1400, 142));
    }

    #[test]
    fn a_point_on_a_display_left_of_the_main_one_is_negative() {
        let there_and_back = |x, y| point_of(lparam_of(POINT { x, y }));
        assert_eq!(there_and_back(-1200, 30), (-1200, 30));
        assert_eq!(there_and_back(40, -600), (40, -600));
    }
}
