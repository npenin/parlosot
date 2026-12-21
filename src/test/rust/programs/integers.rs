// every width, signed and unsigned, with every operator
extern "C" { fn putchar(c: i32) -> i32; }
fn digits(n: u128) { if n >= 10 { digits(n / 10); } unsafe { putchar((n % 10) as i32 + 48); } }
fn line(n: i128) { if n < 0 { unsafe { putchar(45); } digits(-n as u128); } else { digits(n as u128); } unsafe { putchar(10); } }
fn a8(a: i8, b: i8) -> i8 { let mut x = a + b; x -= 3; x *= 2; x /= b; x %= 5; x <<= 1; x >>= 1; x ^= a; x |= 1; x &= !b; -x }
fn a16(a: i16, b: i16) -> i16 { (a + b) * 2 - (a / b) % 3 }
fn a64(a: i64, b: i64) -> i64 { (a * b - 12345678901) / (b + 1) % 1000 }
fn a128(a: i128, b: i128) -> i128 { a * b - a / b + a % b - (a >> 3) + (b << 2) }
fn u8s(a: u8, b: u8) -> u8 { (a ^ b) + (a & b) - (a | b) / 2 * 3 % 7 }
fn u16s(a: u16, b: u16) -> u16 { !(a >> b) - (b << 1) }
fn u64s(a: u64, b: u64) -> u64 { a * b / 3 + a % b - 1 }
fn u128s(a: u128, b: u128) -> u128 { a * b + a / b - a % b }
fn sizes(a: usize, b: isize) -> usize { a * 8 + b as usize - 1 }
fn shifts(a: u32, n: i32, m: u64, k: u128) -> u32 { a << n >> m << k }
fn wide(a: u128, n: u8) -> u128 { a << n | a >> (n + 1) }
fn limits() -> i128 { let a = -128i8; let b = -9223372036854775808i64; let c = 18446744073709551615u64; let d = 0xFFFF_FFFFu32; a as i128 + b as i128 + c as i128 + d as i128 }
fn main() {
    line(a8(10, 3) as i128); line(a16(300, 7) as i128); line(a64(1 << 40, 3) as i128); line(a128(1 << 70, 12345));
    line(u8s(100, 27) as i128); line(u16s(40000, 3) as i128); line(u64s(99999, 77) as i128); line(u128s(1 << 64, 3) as i128);
    line(sizes(10, 3) as i128); line(shifts(1, 20, 4, 2) as i128); line(wide(3, 100) as i128); line(limits());
    line(170141183460469231731687303715884105727);
}
