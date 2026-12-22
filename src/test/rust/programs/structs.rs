mod geo { pub struct P { pub x: i32, pub y: i32 } impl P { pub fn new(x: i32, y: i32) -> P { P { x, y } } pub fn sum(self) -> i32 { self.x + self.y } } pub fn one() -> i32 { inner::two() } mod inner { pub fn two() -> i32 { 2 } } }
use geo::P;
struct Big { a: u8, b: i64, c: i32, d: bool }
struct Wrap(u16);
struct Unit;
#[derive(Clone, Copy)] struct C { a: u8, b: u8, c: u8 }
struct N { p: P, w: Wrap }
static COUNT: i32 = 5;
static mut M: u8 = 1;
fn big(mut b: Big) -> Big { b.a += 1; b.c = 3; b }
fn pair(t: (i32, bool)) -> (bool, i32) { (t.1, t.0) }
fn three(c: C) -> C { let d = c; C { a: d.b, ..c } }
fn nest(n: N) -> u16 { let q = n.w; q.0 + n.p.x as u16 }
fn unit(_u: Unit) -> Unit { Unit }
fn main() {
    let p = P::new(1, 2); let s = p.sum();
    let b = big(Big { a: 1, b: 2, c: 4, d: true });
    let t = pair((s, b.d)); let (u, v) = t;
    let c = three(C { a: 1, b: 2, c: 3 });
    let n = nest(N { p: P::new(7, 8), w: Wrap(9) });
    unit(Unit); let k = if u { v } else { 0 };
    std::process::exit(k + c.a as i32 + n as i32 + COUNT + geo::one() + unsafe { M } as i32);
}
