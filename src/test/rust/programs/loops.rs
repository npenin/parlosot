fn forever(mut n: u32) -> u32 { while true { n += 1; if n > 50 { break; } } n }
fn labels(n: i32) -> i32 {
    let mut total = 0;
    let mut i = 0;
    'outer: while i < n {
        let mut j = 0;
        loop {
            if j == 3 { i += 1; continue 'outer; }
            if total > 40 { break 'outer; }
            total += i * j;
            j += 1;
        }
    }
    total
}
fn value(x: i32) -> i32 { let mut k = x; let r = 'a: loop { loop { k += 1; if k % 7 == 0 { break 'a k * 2; } if k > 1000 { break; } } k = 0; }; r + 1 }
fn nested() -> u8 { let mut a = 1u8; while a < 100 { while a % 3 != 0 { a += 1; } a += 1; } a }
fn never(x: i32) -> i32 { loop { if x > 3 { return x; } else { return 4; } } }
fn gcd(mut a: u64, mut b: u64) -> u64 { while b != 0 { let t = b; b = a % b; a = t; } a }
fn prime(n: u32) -> bool { if n < 2 { return false; } let mut d = 2; while d * d <= n { if n % d == 0 { return false; } d += 1; } true }
fn spin() { let mut n = 0; loop { n += 1; if n == 10 { break } } }
fn main() {
    spin();
    let mut count = 0;
    let mut n = 0;
    while n < 100 { if prime(n) { count += 1; } n += 1; }
    std::process::exit(forever(3) as i32 + labels(6) + value(10) + nested() as i32 + never(2) + gcd(48, 36) as i32 + count);
}
