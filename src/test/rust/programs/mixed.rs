extern "C" { fn putchar(c: i32) -> i32; fn abs(x: i32) -> i32; }
const LIMIT: u32 = 10;
fn mix(mut a: u8, b: i128, c: bool, d: char) -> u16 { let unused = 5; let un2 = a; if c { a = a + 1; } else { a = 3; } (a as u16) << 2 }
fn f(x: f64, y: f32) -> f64 { let z = x * 2.5 + y as f64; -z }
fn never() -> ! { loop {} }
fn sh(a: i16, n: i8) -> i16 { a << n >> n }
fn early(mut x: i32) -> i32 { if x > 3 { return 5; } x -= 1; x }
fn arr(x: usize) -> isize { x as isize - 3 }
fn nested(x: u32) -> u32 { let y = { let z = x * 2; z + 1 }; if !(x > 3 && y < 9) || x == 7 { y } else if x >= LIMIT { 1 } else { 2 } }
fn cmp(a: bool, b: bool) -> bool { (a == b) != (a & b | !a ^ b) }
fn main() {
    unsafe { putchar(65); putchar(abs(-10)); }
    let q = mix(1, -5, true, 'x');
    if f(1.0, 2.0) > 0.0 { never(); }
    let mut k = 0;
    while k < 3 { k += 1; if cmp(true, k == 2) { break; } }
    std::process::exit(q as i32 + sh(3, 2) as i32 + early(2) + arr(5) as i32 + nested(4) as i32);
}
