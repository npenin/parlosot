// modules, statics, attributes and items in functions
#![allow(static_mut_refs)]
mod m { pub static A: i32 = 5; static mut B: i32 = 6; pub static mut Z: i32 = 0; pub fn bump() -> i32 { unsafe { B += 1; B = B * 2; Z = 4; B } } pub static T: bool = true; pub static F: f64 = 1.5; static UNUSED: u8 = 3; pub static E: u64 = 0; }
#[inline] fn i1(x: i32) -> i32 { x }
fn i2(x: i32) -> i32 { x + 1 }
#[inline(never)] fn i3(x: i32) -> i32 { x }
#[cold] fn c1(x: i32) -> i32 { x }
const fn cf(x: i32) -> i32 { x * 2 }
static C: i32 = A2; const A2: i32 = 9;
fn outer(x: i32) -> i32 { fn inner(y: i32) -> i32 { y + 2 } { fn inner(y: i32) -> i32 { static S: i32 = 3; y + 3 + S } if x > 2 { return inner(x); } } const K: i32 = 7; mod q { pub fn deep() -> i32 { 1 } } inner(x) + K + q::deep() }
fn main() {
    let r = m::bump() + m::A + i1(1) + i2(2) + i3(3) + c1(4) + cf(5) + C + C + outer(1) + outer(5) + i32::MAX % 7;
    let t = if m::T { 1 } else { 2 };
    std::process::exit(r + t + m::F as i32 + m::E as i32);
}
