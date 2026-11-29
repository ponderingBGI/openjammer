// Crate root of the wasm plugin: no std, no imports, no allocator. The host
// grows the module's memory and decides where state and buffers live.
#![no_std]

#[path = "dsp_impl.rs"]
mod imp;

#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    loop {}
}

#[no_mangle]
pub unsafe extern "C" fn oj_init(kind: i32, st: i32, p: f32) {
    imp::init(kind, st as *mut u8, p)
}

#[no_mangle]
pub unsafe extern "C" fn oj_process(kind: i32, st: i32, in0: i32, in1: i32, out: i32, n: i32) {
    imp::process(
        kind,
        st as *mut u8,
        in0 as *const f32,
        in1 as *const f32,
        out as *mut f32,
        n as usize,
    )
}
