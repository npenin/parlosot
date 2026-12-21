fn fib(n: u32) -> u32 { if n < 2 { n } else { fib(n - 1) + fib(n - 2) } }
fn main() { let x = fib(20); std::process::exit((x % 256) as i32); }
