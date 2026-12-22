// paths, `use`, visibility, `cfg`
#![allow(dead_code, unused_imports)]
use shapes::{area as surface, inner::{self, deep}, Length};
use shapes::inner::*;
use std::process;
#[cfg(target_os = "macos")] const OS: i32 = 1;
#[cfg(not(target_os = "macos"))] const OS: i32 = 2;
#[cfg(any(windows, all(unix, not(debug_assertions))))] fn gone() -> i32 { missing(not, checked) }
mod shapes {
    pub type Length = i32;
    pub(crate) const SCALE: Length = 1 << 3 | 1;
    pub fn area(a: Length, b: Length) -> Length { self::helper(a) * inner::deep(b) + self::inner::level::up() }
    fn helper(x: Length) -> Length { x + super::OS }
    pub mod inner {
        use super::helper;
        pub static mut CALLS: u64 = 0;
        #[inline] pub fn deep(x: i32) -> i32 { unsafe { CALLS += 1; CALLS = CALLS + 2; } helper(x) }
        #[inline(never)] pub fn cold_one() -> u64 { unsafe { CALLS } }
        pub mod level { pub(in shapes) fn up() -> i32 { super::super::SCALE - super::helper(1) } }
        pub static LIMIT: u16 = !0 >> 4;
        pub fn shadowed() -> i32 { 1 }
    }
    pub use self::inner::level as renamed;
}
fn shadowed() -> i32 { 2 }
mod inner2 { pub static mut FLAG: bool = false; pub static mut SMALL: i8 = -5; pub static mut WIDE: i128 = 1 << 100; pub static mut REAL: f32 = 0.5; }
fn statics() -> i32 {
    use inner2::*;
    unsafe {
        FLAG = !FLAG;
        SMALL /= 2; SMALL <<= 1; SMALL = -SMALL;
        WIDE -= 1; WIDE >>= 90;
        REAL *= 3.0;
        if FLAG && SMALL > 0 { SMALL as i32 + WIDE as i32 + REAL as i32 } else { 0 }
    }
}
const _: i32 = 5;
const LAST: u8 = u8::MAX - 1;
const fn twice(x: i32) -> i32 { x * 2 }
unsafe fn danger(x: i32) -> i32 { inner::CALLS as i32 + x }
fn main() {
    let _ = surface(1, 2);
    let _ = inner::LIMIT;
    let size: Length = deep(3);
    let total = size + shadowed() + twice(4) + unsafe { danger(1) } + cold_one() as i32 + LAST as i32 + i8::MIN as i32 + statics() + u32::BITS as i32;
    process::exit(total % 256);
}
