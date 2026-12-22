// `impl` blocks: several of one type, in other modules, and the constants and functions of a type; types without a size
#![allow(dead_code)]
pub struct Counter { steps: u8, total: i64, odd: bool }

#[derive(Clone, Copy, PartialEq, Debug)]
struct Pair(i32, i32);

#[derive(Clone, Copy)]
struct Nothing;
static NOTHING: Nothing = Nothing;
static mut CHANGED: Nothing = Nothing;

impl Counter
{
    const START: i64 = 40;
    pub fn new() -> Self { Self { steps: 0, total: Self::START, odd: false } }
    fn add(mut self, by: i64) -> Self { self.steps += 1; self.total += by; self.odd = !self.odd; self }
    fn done(self) -> (i64, bool) { (self.total + self.steps as i64, self.odd) }
}

impl Counter { fn twice(self, by: i64) -> Counter { self.add(by).add(by) } }

mod other
{
    use super::Pair;
    impl Pair { pub fn swap(self) -> Pair { let Pair(a, b) = self; Pair(b, a) } }
    impl super::Counter { pub fn reset(self) -> Self { super::Counter { total: 0, ..self } } }
}

impl Nothing { fn next(self, value: i32) -> (Nothing, i32) { (self, value + 1) } }

fn sum((a, b): (i32, i32), Pair(c, _): Pair) -> i32 { a + b + c }

fn main()
{
    let (total, odd) = Counter::new().twice(3).reset().add(5).done();
    let (_, one) = NOTHING.next(0);
    unsafe { CHANGED = CHANGED; }
    let Pair(first, ..) = Pair(1, 2).swap();
    struct Local { a: (u8, u16), b: Pair }
    impl Local { fn get(self) -> i32 { self.a.1 as i32 + self.b.0 } }
    let mut local = Local { b: Pair(4, 5), a: (1, 2) };
    local.a.1 += 7;
    std::process::exit(total as i32 + odd as i32 + one + first + local.get() + sum((1, 2), Pair(3, 4)));
}
