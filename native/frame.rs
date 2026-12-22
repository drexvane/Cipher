//! WebView2 owns the HWND. Install only on its UI thread and detach on destroy.
#[repr(C)]
#[derive(Default)]
struct Rect {
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
}
#[repr(C)]
#[derive(Default)]
struct Monitor {
    size: u32,
    bounds: Rect,
    work: Rect,
    flags: u32,
}
#[repr(C)]
#[derive(Default)]
struct Point {
    x: i32,
    y: i32,
}

type Proc = unsafe extern "system" fn(usize, u32, usize, isize, usize, usize) -> isize;

#[link(name = "comctl32")]
extern "system" {
    fn SetWindowSubclass(hwnd: usize, proc: Proc, id: usize, data: usize) -> i32;
    fn RemoveWindowSubclass(hwnd: usize, proc: Proc, id: usize) -> i32;
    fn DefSubclassProc(hwnd: usize, msg: u32, w: usize, l: isize) -> isize;
}
#[link(name = "user32")]
extern "system" {
    fn GetWindowLongW(hwnd: usize, key: i32) -> i32;
    fn SetWindowLongW(hwnd: usize, key: i32, style: i32) -> i32;
    fn SetWindowPos(hwnd: usize, after: usize, x: i32, y: i32, w: i32, h: i32, flags: u32) -> i32;
    fn IsZoomed(hwnd: usize) -> i32;
    fn MonitorFromRect(rect: *const Rect, flags: u32) -> usize;
    fn GetMonitorInfoW(handle: usize, info: *mut Monitor) -> i32;
    fn GetSystemMetrics(index: i32) -> i32;
    fn GetAsyncKeyState(key: i32) -> i16;
    fn GetCursorPos(point: *mut Point) -> i32;
    fn ReleaseCapture() -> i32;
    fn PostMessageW(hwnd: usize, msg: u32, w: usize, l: isize) -> i32;
}

unsafe extern "system" fn frame(
    hwnd: usize,
    msg: u32,
    w: usize,
    l: isize,
    id: usize,
    _: usize,
) -> isize {
    if msg == 0x0083 && l != 0 {
        // WM_NCCALCSIZE: RECT is first in either form
        let rect = l as *mut Rect;
        let mut top = (*rect).top;
        let result = DefSubclassProc(hwnd, msg, w, l);
        if IsZoomed(hwnd) != 0 {
            let mut info = Monitor {
                size: std::mem::size_of::<Monitor>() as u32,
                ..Default::default()
            };
            if GetMonitorInfoW(MonitorFromRect(rect, 2), &mut info) == 0 {
                return result;
            }
            top = top.max(info.work.top);
        }
        (*rect).top = top;
        return 0;
    }
    if msg == 0x0082 {
        RemoveWindowSubclass(hwnd, frame, id);
    }
    DefSubclassProc(hwnd, msg, w, l)
}

#[no_mangle]
pub unsafe extern "C" fn install_frame(hwnd: usize) -> i32 {
    if SetWindowSubclass(hwnd, frame, 1, 0) == 0 {
        return 0;
    }
    SetWindowLongW(hwnd, -16, GetWindowLongW(hwnd, -16) | 0x00cf0000);
    SetWindowPos(hwnd, 0, 0, 0, 0, 0, 0x37);
    1
}

#[no_mangle]
pub unsafe extern "C" fn begin_move(hwnd: usize) {
    let key = if GetSystemMetrics(23) != 0 { 2 } else { 1 };
    let mut pt = Point::default();
    if GetAsyncKeyState(key) < 0 && GetCursorPos(&mut pt) != 0 {
        ReleaseCapture();
        let position = (pt.x as u16 as isize) | ((pt.y as u16 as isize) << 16);
        PostMessageW(hwnd, 0x00a1, 2, position);
    }
}
