fn arithmetic(a: f64, b: f64) -> f64 { (a + b) * (a - b) / 3.0 % 10.0 }
fn single(a: f32, b: f32) -> f32 { -(a * b) + 0.1 }
fn compare(a: f64, b: f64) -> i32 { if a < b { 1 } else if a == b { 2 } else if a >= b { 3 } else if a != b { 4 } else { 5 } }
fn convert(a: f64, b: i32, c: u64, d: i8) -> f32 { a as f32 + b as f32 * c as f32 - d as f32 }
fn back(a: f64, b: f32) -> i64 { a as i64 + b as i64 + a as u8 as i64 + b as i16 as i64 + a as usize as i64 + (b as u128 >> 1) as i64 }
fn root(x: f64) -> f64 { let mut g = x / 2.0; let mut i = 0; while i < 20 { g = (g + x / g) * 0.5; i += 1; } g }
fn main() {
    let mut sum = 0.0;
    sum += arithmetic(7.5, 2.25);
    sum -= single(1.5, 2.0) as f64;
    sum *= 2.0;
    let r = root(2.0) * 10.0;
    std::process::exit(compare(1.0, 2.0) + convert(3.9, 4, 5, -6) as i32 + back(3.7, 9.9) as i32 + sum as i32 + r as i32);
}
