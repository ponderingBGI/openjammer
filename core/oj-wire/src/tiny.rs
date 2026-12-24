//! Numbers too small to hear, kept from holding up the sound.
//!
//! What dies away in a filter or an echo goes through the smallest numbers a
//! computer has (below 1e-38, "subnormal"), and most processors take many
//! times as long for each of them: a card gets heavy just as it falls silent.
//! Every sound program tells the processor to take them for zero, and so does
//! this, for the work it is given only.

/// Do `work` with numbers below 1e-38 taken for zero. On a processor this
/// knows nothing of, `work` is done as it is.
pub fn as_zero<T>(work: impl FnOnce() -> T) -> T {
    // Put back however `work` ends.
    let _was = Was(mode::set());
    work()
}

struct Was(mode::Mode);

impl Drop for Was {
    fn drop(&mut self) {
        mode::put_back(self.0);
    }
}

#[cfg(target_arch = "x86_64")]
mod mode {
    use std::arch::asm;

    pub type Mode = u32;

    /// Results that small are 0, and so is what is read.
    const ZERO: u32 = 1 << 15 | 1 << 6;

    pub fn set() -> Mode {
        let mut was: u32 = 0;
        // SAFETY: it writes the four bytes of `was` and nothing else.
        unsafe { asm!("stmxcsr [{}]", in(reg) &mut was, options(nostack, preserves_flags)) };
        put_back(was | ZERO);
        was
    }

    pub fn put_back(mode: Mode) {
        // SAFETY: it reads the four bytes of `mode`, which is what the
        // register held, with two bits set that every such processor has.
        // Rust counts on the register as it was: what runs until then is a
        // kind's or a plugin's own code, and [`super::Was`] puts it back.
        unsafe { asm!("ldmxcsr [{}]", in(reg) &mode, options(nostack, readonly)) };
    }
}

#[cfg(target_arch = "aarch64")]
mod mode {
    use std::arch::asm;

    pub type Mode = u64;

    /// Results that small are 0, and so is what is read.
    const ZERO: u64 = 1 << 24;

    pub fn set() -> Mode {
        let was: u64;
        // SAFETY: it reads a register every program may read.
        unsafe { asm!("mrs {}, fpcr", out(reg) was, options(nomem, nostack, preserves_flags)) };
        put_back(was | ZERO);
        was
    }

    pub fn put_back(mode: Mode) {
        // SAFETY: `mode` is what the register held, with one bit set that
        // every such processor has. It is put back as on x86-64.
        unsafe { asm!("msr fpcr, {}", in(reg) mode, options(nomem, nostack, preserves_flags)) };
    }
}

#[cfg(not(any(target_arch = "x86_64", target_arch = "aarch64")))]
mod mode {
    pub type Mode = ();
    pub fn set() -> Mode {}
    pub fn put_back(_: Mode) {}
}

#[cfg(all(test, any(target_arch = "x86_64", target_arch = "aarch64")))]
mod tests {
    use std::hint::black_box;

    /// Half of the smallest number that is not one of the tiny ones.
    fn half() -> f32 {
        black_box(f32::MIN_POSITIVE) * black_box(0.5)
    }

    #[test]
    fn a_tiny_number_is_zero_while_the_work_lasts_and_no_longer() {
        assert!(half() > 0.0);
        assert_eq!(super::as_zero(half), 0.0);
        assert!(half() > 0.0);
        let _ = std::panic::catch_unwind(|| super::as_zero(|| panic!("on purpose")));
        assert!(half() > 0.0);
    }
}
