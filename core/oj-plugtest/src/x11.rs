//! Just enough of Xlib for the test plugin's editor window and for a test
//! to find that window: the library is loaded when it is first needed, so
//! nothing of X11 is needed to build, and without a display (or without the
//! library) there is simply no window.

use std::ffi::{c_char, c_int, c_uint, c_ulong, c_void, CStr, CString};

type Display = c_void;
type Window = c_ulong;

/// The functions of `libX11.so.6` that are used.
pub struct Xlib {
    open_display: unsafe extern "C" fn(*const c_char) -> *mut Display,
    close_display: unsafe extern "C" fn(*mut Display) -> c_int,
    default_root: unsafe extern "C" fn(*mut Display) -> Window,
    create_simple_window: unsafe extern "C" fn(
        *mut Display,
        Window,
        c_int,
        c_int,
        c_uint,
        c_uint,
        c_uint,
        c_ulong,
        c_ulong,
    ) -> Window,
    store_name: unsafe extern "C" fn(*mut Display, Window, *const c_char) -> c_int,
    fetch_name: unsafe extern "C" fn(*mut Display, Window, *mut *mut c_char) -> c_int,
    map_window: unsafe extern "C" fn(*mut Display, Window) -> c_int,
    unmap_window: unsafe extern "C" fn(*mut Display, Window) -> c_int,
    destroy_window: unsafe extern "C" fn(*mut Display, Window) -> c_int,
    query_tree: unsafe extern "C" fn(
        *mut Display,
        Window,
        *mut Window,
        *mut Window,
        *mut *mut Window,
        *mut c_uint,
    ) -> c_int,
    free: unsafe extern "C" fn(*mut c_void) -> c_int,
    sync: unsafe extern "C" fn(*mut Display, c_int) -> c_int,
}

impl Xlib {
    /// Load the library, or `None` when it is not on this computer.
    pub fn load() -> Option<Xlib> {
        // SAFETY: dlopen is given a NUL-terminated name.
        let lib =
            unsafe { libc::dlopen(c"libX11.so.6".as_ptr(), libc::RTLD_NOW | libc::RTLD_LOCAL) };
        if lib.is_null() {
            return None;
        }
        // SAFETY: each symbol is given the signature Xlib documents for it.
        unsafe {
            Some(Xlib {
                open_display: sym(lib, c"XOpenDisplay")?,
                close_display: sym(lib, c"XCloseDisplay")?,
                default_root: sym(lib, c"XDefaultRootWindow")?,
                create_simple_window: sym(lib, c"XCreateSimpleWindow")?,
                store_name: sym(lib, c"XStoreName")?,
                fetch_name: sym(lib, c"XFetchName")?,
                map_window: sym(lib, c"XMapWindow")?,
                unmap_window: sym(lib, c"XUnmapWindow")?,
                destroy_window: sym(lib, c"XDestroyWindow")?,
                query_tree: sym(lib, c"XQueryTree")?,
                free: sym(lib, c"XFree")?,
                sync: sym(lib, c"XSync")?,
            })
        }
    }

    /// Connect to the display `DISPLAY` names, or `None` when there is none.
    pub fn connect(self) -> Option<Connection> {
        std::env::var_os("DISPLAY")?;
        // SAFETY: a null name asks Xlib to read DISPLAY.
        let display = unsafe { (self.open_display)(std::ptr::null()) };
        // Made only for a display that opened: dropping one closes it.
        (!display.is_null()).then(|| Connection { x: self, display })
    }
}

/// A function of a loaded library, as the function pointer type `F`.
///
/// # Safety
/// `F` must be the symbol's own signature, and a function pointer.
unsafe fn sym<F: Copy>(lib: *mut c_void, name: &CStr) -> Option<F> {
    assert_eq!(std::mem::size_of::<F>(), std::mem::size_of::<*mut c_void>());
    // SAFETY: the library handle is live and the name is NUL-terminated.
    let f = unsafe { libc::dlsym(lib, name.as_ptr()) };
    // SAFETY: the caller names the symbol's own pointer type.
    (!f.is_null()).then(|| unsafe { std::mem::transmute_copy::<*mut c_void, F>(&f) })
}

/// A connection to a display.
pub struct Connection {
    x: Xlib,
    display: *mut Display,
}

// The connection is used by one thread at a time: the plugin's main thread.
unsafe impl Send for Connection {}

impl Connection {
    /// A window of its own on the root window, not shown yet.
    pub fn window(&self, width: u32, height: u32) -> c_ulong {
        // SAFETY: the display is open for as long as `self` lives.
        unsafe {
            let root = (self.x.default_root)(self.display);
            let w = (self.x.create_simple_window)(self.display, root, 0, 0, width, height, 0, 0, 0);
            (self.x.sync)(self.display, 0);
            w
        }
    }

    pub fn title(&self, window: c_ulong, title: &str) {
        let Ok(title) = CString::new(title) else {
            return;
        };
        // SAFETY: as above; the title outlives the call.
        unsafe {
            (self.x.store_name)(self.display, window, title.as_ptr());
            (self.x.sync)(self.display, 0);
        }
    }

    pub fn show(&self, window: c_ulong, shown: bool) {
        // SAFETY: as above.
        unsafe {
            match shown {
                true => (self.x.map_window)(self.display, window),
                false => (self.x.unmap_window)(self.display, window),
            };
            (self.x.sync)(self.display, 0);
        }
    }

    pub fn destroy(&self, window: c_ulong) {
        // SAFETY: as above.
        unsafe {
            (self.x.destroy_window)(self.display, window);
            (self.x.sync)(self.display, 0);
        }
    }

    /// The names of the windows on the root window, or `None` when the
    /// display could not be asked.
    pub fn names(&self) -> Option<Vec<String>> {
        let mut names = Vec::new();
        // SAFETY: XQueryTree gives a list that XFree releases; each name
        // XFetchName gives is released the same way.
        unsafe {
            let root = (self.x.default_root)(self.display);
            let (mut r, mut parent, mut children, mut count) = (0, 0, std::ptr::null_mut(), 0);
            if (self.x.query_tree)(
                self.display,
                root,
                &mut r,
                &mut parent,
                &mut children,
                &mut count,
            ) == 0
            {
                return None;
            }
            for i in 0..count as usize {
                let mut name: *mut c_char = std::ptr::null_mut();
                if (self.x.fetch_name)(self.display, *children.add(i), &mut name) != 0
                    && !name.is_null()
                {
                    names.push(CStr::from_ptr(name).to_string_lossy().into_owned());
                    (self.x.free)(name.cast());
                }
            }
            if !children.is_null() {
                (self.x.free)(children.cast());
            }
        }
        Some(names)
    }
}

impl Drop for Connection {
    fn drop(&mut self) {
        // SAFETY: the display was opened by `connect` and is closed once.
        unsafe {
            (self.x.close_display)(self.display);
        }
    }
}
