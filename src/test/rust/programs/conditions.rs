// short circuits, constant conditions, empty branches and comparisons with booleans
extern "C" { fn putchar(c: i32) -> i32; }
fn show(b: bool) { unsafe { putchar(if b { 49 } else { 48 }); } }
fn both(a: bool, b: bool, c: bool) -> bool { a && b && !c || (a || b) && c }
fn nots(a: bool, b: bool) -> bool { if !(a && !b) { !a } else { !(a || b) } }
fn eq(a: bool) -> i32 { if a == true { 1 } else if a == false { 2 } else if a != true { 3 } else { 4 } }
fn store(a: bool, b: bool) -> bool { let r = a == true; let s = b != false; let t = a == false; let u = true != b; (r & s) | (t ^ u) }
fn empty(a: i32) -> i32 { if a > 3 {} if a > 4 {} else {} a }
fn constant(a: i32) -> i32 { if true { a } else { a + 1 } }
fn constant2(a: i32) -> i32 { let yes = true; if yes && a > 0 { return 3; } if false { return 4; } if !yes { 5 } else { 6 } }
fn chain(x: i32) -> i32 { if x < 0 { return -1; } else if x == 0 { return 0; } let y = if x > 100 { 100 } else { x }; y * 2 }
fn complex(a: i32, b: i32) -> bool { let r = (a > b || a < -b) && (a != 0 || { let k = a * b; k > 2 }); r || a >= b && b <= 4 }
fn main() {
    show(both(true, false, true)); show(nots(true, false)); show(store(true, true));
    show(eq(false) == 2); show(empty(5) == 5); show(constant(1) == 1); show(constant2(1) == 3);
    show(chain(300) == 200); show(complex(3, 4)); show('a' < 'b'); show(false < true);
}
