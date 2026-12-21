// operations on constants: what LLVM's builder folds, and what it does not
const SIZE: usize = 4 * 8;
const BASE: i32 = -(SIZE_I - 2);
const SIZE_I: i32 = 12;
const HALF: f64 = 0.5;
const LETTER: char = 'é';
fn folded() -> i32 { let a = 2 + 3; let b = 10u8 + 5; let c = 7 * 6; let d = 100 / 7 % 4; let e = 1 << 4 >> 2; let f = -5 - 3; a + b as i32 + c + d + e + f }
fn unsigned() -> u32 { let a = 10 - 4; let b = 3 * 9; a ^ b & 12 | 7 }
fn unused(x: i32) -> i32 { let _a = 1; let _b = x; let _c = x * 2; let mut d = x; d = d + 1; x + 1; x; 5; d }
fn floats() -> f64 { let a = 1.5 + 2.25; let b: f32 = 0.1; let c = 1e10; let d = 1e-7 * c; a * d - b as f64 / HALF }
fn casts() -> i64 { 200 as u8 as i64 + -1i8 as u8 as i64 + 65u8 as char as i64 + true as i64 + LETTER as i64 + 3.99 as i64 + (5 as f32) as i64 }
fn shadow(x: i32) -> i32 { let x = x + 1; let x = x * 2; { let x = 5; if x > 3 { } } x }
fn assigned(c: bool) -> i32 { let mut x; if c { x = 1; } else { x = 2; } x += 1; x + { let z = x; z } }
fn main() {
    let total = folded() + unsigned() as i32 + unused(3) + floats() as i32 + casts() as i32 + shadow(4) + BASE + SIZE as i32;
    std::process::exit(total % 251);
}
