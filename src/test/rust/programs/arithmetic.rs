fn zeta(a: i32, b: i32) -> i32 { a * b + a / b - a % b }
fn shifts(a: u64, n: u32) -> u64 { (a << n) | (a >> 3) & !a ^ 5 }
fn alpha(mut n: u64) -> u64 {
    let mut steps = 0u64;
    while n != 1 {
        if n % 2 == 0 { n /= 2; } else { n = 3 * n + 1; }
        steps += 1;
    }
    steps
}
fn logic(a: bool, b: i8) -> bool { a && b > 0 || !a && -b < 3 }
fn find(limit: i32) -> i32 {
    let mut i = 0;
    loop {
        i += 1;
        if i == 7 { continue; }
        if i * i > limit { break; }
    }
    let r = loop { if i > 100 { break i; } i = i * 2; };
    return r;
}
fn unit(x: i32) { if x > 3 { unit(x - 1); } }
fn main() {
    let s = shifts(5, 2) as i32;
    unit(5);
    let y = if logic(true, 3) { zeta(7, 2) } else { 0 };
    let z = alpha(27) as i32 + y + s + find(50);
    std::process::exit(z % 256);
}
