#![allow(warnings)]
#[derive(Clone, Copy)] struct C { a: u8, b: u8, c: u8 }
struct Big { a: u8, b: i64, c: i32, d: bool }
struct T3(i32, (u8, bool), i64);
const K: Big = Big { a: 1, b: 2, c: 3, d: true };
const Q: (u8, i32) = (4, 5);
static S: Big = Big { a: 9, b: 8, c: 7, d: false };
static mut G: Big = Big { a: 9, b: 8, c: 7, d: false };
fn pats(t: (i32, (u8, bool)), Big { a, b: z, .. }: Big) -> i64 { let (x, (y, w)) = t; let T3(p, (q, _), r) = T3(x, (y, w), z); let (m, n) = (p, q); r + a as i64 + n as i64 + m as i64 }
fn idx(b: Big) -> i64 { let k = K; let q = Q; b.b + k.b + q.1 as i64 + S.b + K.b + Q.0 as i64 }
fn g() -> u8 { unsafe { G.a = 3; G.c += 1; G.a } }
fn ret(c: C) -> C { if c.a > 1 { return c; } c }
fn wide(a: (i128, u8)) -> (i128, u8) { (a.0, a.1) }
fn two(b: Big, f: bool) -> Big { let x = b; if f { x } else { Big { d: f, ..x } } }
fn main() { pats((1, (2, true)), K); idx(K); g(); ret(C { a: 1, b: 2, c: 3 }); wide((1, 2)); two(K, true); }
