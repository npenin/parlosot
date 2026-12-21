// parameters, results and C functions of every kind
extern "C" {
    fn abs(x: i32) -> i32;
    fn labs(x: i64) -> i64;
    fn sqrt(x: f64) -> f64;
    fn powf(x: f32, y: f32) -> f32;
    fn isalpha(c: i32) -> i32;
    fn puts_unused(x: u8, y: i16) -> bool;
    fn putchar(c: i32) -> i32;
}
fn many(a: u8, b: i16, c: bool, d: char, e: f32, f: f64, g: i64, h: u128, i: i32, j: i32, k: bool, l: u8) -> i64 {
    if c && k { a as i64 + b as i64 + d as i64 + e as i64 + f as i64 + g + h as i64 + i as i64 + j as i64 + l as i64 } else { 0 }
}
fn unit(_a: (), b: i32) -> () { if b > 0 { putc(48 + b); unit((), b - 1) } }
fn putc(c: i32) { unsafe { putchar(c); } }
fn letter(n: u8) -> char { (b(n) + 97) as char }
fn b(n: u8) -> u8 { n % 26 }
fn even(n: u32) -> bool { if n == 0 { true } else { odd(n - 1) } }
fn odd(n: u32) -> bool { if n == 0 { false } else { even(n - 1) } }
fn quit(code: i32) -> ! { putc(33); std::process::exit(code) }
fn not_called(x: i32) -> i32 { x / 0x10 }
fn choose(x: i32) -> i32 { let y = if x > 5 { quit(x) } else { x + 1 }; y * 2 }
fn mutated(mut a: i32, b: i32, mut c: bool, mut d: i64) -> i64 { let mut r; a += b; c = !c; d -= 1; if c { r = d; } else { r = a as i64; } r *= 2; r }
fn main() {
    unit((), 3);
    putc(letter(27) as i32);
    let n = many(1, 2, true, 'x', 1.5, 2.5, 3, 4, 5, 6, true, 7);
    let m = unsafe { abs(-3) as i64 + labs(-4) + sqrt(81.0) as i64 + powf(2.0, 3.0) as i64 };
    if unsafe { isalpha(65) } != 0 { putc(65); }
    if even(10) { putc(69); }
    putc((mutated(1, 2, true, 5) + 48) as i32);
    choose((n + m) as i32);
    putc(10);
}
